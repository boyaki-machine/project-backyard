import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { hasPassword, login } from './fixtures/session'
import { jp, LIMITS } from './fixtures/ticket-detail-world'
import { api } from './fixtures/api'

/**
 * チケット詳細（PC）を実サーバで確かめる（Development.md 8.8。pb-426）。
 *
 * **モックの応答が本物と同じ形かを確かめる。** `ticket-detail-sections.spec.ts` はモックで境界値と
 * 準正常を見るが、モックは書いた人が想定した値しか返さない（学びと知見「テストの層を足した」）。
 * ここでは同じ境界値を実サーバへ送り、本物の 422・409 とその文言が画面のどこに出るかを見る。
 *
 * プロジェクトはこの spec で作り、最後に消す。
 */

test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

interface Ctx { page: Page; key: string; headers: Record<string, string> }

async function setup(page: Page): Promise<Ctx> {
  await login(page)
  const headers = { 'X-PB-CSRF': (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
  const key = `tdetail${Date.now().toString(36)}`
  const made = await api(page).post('/api/v1/projects', { headers, data: { key, name: '詳細の境界値', workflow_template: 'simple' } })
  expect(made.status(), await made.text()).toBe(201)
  return { page, key, headers }
}

async function teardown({ page, key, headers }: Ctx): Promise<void> {
  await api(page).post(`/api/v1/projects/${key}/archive`, { headers })
  const removed = await api(page).delete(`/api/v1/projects/${key}`, { headers, data: { confirm_key: key } })
  expect(removed.status(), await removed.text()).toBe(204)
}

async function ticket(req: APIRequestContext, c: Ctx, title: string, extra: Record<string, unknown> = {}): Promise<number> {
  const r = await req.post(`/api/v1/projects/${c.key}/tickets`, { headers: c.headers, data: { type: 'task', title, ...extra } })
  expect(r.status(), await r.text()).toBe(201)
  return (await r.json()).seq as number
}

const pane = (page: Page) => page.locator('.split-secondary')
const section = (page: Page, heading: string) =>
  pane(page).locator('section.block', { has: page.getByRole('heading', { name: heading }) })

test('サーバの上限：題名・参照の URL・ラベル・メモ・ずらしは上限ちょうどを受け、上限＋1を 422 で弾く', async ({ page }) => {
  const c = await setup(page)
  try {
    const req = page.request
    // 題名の上限は画面の maxlength と同じ値（ApiDesign.md 9.3）
    const ok = await ticket(req, c, jp(200))
    const over = await req.post(`/api/v1/projects/${c.key}/tickets`, { headers: c.headers, data: { type: 'task', title: jp(201) } })
    expect(over.status()).toBe(422)
    expect((await over.json()).error.details[0].field).toBe('title')

    const refs = `/api/v1/projects/${c.key}/tickets/${ok}/references`
    const url = (n: number) => 'https://example.com/' + 'a'.repeat(n - 'https://example.com/'.length)
    const good = await req.post(refs, { headers: c.headers, data: { kind: 'doc', url: url(LIMITS.url), label: jp(LIMITS.label), note: jp(LIMITS.note) } })
    expect(good.status(), await good.text()).toBe(201)
    for (const [field, data] of [
      ['url', { url: url(LIMITS.url + 1) }],
      ['label', { url: url(30), label: jp(LIMITS.label + 1) }],
      ['note', { url: url(30), note: jp(LIMITS.note + 1) }],
    ] as const) {
      const bad = await req.post(refs, { headers: c.headers, data: { kind: 'doc', ...data } })
      expect(bad.status(), field).toBe(422)
      expect((await bad.json()).error.details.map((d: { field: string }) => d.field), field).toContain(field)
    }

    const other = await ticket(req, c, 'ずらしの相手')
    const links = `/api/v1/projects/${c.key}/tickets/${ok}/links`
    const fs = await req.post(links, { headers: c.headers, data: { target_seq: other, link_type: 'FS', lag_days: LIMITS.lag, lag_seconds: 0 } })
    expect(fs.status(), await fs.text()).toBe(201)
    const id = (await fs.json()).id as string
    expect((await req.patch(`${links}/${id}`, { headers: c.headers, data: { lag_days: -LIMITS.lag } })).status()).toBe(200)
    for (const lag of [LIMITS.lag + 1, -LIMITS.lag - 1]) {
      const bad = await req.patch(`${links}/${id}`, { headers: c.headers, data: { lag_days: lag } })
      expect(bad.status(), String(lag)).toBe(422)
      expect((await bad.json()).error.details[0].code).toBe('invalid')
    }
    // 自分自身は 422 self_link、同じ組は 409 already_exists（モックで返している形）
    const self = await req.post(links, { headers: c.headers, data: { target_seq: ok, link_type: 'relates', lag_days: 0, lag_seconds: 0 } })
    expect(self.status()).toBe(422)
    expect((await self.json()).error.details[0]).toMatchObject({ field: 'target_seq', code: 'self_link' })
    const dup = await req.post(links, { headers: c.headers, data: { target_seq: other, link_type: 'FS', lag_days: 0, lag_seconds: 0 } })
    expect(dup.status()).toBe(409)
    expect((await dup.json()).error.code).toBe('already_exists')
  } finally {
    await teardown(c)
  }
})

test('画面から：完了条件・参考リンク・関連・ずらしを足し、再読み込みしても残る。重複の 409 はモーダルの中に本物の文言で出る', async ({ page }) => {
  const c = await setup(page)
  try {
    const me = await ticket(page.request, c, '実サーバで詳細を確かめる')
    const other = await ticket(page.request, c, '関連の相手になる仕事')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/p/${c.key}/tickets/${me}`)
    await expect(pane(page).locator('.title-view')).toHaveText('実サーバで詳細を確かめる')

    const dod = section(page, '完了条件 (DoD)')
    for (const body of ['単体試験が通ること', '設計文書を直すこと']) {
      await dod.getByRole('textbox', { name: '完了条件を追加' }).fill(body)
      await dod.getByRole('button', { name: '追加' }).click()
      await expect(dod.locator('.dod-body', { hasText: body })).toBeVisible()
    }
    await dod.getByRole('checkbox', { name: '完了条件「単体試験が通ること」を満たした' }).check()
    await expect(dod.locator('.dod-body.satisfied')).toHaveCount(1)

    const refs = section(page, '参考リンク')
    await refs.getByRole('button', { name: '+ 追加' }).click()
    const rm = page.getByRole('dialog', { name: '参考リンクを追加' })
    await rm.locator('input.ref-url').fill('https://example.com/設計')
    await rm.getByRole('textbox', { name: 'ラベル' }).fill('設計メモ')
    await rm.getByRole('button', { name: '追加' }).click()
    await expect(refs.locator('.ref-row')).toHaveCount(1)

    const rel = section(page, '関連チケット')
    const addFs = async () => {
      await rel.getByRole('button', { name: '+ 追加' }).click()
      const m = page.getByRole('dialog', { name: '関連チケットを追加' })
      await m.getByRole('radio', { name: /^関連/ }).check()
      await m.locator('.candidate', { hasText: `${c.key}-${other}` }).getByRole('radio').check()
      await m.getByRole('button', { name: '追加' }).click()
      return m
    }
    await expect((await addFs())).toHaveCount(0)
    await expect(rel.locator('.rel-row')).toHaveCount(1)
    // 同じ組をもう一度：サーバの 409 の文言が、モーダルの中にそのまま出る
    const m = await addFs()
    await expect(m.getByRole('alert')).not.toBeEmpty()
    const message = await m.getByRole('alert').textContent()
    await m.getByRole('button', { name: 'キャンセル' }).click()
    const dup = await api(page).post(`/api/v1/projects/${c.key}/tickets/${me}/links`, { headers: c.headers, data: { target_seq: other, link_type: 'relates', lag_days: 0, lag_seconds: 0 } })
    expect((await dup.json()).error.message).toBe(message!.trim())

    await page.reload()
    await expect(dod.locator('.dod-body')).toHaveText(['単体試験が通ること', '設計文書を直すこと'])
    await expect(dod.locator('.dod-body.satisfied')).toHaveCount(1)
    await expect(refs.locator('.ref-text')).toHaveText('設計メモ')
    await expect(rel.locator('.rel-row')).toContainText(`${c.key}-${other}`)
  } finally {
    await teardown(c)
  }
})

test('画面から：裏で題名が変わったあとに予定を直すと、本物の 409 を欄の下に出して入力を残す', async ({ page }) => {
  const c = await setup(page)
  try {
    const me = await ticket(page.request, c, '版の競合を確かめる')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/p/${c.key}/tickets/${me}`)
    await expect(pane(page).locator('.title-view')).toHaveText('版の競合を確かめる')

    // 画面が持っている版より先へ進める（別の人が直した）
    const path = `/api/v1/projects/${c.key}/tickets/${me}`
    const now = await (await api(page).get(path)).json()
    const bumped = await api(page).patch(path, { headers: { ...c.headers, 'If-Match': `"${now.version}"` }, data: { title: '裏で直した題名' } })
    expect(bumped.status(), await bumped.text()).toBe(200)

    const end = pane(page).locator('.meta-item.date', { has: page.locator('dt', { hasText: /^終了$/ }) })
    await end.locator('button.value-view').click()
    await end.getByLabel('期限').fill('2026-12-31')
    await end.getByLabel('期限').press('Enter')
    await expect(end.locator('.field-error')).not.toBeEmpty()
    await expect(end.getByLabel('期限')).toHaveValue('2026-12-31')
    // 出ている文言は、サーバが 409 で返す文言そのもの
    const stale = await api(page).patch(path, { headers: { ...c.headers, 'If-Match': `"${now.version}"` }, data: { title: 'x' } })
    expect(stale.status()).toBe(409)
    await expect(end.locator('.field-error')).toHaveText((await stale.json()).error.message)
  } finally {
    await teardown(c)
  }
})
