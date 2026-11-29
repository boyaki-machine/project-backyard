import { expect, test, type Page, type Route } from '@playwright/test'

import { mockSession, shot } from './fixtures'

/**
 * 管理画面（アカウント / 権限・ユーザー詳細・監査ログ・アプリケーション設定）のモバイル表示
 * （GuiDesign.md 2.7.5）。6端末に流す。
 *
 * **入口は「その他」の「管理」**で、権限で出し分けたリストから各画面へ進む。中身は PC の部品で、
 * ユーザー一覧と監査ログだけを表からカードの行にする。ここでは「開ける・主な設定を変えられる・
 * 権限が無ければ入口に出ない・頁が横に溢れない」を確かめる。中身の規則は PC の spec が持つ。
 */

const ADMIN = ['user.manage', 'user.role.assign', 'auditlog.view', 'system.settings']

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const USERS = [
  { id: '01K0000000000000000000000A', kind: 'user', display_name: '山田 太郎', email: 'yamada@example.com', system_role: null, agent: null, is_active: true, last_login_at: null, project_count: 1, created_at: 1788080592000 },
  { id: '01K0000000000000000000000B', kind: 'user', display_name: '佐藤 花子', email: 'sato@example.com', system_role: 'pb_operator', agent: null, is_active: false, last_login_at: null, project_count: 0, created_at: 1788080592000 },
]

const AUDIT = [
  { id: '01K00000000000000000000001', occurred_at: Date.UTC(2026, 8, 30, 3), category: 'security', actor_id: null, actor_kind: 'user', actor_name: '監査担当', token_id: null, ip: '127.0.0.1', user_agent: 'Test Browser', action: 'login.success', target_type: null, target_id: null, target_label: null, result: 'success', detail: { method: 'password' }, request_id: null },
  { id: '01K00000000000000000000002', occurred_at: Date.UTC(2026, 8, 29, 3), category: 'ticket', actor_id: null, actor_kind: 'agent', actor_name: 'Codex', token_id: null, ip: null, user_agent: null, action: 'ticket.update', target_type: 'ticket', target_id: '01K00000000000000000000006', target_label: 'demo-31', result: 'failure', detail: { field: 'title' }, request_id: null },
]

function setting(key: string, name: string, extra: Record<string, unknown>) {
  return {
    key, display_name: name, description: `${name}の説明`, layer: 2, value: 'info', value_type: 'string', allowed: null,
    default_value: null, source: 'default', editable: true, restart_required: false, secret: false,
    env_key: `PB_${key.toUpperCase()}`, config_file_key: key, updated_at: null, updated_by: null, ...extra,
  }
}

interface Sent {
  userPatches: Record<string, unknown>[]
  auditQueries: URLSearchParams[]
  settingPuts: Record<string, unknown>[]
}

