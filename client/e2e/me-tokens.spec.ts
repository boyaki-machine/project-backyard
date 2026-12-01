import { expect, test, type Browser, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * アクセストークン（`/me/tokens`、`GuiDesign.md` 5.8.1、`ApiDesign.md` 4.4。実サーバ）。
 *
 * 発行 → 値は1回だけ見える → 一覧に出る → そのトークンで API が通る → 失効 → 401。名前と期限の境界。
 * **使い捨てのユーザで行う**——共有の admin にトークンを積むと、発行できる本数の上限を他の spec と分け合う。
 * ユーザは最後に消す（トークンも CASCADE で消える）。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-tokens-'
const PASSWORD = 'tokens-password-1'
let admin: Page
let page: Page
let userId = ''

async function csrf(p: Page) {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

/** 使い捨てのユーザで API からログインした頁。**画面のログインの回数を使わない** */
async function signedIn(browser: Browser, email: string): Promise<Page> {
  const p = await (await browser.newContext()).newPage()
  await p.setViewportSize({ width: 1440, height: 900 })
  expect((await api(p).post('/api/v1/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(200)
  return p
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await login(admin)
  const email = `${PREFIX}${Date.now()}@example.com`
  const r = await api(admin).post('/api/v1/admin/users', { headers: await csrf(admin), data: { display_name: `${PREFIX}本人`, email, password_mode: 'manual', password: PASSWORD, must_change_password: false } })
  expect(r.status(), await r.text()).toBe(201)
  userId = ((await r.json()) as { id: string }).id
  page = await signedIn(browser, email)
})

test.afterAll(async () => {
  if (!admin) return
  if (userId) expect((await api(admin).delete(`/api/v1/admin/users/${userId}`, { headers: await csrf(admin) })).status()).toBe(204)
  const left = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}`)).json()) as { items: unknown[] }
  expect(left.items).toHaveLength(0)
  await page?.context().close()
  await admin.context().close()
})

test('発行 → 値は1回だけ見える → 一覧に出る → そのトークンで API が通る → 失効すると 401', async ({ playwright, baseURL }) => {
  await page.goto('/me/tokens')
  await expect(page.getByText('アクセストークンはまだありません')).toBeVisible()
  await page.getByRole('button', { name: /発行/ }).first().click()
  const dialog = page.getByRole('dialog', { name: 'アクセストークンを発行' })
  await dialog.locator('input[name="name"]').fill('CLI（検証）')
  const issued = page.waitForResponse((r) => r.url().endsWith('/api/v1/me/tokens') && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: '発行', exact: true }).click()
  const res = await issued
  expect(res.status()).toBe(201)
  const token = ((await res.json()) as { token: string }).token
  expect(token).toMatch(/^pb_api_/)

  const shown = page.getByRole('dialog', { name: 'アクセストークンを発行しました' })
  await expect(shown).toContainText(token)
  await expect(shown).toContainText('閉じると再表示できません')
  await shown.locator('button', { hasText: '閉じる' }).last().click()
  // 一覧には接頭辞だけが出る。値そのものはもう画面に無い
  const row = page.getByRole('row').filter({ hasText: 'CLI（検証）' })
  await expect(row).toBeVisible()
  await expect(page.getByText(token)).toHaveCount(0)

  const bearer = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
  expect((await bearer.get('/api/v1/me')).status()).toBe(200)

  await row.getByRole('button', { name: '失効' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '失効させる' }).click()
  await expect(row).toHaveCount(0)
  expect((await bearer.get('/api/v1/me')).status()).toBe(401)
  await bearer.dispose()
})

test('名前：空は発行できず、100字は通り 101字目は打てない。API は 101字・期限 0日・366日を 422', async () => {
  await page.goto('/me/tokens')
  await page.getByRole('button', { name: /発行/ }).first().click()
  const dialog = page.getByRole('dialog', { name: 'アクセストークンを発行' })
  const name = dialog.locator('input[name="name"]')
  await name.fill('   ')
  await expect(dialog.getByRole('button', { name: '発行', exact: true })).toBeDisabled()
  await name.fill('あ'.repeat(101))
  await expect(name).toHaveValue('あ'.repeat(100))
  // 期限の選択肢は1日〜365日の範囲に収まっている
  const days = await dialog.locator('input[name="expires_in_days"]').evaluateAll((xs) => xs.map((x) => Number((x as HTMLInputElement).value)))
  expect(days.length).toBeGreaterThan(0)
  for (const d of days) expect(d >= 1 && d <= 365, String(d)).toBe(true)
  await dialog.getByRole('button', { name: 'キャンセル' }).click()

  const h = await csrf(page)
  for (const [data, field] of [
    [{ name: 'あ'.repeat(101), expires_in_days: 30 }, 'name'],
    [{ name: '期限0日', expires_in_days: 0 }, 'expires_in_days'],
    [{ name: '期限366日', expires_in_days: 366 }, 'expires_in_days'],
    [{ name: '無期限', expires_in_days: null }, 'expires_in_days'],
  ] as const) {
    const r = await api(page).post('/api/v1/me/tokens', { headers: h, data })
    expect(r.status(), JSON.stringify(data)).toBe(422)
    const body = (await r.json()) as { error: { details: { field: string }[] } }
    expect(body.error.details.some((d) => d.field === field), JSON.stringify(body)).toBe(true)
  }
  // 境界の内側（1日・365日・100字）は通る。後片付けはユーザの削除で消える
  for (const data of [{ name: 'あ'.repeat(100), expires_in_days: 1 }, { name: '一年', expires_in_days: 365 }]) {
    expect((await api(page).post('/api/v1/me/tokens', { headers: h, data })).status(), JSON.stringify(data)).toBe(201)
  }
})
