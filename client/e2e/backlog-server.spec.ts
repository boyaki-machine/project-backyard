import { expect, test, type Page } from '@playwright/test'

import { hasPassword, login } from './fixtures/session'
import { backlogSection, constIn, dragRow, onstage, rowOf, titles } from './fixtures/backlog-world'
import { api } from './fixtures/api'

/**
 * バックログ（PC）を実サーバで確かめる（Development.md 8.8。pb-427）。
 *
 * **モックの応答が本物と同じ形かを確かめる。** `backlog-drag-bounds` などはモックで境界値と準正常を見るが、
 * モックは書いた人が想定した値しか返さない。ここでは「他の人が先に変えた」を本物で作り、
 * 実サーバが返す状態コードと、取り直した後の並びを見る。
 *
 * プロジェクトはこの spec で作り、最後に消す。
 */

test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const MAX_TITLE = constIn('components/NewTicketModal.vue', 'MAX_TITLE')
const jp = (n: number, unit = '日本語の題名') => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)

interface Ctx { page: Page; key: string; headers: Record<string, string> }

async function setup(page: Page, titlesToMake: string[]): Promise<Ctx & { seqs: Record<string, number> }> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page)
  const headers = { 'X-PB-CSRF': (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
  const key = `blsrv${Date.now().toString(36)}${test.info().workerIndex}`
  const made = await api(page).post('/api/v1/projects', { headers, data: { key, name: 'バックログの実サーバ', workflow_template: 'simple' } })
  expect(made.status(), await made.text()).toBe(201)
  const seqs: Record<string, number> = {}
  for (const title of titlesToMake) {
    const r = await api(page).post(`/api/v1/projects/${key}/tickets`, { headers, data: { type: 'task', title } })
    expect(r.status(), await r.text()).toBe(201)
    seqs[title] = (await r.json()).seq
  }
  return { page, key, headers, seqs }
}

async function teardown({ page, key, headers }: Ctx): Promise<void> {
  await api(page).post(`/api/v1/projects/${key}/archive`, { headers })
  const removed = await api(page).delete(`/api/v1/projects/${key}`, { headers, data: { confirm_key: key } })
  expect(removed.status(), await removed.text()).toBe(204)
}

async function patch(c: Ctx, seq: number, data: Record<string, unknown>) {
  const cur = await (await api(c.page).get(`/api/v1/projects/${c.key}/tickets/${seq}`)).json()
  const r = await api(c.page).patch(`/api/v1/projects/${c.key}/tickets/${seq}`, { headers: { ...c.headers, 'If-Match': `"${cur.version}"` }, data })
  expect(r.status(), await r.text()).toBe(200)
}

test('並べ替えは再読み込みで残り、他の人が先に変えた後の操作は本物の 409 を受けてサーバの並びへ戻る', async ({ page }) => {
  const c = await setup(page, ['いち', 'に', 'さん', 'よん'])
  try {
    await page.goto(`/p/${c.key}/backlog`)
    const bl = backlogSection(page)
    await expect.poll(() => titles(bl)).toEqual(['いち', 'に', 'さん', 'よん'])

    // 先頭と末尾（境界）。再読み込みで残る。**画面は応答の前に動く**ので、応答を待ってから読み込み直す
    const moveDone = () => page.waitForResponse((r) => r.url().endsWith('/move'))
    let done = moveDone()
    await dragRow(page, 'よん', rowOf(page, 'いち'), 0.12)
    expect((await done).status()).toBe(200)
    await expect.poll(() => titles(bl)).toEqual(['よん', 'いち', 'に', 'さん'])
    done = moveDone()
    await dragRow(page, 'よん', rowOf(page, 'さん'), 0.88)
    expect((await done).status()).toBe(200)
    await expect.poll(() => titles(bl)).toEqual(['いち', 'に', 'さん', 'よん'])
    await page.reload()
    await expect.poll(() => titles(backlogSection(page))).toEqual(['いち', 'に', 'さん', 'よん'])

    // 他の人が「に」の版を上げた。画面は古い版のまま「に」を「いち」の子にする → 本物の 409
    await patch(c, c.seqs['に']!, { title: 'に' })
    const conflict = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/tickets/${c.seqs['に']}`))
    await dragRow(page, 'に', rowOf(page, 'いち'), 0.5)
    expect((await conflict).status()).toBe(409)
    await expect.poll(() => titles(backlogSection(page))).toEqual(['いち', 'に', 'さん', 'よん'])
    await expect(page.getByRole('button', { name: 'いち の配下を開閉する' })).toHaveCount(0)

    // 他の人が「さん」を「いち」の子にした。画面は古いまま、根の「よん」を「さん」の直前へ。
    // **本物は 200 で受ける**——人の経路の基準は親を問わず、プロジェクトで1本の sort_key の隣を指す
    // （ApiDesign.md 9.4.1。基準を同じ親に限るのは計画の経路だけ）。モックの 422 は not_stageable で作る
    await patch(c, c.seqs['さん']!, { parent_seq: c.seqs['いち'] })
    const moved = page.waitForResponse((r) => r.url().endsWith(`/tickets/${c.seqs['よん']}/move`))
    await dragRow(page, 'よん', rowOf(page, 'さん'), 0.12)
    const res = await moved
    expect(res.status(), await res.text()).toBe(200)
    // 再読み込みでサーバの並び（さん は いち の配下、よん は に の後ろ）になる
    await page.reload()
    await expect(page.getByRole('button', { name: 'いち の配下を開閉する' })).toBeVisible()
    await expect.poll(() => titles(backlogSection(page))).toEqual(['いち', 'さん', 'に', 'よん'])
  } finally {
    await teardown(c)
  }
})

test(`新規チケットは ${MAX_TITLE} 字の題名で作れ、スプリントは開始と終了ができる。開いた後に他の人が始めていれば本物の 409`, async ({ page }) => {
  const c = await setup(page, ['上げる行'])
  try {
    await page.goto(`/p/${c.key}/backlog`)
    // 新規チケット（境界）
    await page.getByRole('button', { name: '+ 新規チケット' }).first().click()
    await page.getByRole('dialog').getByLabel(/タイトル/).fill(jp(MAX_TITLE))
    await page.getByRole('dialog').getByRole('button', { name: '作成' }).click()
    await expect(page.getByRole('status')).toContainText('を作成しました')
    await expect.poll(() => titles(backlogSection(page))).toContain(jp(MAX_TITLE))

    // オンステージへ上げてスプリントを始め、終える
    await dragRow(page, '上げる行', onstage(page).locator('.section-head'), 0.5)
    await expect.poll(() => titles(onstage(page))).toEqual(['上げる行'])
    await onstage(page).getByRole('button', { name: 'スプリントを開始' }).click()
    await page.getByRole('dialog').getByLabel(/スプリント名/).fill('実サーバの週')
    await page.getByRole('dialog').getByRole('button', { name: '開始', exact: true }).click()
    await expect(page.getByRole('status')).toContainText('スプリント「実サーバの週」を開始しました（対象 1 件）')
    await onstage(page).getByRole('button', { name: 'スプリントを終了' }).click()
    await page.getByRole('dialog').getByRole('button', { name: '終了する' }).click()
    await expect(page.getByRole('status')).toContainText('スプリント「実サーバの週」を終了しました（完了 0 / 1 件）')

    // 画面を開いた後に、他の人がスプリントを始めた → 本物の 409 とその文言
    await page.reload()
    await expect(onstage(page).getByRole('button', { name: 'スプリントを開始' })).toBeVisible()
    const other = await api(page).post(`/api/v1/projects/${c.key}/sprints/start`, { headers: c.headers, data: { name: '他の人の週', all_day: true } })
    expect(other.status(), await other.text()).toBe(201)
    await onstage(page).getByRole('button', { name: 'スプリントを開始' }).click()
    await page.getByRole('dialog').getByLabel(/スプリント名/).fill('遅れた週')
    const started = page.waitForResponse((r) => r.url().endsWith('/sprints/start'))
    await page.getByRole('dialog').getByRole('button', { name: '開始', exact: true }).click()
    const res = await started
    expect(res.status()).toBe(409)
    const message = (await res.json()).error.message as string
    await expect(page.getByText(message)).toBeVisible()
    // 理由は一覧の位置に出る。再試行すると、取り直した語彙で見出しは他の人のスプリントになる
    await page.getByRole('button', { name: '再試行' }).click()
    await expect(onstage(page).getByText('他の人の週')).toBeVisible()
    await expect(onstage(page).getByRole('button', { name: 'スプリントを終了' })).toBeVisible()
  } finally {
    await teardown(c)
  }
})
