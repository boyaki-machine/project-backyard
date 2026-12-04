import { expect, test, type Page } from '@playwright/test'

import { hasPassword, login } from './fixtures/session'
import { api as withRetry } from './fixtures/api'

/**
 * タイムライン（PC）を実サーバで確かめる（Development.md 8.8。pb-428）。
 *
 * **モックの応答が本物と同じ形かを確かめる。** `timeline-deps-ripple` などはモックで境界値と準正常を見るが、
 * モックは書いた人が想定した値しか返さない。ここでは連鎖のずらしと依存の作成を本物へ送り、
 * 「他の人が先に変えた」の 409 を本物で作る。日付は今日から数える（Development.md 8.8）。
 *
 * プロジェクトはこの spec で作り、最後に消す。
 */

test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const MIN = 60_000

interface Ctx { page: Page; key: string; headers: Record<string, string> }

async function api(c: Ctx, method: 'get' | 'post' | 'patch', path: string, data?: unknown, ifMatch?: number) {
  const headers = ifMatch === undefined ? c.headers : { ...c.headers, 'If-Match': `"${ifMatch}"` }
  const r = await withRetry(c.page)[method](`/api/v1/projects/${c.key}${path}`, { headers, data })
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBe(true)
  return r.json()
}

async function setup(page: Page): Promise<Ctx & { seqs: number[]; t0: number }> {
  await page.setViewportSize({ width: 1600, height: 900 })
  await login(page)
  const headers = { 'X-PB-CSRF': (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
  const key = `tlsrv${Date.now().toString(36)}${test.info().workerIndex}`
  const made = await withRetry(page).post('/api/v1/projects', { headers, data: { key, name: 'タイムラインの実サーバ', workflow_template: 'simple' } })
  expect(made.status(), await made.text()).toBe(201)
  const c: Ctx = { page, key, headers }
  const epic = await api(c, 'post', '/tickets', { type: 'epic', title: '本番の流れ' })
  const project = await api(c, 'get', '')
  await api(c, 'patch', '', { settings: { ...project.settings, views: { ...(project.settings?.views ?? {}), timeline: true }, timeline_epics: [epic.seq] } }, project.version)
  // いまから30分後に始まる、20分ずつの3件を FS でつなぐ（時間重複チェック付き＝メインのレーン）。
  // **1分の隙間を空ける**——接していると継ぎ目の ◆ が先行の終了の取っ手を覆う（pb-440）
  const t0 = Math.ceil((Date.now() + 30 * MIN) / MIN) * MIN
  const seqs: number[] = []
  for (let i = 0; i < 3; i++) {
    const t = await api(c, 'post', '/tickets', { type: 'task', title: `段${i + 1}`, parent_seq: epic.seq, all_day: false, no_overlap: true, start_at: t0 + i * 20 * MIN, due_at: t0 + (i + 1) * 20 * MIN - MIN })
    seqs.push(t.seq)
  }
  for (let i = 0; i < 2; i++) await api(c, 'post', `/tickets/${seqs[i]}/links`, { target_seq: seqs[i + 1], link_type: 'FS', lag_days: 0, lag_seconds: 0 })
  return { ...c, seqs, t0 }
}

async function teardown({ page, key, headers }: Ctx): Promise<void> {
  await withRetry(page).post(`/api/v1/projects/${key}/archive`, { headers })
  const removed = await withRetry(page).delete(`/api/v1/projects/${key}`, { headers, data: { confirm_key: key } })
  expect(removed.status(), await removed.text()).toBe(204)
}

async function dragEnd(page: Page, seq: number, dx: number) {
  const h = (await page.locator(`.bar[data-seq="${seq}"] .hE`).boundingBox())!
  await page.mouse.move(h.x + h.width / 2 + 0.2, h.y + h.height / 2 + 0.3)
  await page.mouse.down()
  await page.mouse.move(h.x + h.width / 2 + dx, h.y + h.height / 2 + 0.6, { steps: 6 })
  await page.mouse.up()
}

test('連鎖のずらしは本物の試算と確定で後続を送り、他の人が先に変えたら本物の 409 から試算し直す', async ({ page }) => {
  const c = await setup(page)
  try {
    const [a, b, z] = c.seqs as [number, number, number]
    await page.goto(`/p/${c.key}/timeline?at=${c.t0 - 10 * MIN}`)
    const notice = page.locator('.tl-notice')
    await expect(page.locator(`.bar[data-seq="${z}"]`)).toBeVisible()

    // 本物の試算：後ろの2件が動く
    await dragEnd(page, a, 40.3)
    await expect(notice).toContainText('後ろの2件が動きます')
    // 試算を出した後に、他の人が後続 b の題名を変えた（版が上がる）→ 確定は本物の 409
    const cur = await api(c, 'get', `/tickets/${b}`)
    await api(c, 'patch', `/tickets/${b}`, { title: '段2（他の人が直した）' }, cur.version)
    const isCommit = (r: import('@playwright/test').Response) => r.url().endsWith(`/tickets/${a}/reschedule`) && (r.request().postDataJSON() as { dry_run: boolean }).dry_run === false
    const conflict = page.waitForResponse(isCommit)
    await notice.getByRole('button', { name: '確定' }).click()
    expect((await conflict).status()).toBe(409)
    await expect(notice).toContainText('他の人の変更を受けて試算し直しました')
    // 試算し直した後の確定は、新しい版で通る
    const done = page.waitForResponse(isCommit)
    await notice.getByRole('button', { name: '確定' }).click()
    expect((await done).status()).toBe(200)
    await expect(notice).toContainText('確定しました（3件を動かしました）')
    const after = await api(c, 'get', `/tickets/${z}`)
    expect(after.start_at).toBeGreaterThan(c.t0 + 40 * MIN)
    expect(after.start_at % MIN).toBe(0)
  } finally {
    await teardown(c)
  }
})

test('依存を引くと本物に残り、再読み込みしても線が出る', async ({ page }) => {
  const c = await setup(page)
  try {
    const [a, , z] = c.seqs as [number, number, number]
    await page.goto(`/p/${c.key}/timeline?at=${c.t0 - 10 * MIN}`)
    const src = page.locator(`.bar[data-seq="${a}"]`)
    const dst = page.locator(`.bar[data-seq="${z}"]`)
    await expect(dst).toBeVisible()
    const lines = page.locator('.tl-deps .dep')
    const before = await lines.count()
    const p = (await src.boundingBox())!
    const q = (await dst.boundingBox())!
    // a の前半（開始 S）から z の前半（開始 S）へ＝ SS
    await page.mouse.move(p.x + p.width * 0.2 + 0.3, p.y + p.height / 2 + 0.4)
    await page.mouse.down()
    await page.mouse.move(p.x + p.width * 0.2 + 18.6, p.y + p.height / 2 + 21.2, { steps: 3 })
    await page.mouse.move(q.x + q.width * 0.2 + 0.7, q.y + q.height / 2 + 0.2, { steps: 5 })
    await expect(page.locator('.tl-deptag')).toHaveText(`SS ${c.key}-${a} → ${c.key}-${z}`)
    const made = page.waitForResponse((r) => r.url().endsWith(`/tickets/${a}/links`) && r.request().method() === 'POST')
    await page.mouse.up()
    expect((await made).status()).toBe(201)
    await expect(page.locator('.tl-notice')).toContainText(`依存を作りました（SS ${c.key}-${a} → ${c.key}-${z}）`)
    await page.keyboard.press('Escape')
    const detail = await api(c, 'get', `/tickets/${a}`)
    expect(detail.links.map((l: { link_type: string; ticket: { seq: number } }) => `${l.link_type}:${l.ticket.seq}`)).toContain(`SS:${z}`)
    await page.reload()
    await expect(dst).toBeVisible()
    await expect(lines).toHaveCount(before + 1)
  } finally {
    await teardown(c)
  }
})
