import { expect, test, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * エージェント（`/me/agents`・`/p/:key/settings/agents`、`GuiDesign.md` 5.8.2・5.11、`ApiDesign.md` 4.5。実サーバ）。
 *
 * 登録 → トークンを発行 → そのトークンで届くのは登録したプロジェクトだけ → 削除するとトークンも 401。
 * **エージェントのプロジェクトは登録時に固定で、後から外す口は無い**（AgentFormModal「あとで変更できません」）ので、
 * 「参加と外し」は登録と削除で見る。権限の出し分けは、メンバー（agent.setup なし）でプロジェクトのエージェント設定を開いて見る。
 *
 * 使い捨てのユーザとプロジェクトを作り、最後に消す。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-agents-'
const PASSWORD = 'agents-password-1'
let admin: Page
let page: Page
let userId = ''
let key = ''

async function csrf(p: Page) {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await login(admin)
  const h = await csrf(admin)
  const email = `${PREFIX}${Date.now()}@example.com`
  const u = await api(admin).post('/api/v1/admin/users', { headers: h, data: { display_name: `${PREFIX}本人`, email, password_mode: 'manual', password: PASSWORD, must_change_password: false } })
  expect(u.status(), await u.text()).toBe(201)
  userId = ((await u.json()) as { id: string }).id
  key = `agt${Date.now().toString(36)}${test.info().workerIndex}`
  expect((await api(admin).post('/api/v1/projects', { headers: h, data: { key, name: 'エージェントの実サーバ', workflow_template: 'simple' } })).status()).toBe(201)
  const m = await api(admin).put(`/api/v1/projects/${key}/members/${userId}`, { headers: h, data: { roles: ['project_member'] } })
  expect(m.ok(), await m.text()).toBe(true)

  page = await (await browser.newContext()).newPage()
  await page.setViewportSize({ width: 1440, height: 900 })
  expect((await api(page).post('/api/v1/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(200)
})

test.afterAll(async () => {
  if (!admin) return
  test.setTimeout(120_000)
  const h = await csrf(admin)
  // ユーザを消すと、所有するエージェントも一緒に始末される（ApiDesign.md 6.5）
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

test('登録 → トークンを発行 → 登録したプロジェクトにだけ届く → 削除するとトークンも 401', async ({ playwright, baseURL }) => {
  await page.goto('/me/agents')
  await expect(page.getByText('エージェントはまだ登録されていません')).toBeVisible()
  await page.getByRole('button', { name: /登録/ }).first().click()
  const form = page.getByRole('dialog', { name: 'エージェントを登録' })
  await form.locator('input[name="display_name"]').fill('検証の Claude Code')
  await form.locator('select[name="project_key"]').selectOption(key)
  const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/me/agents') && r.request().method() === 'POST')
  await form.getByRole('button', { name: '登録', exact: true }).click()
  expect((await made).status()).toBe(201)
  await expect(page.getByText('検証の Claude Code').first()).toBeVisible()

  // トークンを発行（API で。発行ダイアログの1回表示は me-tokens と同じ作り）
  const agents = (await (await api(page).get('/api/v1/me/agents')).json()) as { items: { id: string; display_name: string }[] }
  const agent = agents.items.find((a) => a.display_name === '検証の Claude Code')!
  const t = await api(page).post(`/api/v1/me/agents/${agent.id}/tokens`, { headers: await csrf(page), data: { expires_in_days: 7 } })
  expect(t.status(), await t.text()).toBe(201)
  const token = ((await t.json()) as { token: string }).token
  const bearer = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
  expect((await bearer.get(`/api/v1/projects/${key}/tickets`)).status()).toBe(200)
  // 他のプロジェクト（demo）には届かない。存在を漏らさないので 404
  expect([403, 404]).toContain((await bearer.get('/api/v1/projects/demo/tickets')).status())

  // 削除は確認を挟む
  await page.reload()
  await page.getByRole('button', { name: '検証の Claude Code の操作メニュー' }).click()
  await page.getByRole('menuitem', { name: '削除' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '削除する' }).click()
  await expect(page.getByText('エージェントはまだ登録されていません')).toBeVisible()
  expect((await bearer.get(`/api/v1/projects/${key}/tickets`)).status()).toBe(401)
  await bearer.dispose()
})

test('名前が空では登録できない。61字目は打てず、API は 61字を 422', async () => {
  await page.goto('/me/agents')
  await page.getByRole('button', { name: /登録/ }).first().click()
  const form = page.getByRole('dialog', { name: 'エージェントを登録' })
  const name = form.locator('input[name="display_name"]')
  await name.fill('   ')
  await expect(form.getByRole('button', { name: '登録', exact: true })).toBeDisabled()
  await name.fill('あ'.repeat(61))
  expect([...(await name.inputValue())].length).toBeLessThanOrEqual(60)
  await form.getByRole('button', { name: 'キャンセル' }).click()
  const r = await api(page).post('/api/v1/me/agents', { headers: await csrf(page), data: { display_name: 'あ'.repeat(61), project_key: key, client_kind: 'claude_code' } })
  expect(r.status()).toBe(422)
})

test('agent.setup を持たないメンバーには、プロジェクトのエージェント設定が 403 で、メニューにも出ない', async () => {
  await page.goto(`/p/${key}/settings/agents`)
  await expect(page).toHaveURL(/\/403$/)
  await page.goto(`/p/${key}`)
  await expect(page.getByRole('link', { name: /エージェント設定/ })).toHaveCount(0)
  // オーナー（admin）は開ける
  await admin.setViewportSize({ width: 1440, height: 900 })
  await admin.goto(`/p/${key}/settings/agents`)
  await expect(admin).toHaveURL(new RegExp(`/p/${key}/settings/agents$`))
})
