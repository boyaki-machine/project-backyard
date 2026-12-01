import { expect, test, type Browser, type Page } from '@playwright/test'
import { accountEmail, hasPassword, login, submitLogin } from './fixtures/session'
import { api } from './fixtures/api'

/**
 * 未ログインで深いリンクを開く → ログイン → **元の URL とクエリのまま**戻る（`GuiDesign.md` 5.1・7.2、実サーバ）。
 *
 * ログインを挟むので実サーバに向ける（`Testing.md` 6.3）。ガードの他の分岐はモックの `route-guards.spec.ts`。
 * **プロジェクト・チケット・文書はこの spec で作って最後に消す**（`Development.md` 8.8：既存のデータを借りない）。
 * ログインは `submitLogin`（429 を待って押し直す）を通す。**共有の admin でログアウトはしない。**
 */

test.describe.configure({ mode: 'serial' })

let admin: Page
let key = ''
let seq = 0
let headers: Record<string, string> = {}

async function anonymous(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage()
}

test.beforeAll(async ({ browser }) => {
  test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
  admin = await anonymous(browser)
  await login(admin, 'admin')
  headers = { 'X-PB-CSRF': (await admin.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
  key = `deep${Date.now().toString(36)}${test.info().workerIndex}`
  const made = await api(admin).post('/api/v1/projects', { headers, data: { key, name: '深いリンクの実サーバ', workflow_template: 'simple' } })
  expect(made.status(), await made.text()).toBe(201)
  const t = await api(admin).post(`/api/v1/projects/${key}/tickets`, { headers, data: { type: 'task', title: '深いリンクの行' } })
  expect(t.status(), await t.text()).toBe(201)
  seq = ((await t.json()) as { seq: number }).seq
  const d = await api(admin).post(`/api/v1/projects/${key}/docs`, { headers, data: { slug: 'deep', title: '深いリンクの文書', body_md: '# 本文\n\n深いリンクの文書の本文' } })
  expect(d.status(), await d.text()).toBe(201)
})

test.afterAll(async () => {
  if (!admin || key === '') return
  await api(admin).post(`/api/v1/projects/${key}/archive`, { headers })
  const removed = await api(admin).delete(`/api/v1/projects/${key}`, { headers, data: { confirm_key: key } })
  expect(removed.status(), await removed.text()).toBe(204)
  // **消えたことを数える**
  expect((await api(admin).get(`/api/v1/projects/${key}`)).status()).toBe(404)
  await admin.context().close()
})

/** 未ログインで `path` を開き、ログイン画面へ送られることを見てからログインする */
async function openThenLogin(page: Page, path: string, account: 'admin' | 'pm' = 'admin'): Promise<void> {
  await page.goto(path)
  await expect(page).toHaveURL(/\/login\?redirect=/)
  const redirect = new URL(page.url()).searchParams.get('redirect')
  expect(redirect).toBe(path)
  expect(await submitLogin(page, accountEmail(account), process.env.PB_E2E_PASSWORD!)).toBe(200)
}

const pathOf = (page: Page) => {
  const u = new URL(page.url())
  return u.pathname + u.search
}

for (const c of [
  { name: 'チケット詳細（クエリつき）', path: () => `/p/${key}/tickets/${seq}?from=backlog&q=%E6%B7%B1%E3%81%84`, shows: (p: Page) => p.locator('.title-view'), text: '深いリンクの行' },
  { name: '文書', path: () => `/p/${key}/docs/deep`, shows: (p: Page) => p.getByText('深いリンクの文書の本文'), text: null },
  { name: 'プロジェクト設定', path: () => `/p/${key}/settings`, shows: (p: Page) => p.getByRole('tab').first(), text: null },
]) {
  test(`未ログインで${c.name}を開くと、ログインの後に同じ URL とクエリへ戻る`, async ({ browser }) => {
    test.slow()
    const page = await anonymous(browser)
    const path = c.path()
    await openThenLogin(page, path)
    await expect.poll(() => pathOf(page)).toBe(path)
    if (c.text !== null) await expect(c.shows(page)).toHaveText(c.text)
    else await expect(c.shows(page)).toBeVisible()
    await page.context().close()
  })
}

test('未ログインで到達できないプロジェクトを開くと、ログインの後に 404 を出す', async ({ browser }) => {
  test.slow()
  const page = await anonymous(browser)
  // **システム全体の project.view を持たない人で見る。** admin は全プロジェクトに到達できる扱いで、
  // ガードを通って画面が API の 404 を受ける（その経路は backlog-query-navigation がモックで見る）
  await openThenLogin(page, `/p/${key}zz/backlog`, 'pm')
  await expect(page).toHaveURL(/\/404$/)
  await page.context().close()
})

test('redirect に外部の URL を渡しても、ログインの後はプロジェクト一覧へ送る', async ({ browser }) => {
  test.slow()
  const page = await anonymous(browser)
  await page.goto('/login?redirect=https%3A%2F%2Fevil.example%2Fphish')
  expect(await submitLogin(page, accountEmail('admin'), process.env.PB_E2E_PASSWORD!)).toBe(200)
  await expect(page).toHaveURL(/127\.0\.0\.1|localhost/)
  await expect(page).toHaveURL(/\/projects$/)
  await page.context().close()
})