async function setup(page: Page, adminPermissions = ADMIN): Promise<Sent> {
  await mockSession(page, { admin: true, adminPermissions })
  const sent: Sent = { userPatches: [], auditQueries: [], settingPuts: [] }
  const settings = [
    setting('log_level', 'ログレベル', { value_type: 'enum', allowed: ['debug', 'info', 'warn'] }),
    setting('bind', '待ち受けアドレス', { layer: 1, value: ':8080', editable: false, restart_required: true, source: 'env' }),
  ]
  const detail = {
    ...USERS[0], email: USERS[0].email, version: 1, identities: [], project_memberships: [], sessions: [],
    mfa_credential_count: 0, passkey_count: 0,
  }
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (path === '/api/v1/admin/users') {
      const q = url.searchParams.get('q') ?? ''
      const items = USERS.filter((u) => u.display_name.includes(q) || (u.email ?? '').includes(q))
      return reply(route, { items, page: 1, per_page: 50, total: items.length, total_pages: 1 })
    }
    if (path === `/api/v1/admin/users/${USERS[0].id}`) {
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON()
        sent.userPatches.push(body)
        Object.assign(detail, body, { version: detail.version + 1 })
      }
      return reply(route, detail)
    }
    if (path === `/api/v1/admin/users/${USERS[0].id}/system-role` && req.method() === 'PUT') {
      const body = req.postDataJSON()
      sent.userPatches.push(body)
      Object.assign(detail, body, { version: detail.version + 1 })
      return reply(route, detail)
    }
    if (path === '/api/v1/roles') {
      return reply(route, {
        items: [
          { key: 'pb_operator', scope: 'system', display_name: 'オペレータ', description: '運用を担う', is_builtin: true, sort_order: 0, permissions: [] },
          { key: 'pb_administrator', scope: 'system', display_name: 'アドミニストレータ', description: 'すべてを管理する', is_builtin: true, sort_order: 1, permissions: [] },
        ],
      })
    }
    if (path === '/api/v1/admin/audit') {
      sent.auditQueries.push(url.searchParams)
      const category = url.searchParams.get('category')
      const items = AUDIT.filter((r) => !category || r.category === category)
      return reply(route, { items, page: 1, per_page: 50, total: items.length, total_pages: items.length ? 1 : 0 })
    }
    if (path === '/api/v1/admin/settings/pending') return reply(route, { pending_confirmation: null })
    if (path === '/api/v1/admin/settings') {
      if (req.method() === 'PUT') {
        const body = req.postDataJSON()
        sent.settingPuts.push(body)
        for (const it of body.items as { key: string; value: string }[]) {
          const s = settings.find((x) => x.key === it.key)
          if (s) Object.assign(s, { value: it.value, source: 'database' })
        }
      }
      return reply(route, { items: settings, config_file_path: null })
    }
    return route.fallback()
  })
  return sent
}

/** 頁の横に溢れが無いか（2.7.4。表は表の中だけで横に送る） */
async function noPageOverflow(page: Page) {
  const { doc, vw } = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }))
  expect(doc).toBeLessThanOrEqual(vw + 1)
}

async function fontAndHeight(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((e) => ({ h: e.getBoundingClientRect().height, f: getComputedStyle(e).fontSize }))
}

test('入口は「その他」の「管理」。権限のある画面だけが並ぶ', async ({ page }) => {
  await setup(page)
  await page.goto('/more')
  for (const item of ['accounts', 'audit', 'app-settings']) {
    await expect(page.getByTestId('mobile-more').locator(`[data-item="${item}"]`)).toBeVisible()
  }
})

test('監査ログの権限だけなら、管理には監査ログだけが出る', async ({ page }) => {
  await setup(page, ['auditlog.view'])
  await page.goto('/more')
  const more = page.getByTestId('mobile-more')
  await expect(more.locator('[data-item="audit"]')).toBeVisible()
  await expect(more.locator('[data-item="accounts"]')).toHaveCount(0)
  await expect(more.locator('[data-item="app-settings"]')).toHaveCount(0)
})

test('管理の権限が無ければ、入口に管理が出ない', async ({ page }) => {
  await mockSession(page)
  await page.goto('/more')
  await expect(page.getByTestId('mobile-more')).toBeVisible()
  await expect(page.getByTestId('mobile-more').locator('[data-item="accounts"], [data-item="audit"], [data-item="app-settings"]')).toHaveCount(0)
})

