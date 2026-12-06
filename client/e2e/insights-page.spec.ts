import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * 進捗分析（`/p/:key/insights`）の PC 側の操作と表示（モック）。
 *
 * 実サーバでの数え方（未計測・再提出・頁）は `agent-usage.spec.ts`、モバイルは `mobile/settings.spec.ts` が見る。
 * ここは**期間を変えて取り直す**・**古い応答で上書きしない**・**頁の送り**・**特殊文字のモデル名**・**明細から詳細へ**。
 */

const KEY = 'demo'
const me = {
  actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
  permissions: [],
  projects: [{ key: KEY, name: 'デモ', roles: ['project_member'], permissions: ['project.view', 'ticket.view', 'analytics.view'] }],
  features: { delegation: false },
  expires_at: 4070908800000,
}

const zero = {
  runs_count: 0, tickets_count: 0, completed_count: 0, partial_count: 0, failed_count: 0, abandoned_count: 0, blocked_count: 0,
  run_tokens: 0, run_tokens_missing: 0, evaluation_count: 0, evaluation_tokens: 0, evaluation_tokens_missing: 0,
  turns: 0, turns_missing: 0, wall_clock_min: 0, wall_clock_min_missing: 0,
}

const TRICKY = { client_kind: '<b>種別</b>', model_name: `<img src=x onerror="window.__pwned=1">&"' 👨‍👩‍👧‍👦`, model_version: 'v'.repeat(120) }

function usage(from: string, to: string, runs: number) {
  const counts = { ...zero, runs_count: runs, tickets_count: runs, completed_count: runs, run_tokens: runs * 1000 }
  return { from_date: from, to_date: to, timezone: 'Asia/Tokyo', totals: counts, daily: runs ? [{ ...counts, date: from }] : [], models: runs ? [{ ...counts, ...TRICKY }] : [] }
}

function runList(page: number, total: number) {
  const per = 20
  const items = Array.from({ length: Math.max(0, Math.min(per, total - (page - 1) * per)) }, (_, i) => ({
    run_id: `run-${page}-${i}`, seq: (page - 1) * per + i + 1, submitted_at: Date.UTC(2026, 10, 1, 3, i), status: 'completed',
    ticket_status_category: 'done', ...TRICKY, tokens: 1000, turns: 3, wall_clock_min: 5,
  }))
  return { items, page, per_page: per, total, total_pages: Math.max(1, Math.ceil(total / per)) }
}

interface World { calls: URLSearchParams[]; hold: (() => void) | null }

async function mockInsights(page: Page, runsFor: (from: string | null) => number): Promise<World> {
  const w: World = { calls: [], hold: null }
  await page.addInitScript(() => { (window as unknown as { __pwned: number }).__pwned = 0 })
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/v1/me') return route.fulfill({ json: me })
    if (path === '/api/v1/me/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
    if (path === `/api/v1/projects/${KEY}/agent-usage`) {
      w.calls.push(url.searchParams)
      const from = url.searchParams.get('from_date')
      // 1つ目の期間の応答だけを遅らせる（古い応答が後から届く場面）
      if (from === '2026-01-01' && w.hold === null) await new Promise<void>((r) => { w.hold = r })
      return route.fulfill({ json: usage(from ?? '2026-11-01', url.searchParams.get('to_date') ?? '2026-11-30', runsFor(from)) })
    }
    if (path === `/api/v1/projects/${KEY}/agent-usage/runs`) {
      const n = runsFor(url.searchParams.get('from_date'))
      return route.fulfill({ json: runList(Number(url.searchParams.get('page') ?? '1'), n) })
    }
    if (path === `/api/v1/projects/${KEY}`) return route.fulfill({ json: { key: KEY, name: 'デモ', timezone: 'Asia/Tokyo', settings: {}, version: 1, workflow: { statuses: [] }, members: [] } })
    return route.fulfill({ json: { items: [], total: 0, page: 1, per_page: 50, total_pages: 0 } })
  })
  return w
}

