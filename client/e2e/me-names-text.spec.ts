import { expect, test, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * トークン名とエージェント名の特殊文字（`/me/tokens`・`/me/agents`、`GuiDesign.md` 5.8.1・5.8.2。実サーバ）。
 *
 * 画面から HTML の特殊文字・結合絵文字・全角空白・長い1語を含む名前で発行／登録し、読み直しても
 * 一覧と確認ダイアログに文字のまま出て（要素にならない）、頁が横に溢れないことを見る。
 * 上限（トークン名 100 字・エージェント名 60 字）は `me-tokens`・`agents-setup` が見ている。
 *
 * 使い捨てのユーザとプロジェクトで行い、最後に消して数える（トークンとエージェントはユーザと一緒に消える）。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-mename-'
const PASSWORD = 'mename-password-1'
/** 結合絵文字は1字に見えて UTF-16 で 11 単位。上限の内に収める */
const tricky = (n: number) => `<b>太字</b>&"' 👨‍👩‍👧‍👦　${'長'.repeat(n)}`
let admin: Page
let page: Page
let userId = ''
let key = ''

async function csrf(p: Page) {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

async function noBold(p: Page): Promise<void> {
  expect(await p.evaluate(() => [...document.querySelectorAll('b')].filter((b) => b.textContent === '太字').length)).toBe(0)
}

async function noOverflow(p: Page): Promise<void> {
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
}

test.beforeAll(async ({ browser }) => {
  // API でログインする。全件の実行ではログインの枠（IP あたり 10回/分）を待つことがあり、既定の時間では足りない
  test.setTimeout(120_000)
  admin = await (await browser.newContext()).newPage()
  await login(admin)
  const h = await csrf(admin)
  const email = `${PREFIX}${Date.now()}@example.com`
  const u = await api(admin).post('/api/v1/admin/users', { headers: h, data: { display_name: `${PREFIX}本人`, email, password_mode: 'manual', password: PASSWORD, must_change_password: false } })
  expect(u.status(), await u.text()).toBe(201)
  userId = ((await u.json()) as { id: string }).id
  key = `mnm${Date.now().toString(36)}${test.info().workerIndex}`
  expect((await api(admin).post('/api/v1/projects', { headers: h, data: { key, name: `${PREFIX}登録先`, workflow_template: 'simple' } })).status()).toBe(201)
  expect((await api(admin).put(`/api/v1/projects/${key}/members/${userId}`, { headers: h, data: { roles: ['project_member'] } })).ok()).toBe(true)

  page = await (await browser.newContext()).newPage()
  expect((await api(page).post('/api/v1/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(200)
})

test.afterAll(async () => {
  if (!admin) return
  test.setTimeout(120_000)
  const h = await csrf(admin)
  if (userId) expect((await api(admin).delete(`/api/v1/admin/users/${userId}`, { headers: h })).status()).toBe(204)
  if (key) {
    await api(admin).post(`/api/v1/projects/${key}/archive`, { headers: h })
    expect((await api(admin).delete(`/api/v1/projects/${key}`, { headers: h, data: { confirm_key: key } })).status()).toBe(204)
    expect((await api(admin).get(`/api/v1/projects/${key}`)).status()).toBe(404)
  }
  const left = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}`)).json()) as { items: unknown[] }
  expect(left.items).toHaveLength(0)
  await page?.context().close()
  await admin.context().close()
})

for (const width of [1440, 390]) {
  test(`トークン名：特殊文字の名前で発行し、読み直しても一覧と失効の確認に文字のまま出る ${width}`, async ({}, info) => {
    await page.setViewportSize({ width, height: 900 })
    const name = `${width} ${tricky(60)}`
    await page.goto('/me/tokens')
    await page.getByRole('button', { name: /発行/ }).first().click()
    const dialog = page.getByRole('dialog', { name: 'アクセストークンを発行' })
    await dialog.locator('input[name="name"]').fill(name)
    await expect(dialog.locator('input[name="name"]')).toHaveValue(name)
    const issued = page.waitForResponse((r) => r.url().endsWith('/api/v1/me/tokens') && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: '発行', exact: true }).click()
    expect((await issued).status()).toBe(201)
    await page.getByRole('dialog', { name: 'アクセストークンを発行しました' }).locator('button', { hasText: '閉じる' }).last().click()

    await page.reload()
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
    await noBold(page)
    await noOverflow(page)
    await page.screenshot({ path: info.outputPath(`tokens-${width}.png`), fullPage: true })
    // 保存された値も同じ（往復で変わらない）
    const items = ((await (await api(page).get('/api/v1/me/tokens')).json()) as { items: { name: string }[] }).items
    expect(items.map((t) => t.name)).toContain(name)

    // 失効の確認にも文字のまま
    await page.getByRole('button', { name: '失効' }).first().click()
    const confirm = page.getByRole('dialog')
    await expect(confirm).toContainText(name)
    await noBold(page)
    await confirm.getByRole('button', { name: '失効させる' }).click()
    await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  })

  test(`エージェント名：特殊文字の名前で登録し、読み直しても一覧と削除の確認に文字のまま出る ${width}`, async ({}, info) => {
    await page.setViewportSize({ width, height: 900 })
    const name = `${width} ${tricky(20)}`
    await page.goto('/me/agents')
    await page.getByRole('button', { name: /登録/ }).first().click()
    const form = page.getByRole('dialog', { name: 'エージェントを登録' })
    await form.locator('input[name="display_name"]').fill(name)
    await expect(form.locator('input[name="display_name"]')).toHaveValue(name)
    await form.locator('select[name="project_key"]').selectOption(key)
    const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/me/agents') && r.request().method() === 'POST')
    await form.getByRole('button', { name: '登録', exact: true }).click()
    expect((await made).status()).toBe(201)

    await page.reload()
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
    await noBold(page)
    await noOverflow(page)
    await page.screenshot({ path: info.outputPath(`agents-${width}.png`), fullPage: true })
    const items = ((await (await api(page).get('/api/v1/me/agents')).json()) as { items: { display_name: string }[] }).items
    expect(items.map((a) => a.display_name)).toContain(name)

    // 操作メニューの名前（aria-label）にも文字のまま入る
    await page.getByRole('button', { name: `${name} の操作メニュー` }).click()
    await page.getByRole('menuitem', { name: '削除' }).click()
    const confirm = page.getByRole('dialog')
    await expect(confirm).toContainText(name)
    await noBold(page)
    await confirm.getByRole('button', { name: '削除する' }).click()
    await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  })
}