test('アカウント：カードの行で探し、押すと詳細へ進み、システムロールをピッカーで変えられる', async ({ page }, testInfo) => {
  const sent = await setup(page)
  await page.goto('/admin/users')

  const list = page.getByTestId('m-users')
  await expect(list.locator('[data-user]')).toHaveCount(2)
  await expect(page.locator('table')).toHaveCount(0)
  await expect(page.locator('.page-header')).toHaveCount(0)
  // 追加は上部バーの右（2.7.3）
  await expect(page.locator('#pb-mobile-actions').getByTestId('m-add-user')).toBeVisible()
  // タブは折り返さず横に送る
  const tabs = await page.getByRole('tablist').evaluate((e) => getComputedStyle(e).overflowX)
  expect(tabs).toBe('auto')
  const search = await fontAndHeight(page, 'input[name="q"]')
  expect(search.f).toBe('16px')
  expect(search.h).toBeGreaterThanOrEqual(44)
  await noPageOverflow(page)
  await shot(page, testInfo, 'admin-users')

  await page.locator('input[name="q"]').fill('山田')
  await expect(list.locator('[data-user]')).toHaveCount(1)

  await list.locator(`[data-user="${USERS[0].id}"] a`).click()
  await expect(page).toHaveURL(new RegExp(`/admin/users/${USERS[0].id}$`))
  await expect(page.getByTestId('mobile-back')).toBeVisible()
  const role = page.getByTestId('m-system-role')
  await expect(role).toHaveCSS('font-size', '16px')
  await role.selectOption('pb_operator')
  await expect(page.getByText('運用を担う')).toBeVisible()
  await page.locator('section', { has: role }).getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => sent.userPatches.map((p) => p.system_role)).toEqual(['pb_operator'])
  await noPageOverflow(page)
  await shot(page, testInfo, 'admin-user-detail')
})

test('監査ログ：カードの行、種別はチップで切り替え、絞り込みは畳んである', async ({ page }, testInfo) => {
  const sent = await setup(page)
  await page.goto('/admin/audit')

  const records = page.getByTestId('m-audit')
  await expect(records.locator('.m-record')).toHaveCount(2)
  await expect(page.locator('table')).toHaveCount(0)
  await expect(page.locator('form.filters')).toBeHidden()
  await expect(records).toContainText('失敗')
  await noPageOverflow(page)
  await shot(page, testInfo, 'admin-audit')

  // 押すと詳細を開く
  await records.locator('.m-record-head').first().click()
  await expect(records.locator('.details').first()).toContainText('127.0.0.1')

  // 種別のチップ
  await page.locator('.categories').getByRole('button', { name: 'チケット', exact: true }).click()
  await expect(records.locator('.m-record')).toHaveCount(1)
  expect(sent.auditQueries.at(-1)?.get('category')).toBe('ticket')

  // 絞り込みを開いて結果で絞る。入力欄は 16px・44px
  await page.getByTestId('m-audit-filters').click()
  await expect(page.locator('form.filters')).toBeVisible()
  const sel = await fontAndHeight(page, 'form.filters select')
  expect(sel.f).toBe('16px')
  expect(sel.h).toBeGreaterThanOrEqual(44)
  await page.locator('form.filters select').selectOption('failure')
  await page.getByRole('button', { name: '絞り込む', exact: true }).click()
  await expect.poll(() => sent.auditQueries.at(-1)?.get('result')).toBe('failure')
  await noPageOverflow(page)
  await shot(page, testInfo, 'admin-audit-filters')
})

test('アプリケーション設定：タブは横に送り、再起動が要る設定にはその場に案内を出し、値を保存できる', async ({ page }, testInfo) => {
  const sent = await setup(page)
  await page.goto('/admin/settings')

  await expect(page.locator('.page-header')).toHaveCount(0)
  const tabs = await page.getByRole('tablist').evaluate((e) => getComputedStyle(e).overflowX)
  expect(tabs).toBe('auto')
  // 起動時の設定（restart_required）の行にだけ案内が出る
  const notes = page.getByTestId('restart-note')
  await expect(notes).toHaveCount(1)
  await expect(notes).toContainText('再起動すると反映されます')
  await expect(page.locator('.row', { hasText: 'PB_BIND' }).getByTestId('restart-note')).toBeVisible()

  const sel = await fontAndHeight(page, '.row select')
  expect(sel.f).toBe('16px')
  expect(sel.h).toBeGreaterThanOrEqual(44)
  await page.locator('.row', { hasText: 'ログレベル' }).locator('select').selectOption('debug')
  await page.getByRole('button', { name: '変更を保存', exact: true }).click()
  await expect.poll(() => sent.settingPuts.length).toBe(1)
  expect(sent.settingPuts[0].items).toEqual([{ key: 'log_level', value: 'debug' }])
  await noPageOverflow(page)
  await shot(page, testInfo, 'admin-settings')
})