test('期間を変えて［更新］すると、その期間で実績と明細を取り直す。頁を送っても期間を保つ', async ({ page }) => {
  const w = await mockInsights(page, (from) => (from === '2026-06-01' ? 45 : 3))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/p/${KEY}/insights`)
  await expect(page.locator('input[type="date"]').first()).toHaveValue('2026-11-01')
  await page.locator('input[type="date"]').first().fill('2026-06-01')
  await page.locator('input[type="date"]').nth(1).fill('2026-06-30')
  const runs = page.waitForRequest((r) => r.url().includes('/agent-usage/runs') && r.url().includes('from_date=2026-06-01'))
  await page.getByRole('button', { name: '更新' }).click()
  const req = new URL((await runs).url())
  expect(req.searchParams.get('to_date')).toBe('2026-06-30')
  expect(w.calls.at(-1)?.get('from_date')).toBe('2026-06-01')
  const pager = page.getByRole('navigation', { name: '実行明細' })
  await expect(pager).toContainText('1 / 3')
  await expect(pager).toContainText('45件')

  const next = page.waitForRequest((r) => r.url().includes('/agent-usage/runs') && r.url().includes('page=2'))
  await pager.getByRole('button', { name: '次へ' }).click()
  const second = new URL((await next).url())
  expect(second.searchParams.get('from_date')).toBe('2026-06-01')
  await expect(pager).toContainText('2 / 3')
  await expect(pager.getByRole('button', { name: '前へ' })).toBeEnabled()
})

test('古い期間の応答が後から届いても、新しい期間の結果を上書きしない', async ({ page }) => {
  const w = await mockInsights(page, (from) => (from === '2026-01-01' ? 7 : from === '2026-02-01' ? 2 : 0))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/p/${KEY}/insights`)
  const [fromBox, toBox] = [page.locator('input[type="date"]').first(), page.locator('input[type="date"]').nth(1)]
  await fromBox.fill('2026-01-01')
  await toBox.fill('2026-01-31')
  await page.getByRole('button', { name: '更新' }).click()
  await expect.poll(() => w.hold !== null).toBe(true)
  // 1つ目が保留されている間に、別の期間で取り直す（［更新］は読み込み中は押せないので submit で送る）
  await fromBox.fill('2026-02-01')
  await toBox.fill('2026-02-28')
  await page.locator('form.period').evaluate((f: HTMLFormElement) => f.requestSubmit())
  await expect(page.getByRole('navigation', { name: '実行明細' })).toContainText('2件')
  w.hold!()
  await page.waitForTimeout(300)
  await expect(page.getByRole('navigation', { name: '実行明細' })).toContainText('2件')
  await expect(fromBox).toHaveValue('2026-02-01')
})

test('記録が0件の期間は、その旨を出す', async ({ page }) => {
  await mockInsights(page, () => 0)
  await page.goto(`/p/${KEY}/insights`)
  await expect(page.getByText('この期間の記録はありません')).toBeVisible()
})

for (const width of [1440, 390]) {
  test(`モデル名・版・種別の特殊文字は文字のまま出て、要素にならず、頁を横にはみ出さない（${width}px）`, async ({ page }, info) => {
    await mockInsights(page, () => 3)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/p/${KEY}/insights`)
    const models = page.locator('table').filter({ has: page.getByRole('columnheader', { name: '版' }) })
    await expect(models.getByRole('cell', { name: TRICKY.model_name })).toBeVisible()
    await expect(models.getByRole('cell', { name: TRICKY.client_kind })).toBeVisible()
    expect(await page.evaluate(() => document.querySelectorAll('img[src="x"]').length + [...document.querySelectorAll('b')].filter((b) => b.textContent === '種別').length)).toBe(0)
    expect(await page.evaluate(() => (window as unknown as { __pwned: number }).__pwned)).toBe(0)
    // 長い版は表の箱の中で横に送り、頁は横にはみ出さない
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
    const path = info.outputPath(`insights-${width}.png`)
    await page.screenshot({ path, fullPage: true })
    await info.attach(`insights-${width}`, { path, contentType: 'image/png' })
  })
}

test('明細の番号を押すと、そのチケットの詳細へ移る', async ({ page }) => {
  await mockInsights(page, () => 3)
  await page.goto(`/p/${KEY}/insights`)
  await page.getByRole('link', { name: '#2', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/tickets/2$`))
})
