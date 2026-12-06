import { expect, test, type Page } from '@playwright/test'
import { login } from './fixtures/session'
import { api } from './fixtures/api'

/** 見えている部品の上端を行として数える（4px 以内は同じ行） */
async function rowTops(page: Page, selector: string): Promise<number[]> {
  const tops = await page.locator(selector).evaluateAll((els) =>
    els
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => r.top),
  )
  const rows: number[] = []
  for (const t of tops.sort((a, b) => a - b)) {
    if (rows.length === 0 || t - rows[rows.length - 1] > 4) rows.push(t)
  }
  return rows
}

async function leftOf(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const b = await page.locator(selector).first().boundingBox()
  expect(b).not.toBeNull()
  return { x: b!.x, y: b!.y }
}

// pb-286：バックログ・チケット検索のフィルタを2行に収め、1行目の左端をエピック・タグで始める
for (const width of [1440, 1366]) {
  test(`バックログのフィルタは ${width}px で2行に収まる`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await login(page)
    await page.goto('/p/demo/backlog')
    await expect(page.getByRole('heading', { level: 1, name: 'バックログ' })).toBeVisible()

    const rows = await rowTops(page, '.backlog-filters .filter, .backlog-filter-clear')
    expect(rows).toHaveLength(2)

    const epic = await leftOf(page, '.backlog-filter-epic')
    const tag = await leftOf(page, '.backlog-filter-tag')
    expect(Math.abs(epic.y - rows[0])).toBeLessThanOrEqual(4)
    expect(Math.abs(tag.y - rows[0])).toBeLessThanOrEqual(4)
    expect(epic.x).toBeLessThan(tag.x)
    // 対象（#178 で足した条件）も2行目に入る
    const scope = await leftOf(page, '.backlog-filter-scope')
    expect(Math.abs(scope.y - rows[1])).toBeLessThanOrEqual(4)
  })
}

for (const width of [1440, 1280, 1100]) {
  test(`チケット検索の条件は ${width}px で2行に収まる`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await login(page)
    await page.goto('/p/demo/search')
    await expect(page.getByRole('heading', { level: 1, name: 'チケット検索' })).toBeVisible()

    const rows = await rowTops(page, '.search-conditions .search-filter, .search-clear')
    expect(rows).toHaveLength(2)

    const filters = page.locator('.search-conditions-select .search-filter-label')
    await expect(filters.nth(0)).toHaveText('エピック')
    await expect(filters.nth(1)).toHaveText('タグ')
    const epic = await leftOf(page, '.search-conditions-select .search-filter:nth-child(1)')
    const tag = await leftOf(page, '.search-conditions-select .search-filter:nth-child(2)')
    expect(epic.x).toBeLessThan(tag.x)
    // 入力欄が潰れていない（キーワードが読める幅を持つ）
    const keyword = await page.locator('.search-keyword input').boundingBox()
    expect(keyword!.width).toBeGreaterThanOrEqual(160)
  })
}

// pb-462：demo のデータを借りず、この試験の中でプロジェクト・タグ・チケットを作って最後に消す（Development.md 8.8）
test('チケット検索のタグと着手日で絞り込める', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page)
  const headers = { 'X-PB-CSRF': (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
  const key = `ftag${Date.now().toString(36)}${test.info().workerIndex}`
  const base = `/api/v1/projects/${key}`
  const made = await api(page).post('/api/v1/projects', { headers, data: { key, name: '検索の絞り込み', workflow_template: 'with_review' } })
  expect(made.status(), await made.text()).toBe(201)
  try {
    const tagRes = await api(page).post(`${base}/tags`, { headers, data: { name: '絞り込みの札' } })
    expect(tagRes.status(), await tagRes.text()).toBe(201)
    const tag = (await tagRes.json()) as { id: string; name: string }
    const create = async (title: string, tag_ids: string[]) => {
      const r = await api(page).post(`${base}/tickets`, { headers, data: { type: 'task', title, tag_ids } })
      expect(r.status(), await r.text()).toBe(201)
      return (await r.json()) as { seq: number }
    }
    // 着手済み・札あり／未着手・札あり／札なし
    const started = await create('着手した札つき', [tag.id])
    await create('未着手の札つき', [tag.id])
    await create('札のないもの', [])
    const cur = await api(page).get(`${base}/tickets/${started.seq}`)
    const moved = await api(page).post(`${base}/tickets/${started.seq}/transition`, {
      headers: { ...headers, 'If-Match': cur.headers()['etag']! }, data: { to: 'in_progress' },
    })
    expect(moved.status(), await moved.text()).toBe(200)

    const titles = () => page.locator('table tbody tr .search-title').allTextContents()

    await page.goto(`/p/${key}/search`)
    await expect.poll(async () => (await titles()).sort()).toEqual(['札のないもの', '未着手の札つき', '着手した札つき'].sort())

    await page.getByRole('button', { name: 'タグ：すべて' }).click()
    await page.getByRole('checkbox', { name: tag.name, exact: true }).check()
    await expect(page).toHaveURL(new RegExp(`tag=${tag.id}`))
    await page.keyboard.press('Escape')

    // 札のないものが落ち、残った行はどれも札を持つ
    await expect.poll(async () => (await titles()).sort()).toEqual(['未着手の札つき', '着手した札つき'].sort())
    const rows = page.locator('table tbody tr')
    for (let i = 0; i < 2; i++) {
      await expect(rows.nth(i).locator('.search-tag', { hasText: tag.name })).toHaveCount(1)
    }

    // 着手日は予定期間と同じ部品。両端が1回で URL に載る。範囲は今日から数える（日付を固定で書かない）
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
    const from = day(-30)
    const to = day(30)
    await page.getByRole('button', { name: '着手日：指定なし' }).click()
    await page.getByLabel('着手日の開始日').fill(from)
    await page.getByLabel('着手日の終了日').fill(to)
    await page.getByRole('button', { name: '適用' }).click()
    await expect(page).toHaveURL(/started_since=\d+/)
    await expect(page).toHaveURL(/started_before=\d+/)
    await expect(page.getByRole('button', { name: `着手日：${from}〜${to}` })).toBeVisible()
    // 着手していないものは外れる（ApiDesign.md 9.2）
    await expect.poll(titles).toEqual(['着手した札つき'])
  } finally {
    await api(page).post(`${base}/archive`, { headers })
    const removed = await api(page).delete(base, { headers, data: { confirm_key: key } })
    expect(removed.status(), await removed.text()).toBe(204)
  }
})
