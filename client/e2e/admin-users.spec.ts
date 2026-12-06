import { expect, test, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login, submitLogin } from './fixtures/session'

/**
 * ユーザ管理（`/admin/users`、`GuiDesign.md` 5.6、`ApiDesign.md` 6章。実サーバ）。
 *
 * 作成 → 詳細 → 無効化 → そのユーザでログインできない、と、形式の誤り・重複・境界値・特殊文字・自分自身への操作の拒否。
 * **「最後の管理者を外す」の拒否は見ない**——e2e の admin が複数いて最後の1人を作れず、作ろうとすると並走する spec を壊す。
 * 作ったユーザは最後に消し、残っていないことを数える。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-users-'
let admin: Page
let me = ''
const ids: string[] = []

async function csrf(page: Page) {
  return { 'X-PB-CSRF': (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
  me = ((await (await api(admin).get('/api/v1/me')).json()) as { actor: { id: string } }).actor.id
})

test.afterAll(async () => {
  if (!admin) return
  test.setTimeout(120_000)
  const found = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}&per_page=100`)).json()) as { items: { id: string }[] }
  for (const u of found.items) expect((await api(admin).delete(`/api/v1/admin/users/${u.id}`, { headers: await csrf(admin) })).status()).toBe(204)
  const left = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}`)).json()) as { items: unknown[] }
  expect(left.items).toHaveLength(0)
  await admin.context().close()
})

test('作成 → 生成したパスワードを1回だけ見せる → 詳細 → 無効化 → そのユーザはログインできない', async ({ browser }) => {
  test.slow()
  const page = admin
  const email = `${PREFIX}flow-${Date.now()}@example.com`
  await page.goto('/admin/users')
  await page.getByRole('button', { name: '+ ユーザー追加' }).click()
  const dialog = page.getByRole('dialog', { name: 'ユーザーを追加' })
  await dialog.locator('input[name="display_name"]').fill(`${PREFIX}流れ`)
  await dialog.locator('input[name="email"]').fill(email)
  const created = page.waitForResponse((r) => r.url().endsWith('/api/v1/admin/users') && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: '追加', exact: true }).click()
  const res = await created
  expect(res.status()).toBe(201)
  const body = (await res.json()) as { id: string; generated_password: string }
  ids.push(body.id)
  // 生成したパスワードはこの画面でだけ見える
  await expect(page.getByText(body.generated_password)).toBeVisible()
  await page.getByRole('dialog').locator('button.primary', { hasText: '閉じる' }).click()
  await expect(page.getByText(body.generated_password)).toHaveCount(0)

  await page.getByRole('link', { name: `${PREFIX}流れ` }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/users/${body.id}$`))

  // 無効化（一覧の操作メニューから。確認を挟む）
  await page.goto('/admin/users')
  await page.getByRole('button', { name: `${PREFIX}流れ の操作メニュー` }).click()
  await page.getByRole('menuitem', { name: '無効化' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '無効化する' }).click()
  await expect(page.getByRole('row').filter({ hasText: email })).toContainText('無効')

  // 無効なアカウントは「存在しない」と同じ文言で弾く（ApiDesign.md 3.1）
  const other = await (await browser.newContext()).newPage()
  await other.goto('/login')
  expect(await submitLogin(other, email, body.generated_password)).toBe(401)
  await expect(other.getByRole('alert')).toHaveText('メールアドレスまたはパスワードが正しくありません')
  await other.context().close()
})

test('メールの形式の誤り・重複は理由を出してモーダルを閉じない。表示名は60字まで打て、61字目は打てない', async () => {
  const page = admin
  const dup = `${PREFIX}dup-${Date.now()}@example.com`
  const made = await api(admin).post('/api/v1/admin/users', { headers: await csrf(admin), data: { display_name: `${PREFIX}重複の元`, email: dup, password_mode: 'generate' } })
  expect(made.status()).toBe(201)
  await page.goto('/admin/users')
  await page.getByRole('button', { name: '+ ユーザー追加' }).click()
  const dialog = page.getByRole('dialog', { name: 'ユーザーを追加' })
  const name = dialog.locator('input[name="display_name"]')
  await name.fill('あ'.repeat(61))
  await expect(name).toHaveValue('あ'.repeat(60))
  await name.fill(`${PREFIX}重複`)
  for (const [email, status] of [['not-an-email', 422], ['山田 <a@example.com>', 422], [dup, 409]] as const) {
    await dialog.locator('input[name="email"]').fill(email)
    const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/admin/users') && r.request().method() === 'POST', { timeout: 3_000 }).catch(() => null)
    await dialog.getByRole('button', { name: '追加', exact: true }).click()
    const res = await sent
    // 画面で止める（送らない）か、サーバの理由を出すかのどちらか。どちらでもモーダルは閉じない
    await expect(dialog, email).toBeVisible()
    if (res === null) {
      // ブラウザが送信を止めた（type="email" の検証）。欄が無効と判定されている
      expect(await dialog.locator('input[name="email"]').evaluate((el: HTMLInputElement) => el.validity.valid), email).toBe(false)
    } else {
      expect(res.status(), email).toBe(status)
      await expect(dialog.locator('.detail, [role="alert"], .field-error').first(), email).toBeVisible()
    }
  }
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  // API でも表示名 61字は 422
  expect((await api(admin).post('/api/v1/admin/users', { headers: await csrf(admin), data: { display_name: 'あ'.repeat(61), email: `${PREFIX}long-${Date.now()}@example.com` } })).status()).toBe(422)
})

test('特殊文字の表示名は一覧と詳細で文字のまま出て、要素にならない', async () => {
  const page = admin
  const display = `${PREFIX}<b>太字</b>&"' 👨‍👩‍👧‍👦`
  const r = await api(admin).post('/api/v1/admin/users', { headers: await csrf(admin), data: { display_name: display, email: `${PREFIX}tricky-${Date.now()}@example.com` } })
  expect(r.status(), await r.text()).toBe(201)
  const id = ((await r.json()) as { id: string }).id
  await page.goto('/admin/users')
  await expect(page.getByRole('link', { name: display })).toHaveText(display)
  await page.goto(`/admin/users/${id}`)
  await expect(page.getByText(display).first()).toBeVisible()
  expect(await page.evaluate(() => [...document.querySelectorAll('b')].filter((b) => b.textContent === '太字').length)).toBe(0)
})

test('自分自身は無効化も削除もできない（画面に出さず、API は 409）', async () => {
  const page = admin
  await page.goto(`/admin/users/${me}`)
  await expect(page.getByRole('button', { name: /^無効化$/ })).toHaveCount(0)
  const h = await csrf(admin)
  const cur = (await (await api(admin).get(`/api/v1/admin/users/${me}`)).json()) as { version?: number }
  const off = await api(admin).patch(`/api/v1/admin/users/${me}`, { headers: cur.version === undefined ? h : { ...h, 'If-Match': `"${cur.version}"` }, data: { is_active: false } })
  expect(off.status()).toBe(409)
  expect(((await off.json()) as { error: { code: string } }).error.code).toBe('self_modification_forbidden')
  const del = await api(admin).delete(`/api/v1/admin/users/${me}`, { headers: h })
  expect(del.status()).toBe(409)
})
