import { expect, test, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * 自分の設定の表示名（`/me`）と、アプリケーション設定（`/admin/settings`、`Design.md` 10.3、`ApiDesign.md` 11.1〜11.2。実サーバ）。
 *
 * - 表示名は**使い捨てのユーザ**で変える（共有の admin の名前を変えると、他の spec が名前で探す行を外す）
 * - アプリ設定は**サーバ全体に効く**。変えるのは影響の無い `log_level` だけで、**元の値へ戻し、戻ったことを確かめる**
 * - 「締め出されうる設定は確認しないと元に戻す」は構想（規約「権限と設定」、pb-97）で未実装なので見ない
 * - パスワード変更の境界と誤りは `auth-flows.spec.ts` が見ている
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-me-'
const PASSWORD = 'me-password-1234'
let admin: Page
let userId = ''

async function csrf(p: Page) {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

interface Setting { key: string; value: string | null; source: string; editable: boolean; secret: boolean; restart_required: boolean; layer: number; env_key: string; value_type: string; allowed: string[] | null }

async function settings(): Promise<Setting[]> {
  return ((await (await api(admin).get('/api/v1/admin/settings')).json()) as { items: Setting[] }).items
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
})

test.afterAll(async () => {
  if (!admin) return
  if (userId) expect((await api(admin).delete(`/api/v1/admin/users/${userId}`, { headers: await csrf(admin) })).status()).toBe(204)
  const left = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}`)).json()) as { items: unknown[] }
  expect(left.items).toHaveLength(0)
  await admin.context().close()
})

test('表示名：空は保存できず、60字は通り 61字目は打てない。特殊文字はメニューに文字のまま出る', async ({ browser }) => {
  const email = `${PREFIX}${Date.now()}@example.com`
  const u = await api(admin).post('/api/v1/admin/users', { headers: await csrf(admin), data: { display_name: `${PREFIX}本人`, email, password_mode: 'manual', password: PASSWORD, must_change_password: false } })
  expect(u.status(), await u.text()).toBe(201)
  userId = ((await u.json()) as { id: string }).id
  const page = await (await browser.newContext()).newPage()
  await page.setViewportSize({ width: 1440, height: 900 })
  expect((await api(page).post('/api/v1/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(200)

  await page.goto('/me')
  const name = page.locator('input[name="display_name"]')
  const save = page.getByRole('button', { name: '保存', exact: true }).first()
  await name.fill('   ')
  const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/me') && r.request().method() === 'PATCH', { timeout: 3_000 }).catch(() => null)
  if (await save.isEnabled()) await save.click()
  const res = await sent
  // 送らないか、送ったら 422 を欄の下に出す。どちらでも名前は変わらない
  if (res !== null) {
    expect(res.status()).toBe(422)
    await expect(page.locator('.field .detail').first()).toBeVisible()
  }
  expect(((await (await api(page).get('/api/v1/me')).json()) as { actor: { display_name: string } }).actor.display_name).toBe(`${PREFIX}本人`)

  await name.fill('あ'.repeat(61))
  expect([...(await name.inputValue())].length).toBe(60)
  expect((await api(page).patch('/api/v1/me', { headers: await csrf(page), data: { display_name: 'い'.repeat(61) } })).status()).toBe(422)

  const tricky = `${PREFIX}<b>太字</b>&"' 👨‍👩‍👧‍👦`
  await page.reload()
  await name.fill(tricky)
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/me') && r.request().method() === 'PATCH')
  await save.click()
  expect((await saved).status()).toBe(200)
  // 左下のユーザメニューに、文字のまま出る
  await expect(page.getByRole('button', { name: new RegExp(tricky.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toBeVisible()
  expect(await page.evaluate(() => [...document.querySelectorAll('b')].filter((b) => b.textContent === '太字').length)).toBe(0)
  await page.context().close()
})

test('アプリ設定：実行時の設定を変えると保存され、既定へ戻せる。変えられない設定は環境変数の名前を出す', async () => {
  const before = (await settings()).find((s) => s.key === 'log_level')!
  test.skip(!before.editable, 'log_level が環境変数などで固定されている')
  const original = before.source === 'database' ? before.value : null
  const next = before.value === 'debug' ? 'info' : 'debug'
  try {
    await admin.goto('/admin/settings')
    const row = admin.locator('.row').filter({ has: admin.locator('select option[value="debug"]') }).first()
    await row.locator('select').selectOption(next)
    await expect(admin.getByText('変更あり').first()).toBeVisible()
    const put = admin.waitForResponse((r) => r.url().endsWith('/api/v1/admin/settings') && r.request().method() === 'PUT')
    await admin.getByRole('button', { name: '変更を保存' }).click()
    expect((await put).status()).toBe(200)
    expect((await settings()).find((s) => s.key === 'log_level')!.value).toBe(next)
    await admin.reload()
    await expect(row.locator('select')).toHaveValue(next)
  } finally {
    // **必ず元へ戻す**（サーバ全体に効く）
    const r = await api(admin).put('/api/v1/admin/settings', { headers: await csrf(admin), data: { items: [{ key: 'log_level', value: original }] } })
    expect(r.status()).toBe(200)
  }
  const after = (await settings()).find((s) => s.key === 'log_level')!
  expect(after.value).toBe(before.value)
  expect(after.source).toBe(before.source)

  // 画面から変えられない設定（秘密でないもの）は、変える場所（環境変数の名前）を出す
  const fixed = (await settings()).find((s) => !s.editable && !s.secret)
  await admin.goto('/admin/settings')
  if (fixed) await expect(admin.getByText(fixed.env_key).first()).toBeVisible()
  // 再起動が要る設定の群には、その旨を出す
  if ((await settings()).some((s) => s.restart_required)) await expect(admin.getByText('変更には再起動が要ります', { exact: true })).toBeVisible()
})

test('アプリ設定：値域の外・知らないキー・変えられないキーは API が拒み、値は変わらない', async () => {
  const h = await csrf(admin)
  const before = await settings()
  const fixed = before.find((s) => !s.editable)!
  for (const [items, status] of [
    [[{ key: 'log_level', value: 'verbose' }], 422],
    [[{ key: 'no_such_setting', value: 'x' }], 422],
    [[], 422],
    [[{ key: fixed.key, value: 'x' }], 409],
  ] as const) {
    expect((await api(admin).put('/api/v1/admin/settings', { headers: h, data: { items } })).status(), JSON.stringify(items)).toBe(status)
  }
  const after = await settings()
  expect(after.map((s) => [s.key, s.value, s.source])).toEqual(before.map((s) => [s.key, s.value, s.source]))
})

test('アプリ設定：秘密の設定も、変える場所（`<KEY>_FILE` が指すファイル）を出す（GuiDesign.md 5.12）', async () => {
  // 設計は env_key を source によらず出すと定める。秘密の行も、値は伏せたまま理由の行を出す
  const secret = (await settings()).find((s) => s.secret && !s.editable)
  test.skip(!secret, '秘密の設定が無い')
  await admin.goto('/admin/settings')
  const row = admin.locator('.row').filter({ has: admin.locator('.value.masked') }).filter({ hasText: secret!.env_key })
  await expect(row.first()).toBeVisible({ timeout: 3_000 })
  // 秘密のファイルで与えたなら、起動前の文言より先に `<KEY>_FILE` を出す（5.12 のモック）
  if (secret!.source === 'secret_file') {
    await expect(row.first().locator('.reason')).toHaveText(`${secret!.env_key}_FILE が指すファイルで固定されています`)
  }
})
