import { expect, test, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * 監査ログの絞り込みの結果と、利用者の入力が行に出たとき（`/admin/audit`、`GuiDesign.md` 5.6.4、`ApiDesign.md` 6.11。実サーバ）。
 *
 * - 準正常：絞り込みで0件になると「該当する監査ログはありません」を出し、行もページ送りも出さない
 *   （全体が0件の表示は実サーバで作れないので `audit-page` がモックで見る）
 * - 文字：特殊文字を含む表示名（実行者）とプロジェクト名（detail）が、行と詳細に文字のまま出て要素にならない。
 *   検索語の `%` `_` は LIKE の記号ではなく文字として扱われる
 *
 * 使い捨てのユーザとプロジェクトを作り、最後に消して数える。監査の行は消えない（追記のみ）。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-audit-'
const PASSWORD = 'audit-password-1'
let admin: Page
let stamp = ''
let userId = ''

async function csrf(p: Page) {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

async function total(query: string): Promise<number> {
  const r = await api(admin).get(`/api/v1/admin/audit?per_page=1&${query}`)
  expect(r.status(), query).toBe(200)
  return ((await r.json()) as { total: number }).total
}

/** 頁に `<b>太字</b>` が要素として描かれていない */
async function noBold(text: string): Promise<void> {
  expect(await admin.evaluate((t) => [...document.querySelectorAll('b')].filter((b) => b.textContent === t).length, text)).toBe(0)
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
  stamp = Date.now().toString(36)
})

test.afterAll(async () => {
  if (!admin) return
  const h = await csrf(admin)
  if (userId) expect((await api(admin).delete(`/api/v1/admin/users/${userId}`, { headers: h })).status()).toBe(204)
  const left = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}`)).json()) as { items: unknown[] }
  expect(left.items).toHaveLength(0)
  await admin.context().close()
})

test('準正常：絞り込みで0件になると「該当する監査ログはありません」を出し、行もページ送りも出さない', async () => {
  await admin.goto('/admin/audit')
  await expect(admin.locator('tbody tr.record').first()).toBeVisible()
  await admin.getByPlaceholder('実行者・操作・対象を検索').fill(`${PREFIX}${stamp}-該当なし`)
  const res = admin.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/audit')
  await admin.getByRole('button', { name: '絞り込む' }).click()
  expect(((await (await res).json()) as { total: number }).total).toBe(0)
  await expect(admin.getByText('該当する監査ログはありません')).toBeVisible()
  await expect(admin.locator('tbody tr.record')).toHaveCount(0)
  await expect(admin.locator('.pager')).toHaveCount(0)
  // 絞り込みを外すと戻る
  await admin.getByPlaceholder('実行者・操作・対象を検索').fill('')
  await admin.getByRole('button', { name: '絞り込む' }).click()
  await expect(admin.locator('tbody tr.record').first()).toBeVisible()
  await expect(admin.getByText('該当する監査ログはありません')).toHaveCount(0)
})

test('文字：特殊文字を含む表示名が実行者の欄とリンクに文字のまま出て、要素にならない', async ({ browser }) => {
  // その人として API でログインする。全件の実行ではログインの枠（IP あたり 10回/分）を待つことがある
  test.setTimeout(120_000)
  const display = `${PREFIX}${stamp}<b>太字</b>&"' 👨‍👩‍👧‍👦　全角`
  const email = `${PREFIX}${stamp}@example.com`
  const r = await api(admin).post('/api/v1/admin/users', { headers: await csrf(admin), data: { display_name: display, email, password_mode: 'manual', password: PASSWORD, must_change_password: false } })
  expect(r.status(), await r.text()).toBe(201)
  userId = ((await r.json()) as { id: string }).id
  // その人として1回ログインすると、実行者がその表示名の行（login.success）が残る
  const other = await (await browser.newContext()).newPage()
  expect((await api(other).post('/api/v1/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(200)
  await other.context().close()

  await admin.goto('/admin/audit')
  await admin.getByPlaceholder('名前で検索').fill(`${PREFIX}${stamp}`)
  await admin.getByRole('button', { name: '絞り込む' }).click()
  const row = admin.locator('tbody tr.record').filter({ hasText: 'login.success' })
  await expect(row).toHaveCount(1)
  await expect(row.getByRole('link', { name: display })).toHaveText(display)
  await expect(row.getByRole('link', { name: display })).toHaveAttribute('href', `/admin/users/${userId}`)
  await noBold('太字')
  // 頁が横に溢れない（列は固定幅で省略する）
  expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('文字：特殊文字を含むプロジェクト名が、削除の行の詳細に文字のまま出る', async () => {
  const h = await csrf(admin)
  const key = `aud${stamp}${test.info().workerIndex}`
  const name = `${PREFIX}<b>太字</b>&"' 👨‍👩‍👧‍👦 ${'長'.repeat(50)}`
  expect((await api(admin).post('/api/v1/projects', { headers: h, data: { key, name, workflow_template: 'simple' } })).status()).toBe(201)
  await api(admin).post(`/api/v1/projects/${key}/archive`, { headers: h })
  expect((await api(admin).delete(`/api/v1/projects/${key}`, { headers: h, data: { confirm_key: key } })).status()).toBe(204)

  await admin.goto('/admin/audit')
  await admin.getByPlaceholder('例: login').fill('project.delete')
  await admin.getByPlaceholder('実行者・操作・対象を検索').fill(key)
  await admin.getByRole('button', { name: '絞り込む' }).click()
  const row = admin.locator('tbody tr.record')
  await expect(row).toHaveCount(1)
  await row.click()
  const pre = admin.locator('.detail-row pre')
  // detail は JSON をそのまま整形して出す。名前は JSON の文字列としてエスケープされた形で入る
  await expect(pre).toContainText(JSON.stringify(name).slice(1, -1))
  await noBold('太字')
  expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('文字：検索語の % と _ は文字として扱われ、全件には当たらない', async () => {
  const all = await total('')
  expect(all).toBeGreaterThan(0)
  for (const q of ['%', '_', '%%', '\\']) {
    const n = await total(`q=${encodeURIComponent(q)}`)
    expect(n, q).toBeLessThan(all)
  }
  // 画面から送っても同じ（送った語がそのまま q に乗る）
  await admin.goto('/admin/audit')
  await admin.getByPlaceholder('実行者・操作・対象を検索').fill('%')
  const res = admin.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/audit' && new URL(r.url()).searchParams.get('q') === '%')
  await admin.getByRole('button', { name: '絞り込む' }).click()
  // 他の spec が % を含む名前を残しうるので 0 とは決めず、全件より少ないことを見る
  expect(((await (await res).json()) as { total: number }).total).toBeLessThan(all)
})
