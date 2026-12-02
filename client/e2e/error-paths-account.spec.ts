import { expect, test, type Page, type Route } from '@playwright/test'

import { FAULTS, faults, messageFor, SERVER_ERROR, type Faults } from './fixtures/faults'
import { mockSession } from './mobile/fixtures'

/**
 * 異常系（`Testing.md` 6.3）：プロジェクト一覧・通知・管理・自分の設定・ログインの画面が、
 * **読み込みと保存の失敗**（500・HTML のエラー頁・通信断）と**遅い応答**をどう受けるか。API はモックする。
 *
 * 確かめること：文言が出る／再試行できる／入力が失われない（または楽観的に変えた値が戻る）／
 * 遅い間に二度押しても要求は1件（**送った数で数える**）／遅い読み込みの途中で別の頁へ移っても、前の頁の失敗が出ない。
 */

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const T0 = 1788080592000
const USER_ID = '01K0000000000000000000000A'

const PROJECTS = [
  { id: '01K000000000000000000000P1', key: 'demo', name: 'デモの計画', description: null, status: 'active', ticket_count: 4, closed_count: 1, progress: 0.25, my_roles: ['project_owner'], updated_at: T0, created_at: T0 },
]

const USERS = [
  { id: USER_ID, kind: 'user', display_name: '山田 太郎', email: 'yamada@example.com', system_role: null, agent: null, is_active: true, last_login_at: null, project_count: 1, created_at: T0 },
]

function setting(key: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    key, display_name: name, description: `${name}の説明`, layer: 2, value: 'info', value_type: 'enum', allowed: ['debug', 'info', 'warn'],
    default_value: null, source: 'default', editable: true, restart_required: false, secret: false,
    env_key: `PB_${key.toUpperCase()}`, config_file_key: key, updated_at: null, updated_by: null, ...extra,
  }
}

const AUDIT = [
  { id: '01K00000000000000000000001', occurred_at: T0, category: 'security', actor_id: null, actor_kind: 'user', actor_name: '監査担当', token_id: null, ip: '127.0.0.1', user_agent: 'Test Browser', action: 'login.success', target_type: null, target_id: null, target_label: null, result: 'success', detail: {}, request_id: null },
]

const NOTIFICATIONS = [
  { id: 'n1', kind: 'test.confirm', title: '計画の変更を承認してください', body: '', link: '/projects', link_label: 'demo-52 受付',
    project: { key: 'demo', name: 'デモの計画' }, source: { id: null, name: 'PB' }, created_at: T0, read_at: null },
]

const TOKENS = [
  { id: 'tk1', name: 'CLI (MacBook)', token_prefix: 'pb_api_O', scopes: [], issued_at: T0, last_used_at: null, expires_at: null, status: 'active' },
]

const AGENTS = [
  { id: 'a1', display_name: 'Claude Code 4', client_kind: 'claude_code', model_name: 'claude', model_version: null, project: { key: 'demo', name: 'デモの計画' },
    token_env_suffix: null, token_env_name: 'PB_TOKEN', trust_level: 1, capabilities: [], is_active: true, created_at: T0,
    token: { id: 't1', token_prefix: 'pb_a1', issued_at: T0, last_used_at: null, expires_at: null, status: 'active' } },
]

/** 管理者で、この spec の画面がすべて開けるモック。`faults` を被せて返す */
async function world(page: Page): Promise<Faults> {
  await mockSession(page, { admin: true, adminPermissions: ['user.manage', 'user.role.assign', 'auditlog.view', 'system.settings', 'project.create'] })
  const userDetail = { ...USERS[0], version: 1, identities: [], project_memberships: [], sessions: [], mfa_credential_count: 0, passkey_count: 0 }
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    if (path === '/api/v1/projects' && method === 'GET') return reply(route, { items: PROJECTS, page: 1, per_page: 25, total: PROJECTS.length, total_pages: 1 })
    if (path === '/api/v1/me/notifications' && method === 'GET') return reply(route, { items: NOTIFICATIONS, page: 1, per_page: 50, total: 1, total_pages: 1 })
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: 0 })
    if (path === '/api/v1/admin/users') return reply(route, { items: USERS, page: 1, per_page: 50, total: USERS.length, total_pages: 1 })
    if (path === `/api/v1/admin/users/${USER_ID}`) return reply(route, userDetail)
    if (path === '/api/v1/roles') return reply(route, { items: [] })
    if (path === '/api/v1/admin/settings/pending') return reply(route, { pending_confirmation: null })
    if (path === '/api/v1/admin/settings') return reply(route, { items: [setting('log_level', 'ログレベル')], config_file_path: null })
    if (path === '/api/v1/admin/audit') return reply(route, { items: AUDIT, page: 1, per_page: 50, total: 1, total_pages: 1 })
    if (path === '/api/v1/me/mfa') return reply(route, { totp: [{ id: 'm1', name: '手元の認証アプリ', created_at: T0, last_used_at: null }], recovery_codes: { remaining: 8, generated_at: T0 } })
    if (path === '/api/v1/me/passkeys') return reply(route, { items: [] })
    if (path === '/api/v1/me/tokens') return reply(route, { items: TOKENS })
    if (path === '/api/v1/me/agents') return reply(route, { items: AGENTS })
    if (path === '/api/v1/agent-client-kinds') return reply(route, { items: [{ key: 'claude_code', display_name: 'Claude Code', sort_order: 0 }] })
    return route.fallback()
  })
  return faults(page)
}

// ── 読み込み ───────────────────────────────────────────────────

interface ReadCase {
  name: string
  url: string
  /** 失敗させる取得 */
  get: RegExp
  /** 取れたときに見える文字 */
  loaded: string
  /** 再試行の口を持つか。持たない画面は不具合として起票し、`test.fail` で残す */
  retry: boolean
  /** 失敗している間に出てはならない空状態の文言と、別の領域が正しく出すぶんの件数（`GuiDesign.md` 6.2） */
  empty?: { text: string; others: number }
}

const READS: ReadCase[] = [
  { name: 'プロジェクト一覧', url: '/projects', get: /^\/api\/v1\/projects\?/, loaded: 'デモの計画', retry: true },
  { name: '通知', url: '/notifications', get: /^\/api\/v1\/me\/notifications\?/, loaded: '計画の変更を承認してください', retry: true },
  { name: 'アカウント一覧', url: '/admin/users', get: /^\/api\/v1\/admin\/users\?/, loaded: '山田 太郎', retry: true },
  { name: 'ユーザー詳細', url: `/admin/users/${USER_ID}`, get: new RegExp(`^/api/v1/admin/users/${USER_ID}$`), loaded: 'yamada@example.com', retry: true },
  { name: 'アプリケーション設定', url: '/admin/settings', get: /^\/api\/v1\/admin\/settings$/, loaded: 'ログレベル', retry: true },
  { name: '監査ログ', url: '/admin/audit', get: /^\/api\/v1\/admin\/audit\?/, loaded: 'login.success', retry: true },
  { name: '自分の設定（第2要素）', url: '/me', get: /^\/api\/v1\/me\/mfa$/, loaded: '手元の認証アプリ', retry: true, empty: { text: '登録されていません。', others: 1 } },
  { name: 'アクセストークン', url: '/me/tokens', get: /^\/api\/v1\/me\/tokens$/, loaded: 'CLI (MacBook)', retry: true },
  { name: '自分のエージェント', url: '/me/agents', get: /^\/api\/v1\/me\/agents$/, loaded: 'Claude Code 4', retry: true },
]

for (const c of READS) {
  test.describe(`${c.name}の読み込み`, () => {
    for (const f of FAULTS) {
      test(`${f} を受けたら文言を出し、再試行で取り直す`, async ({ page }) => {
        if (!c.retry) test.fail(true, '読み込みの失敗に「再試行」が無い（起票済み）')
        const w = await world(page)
        w.failNext('GET', c.get, f)
        await page.goto(c.url)
        await expect(page.getByText(messageFor(f)).first()).toBeVisible()
        // 取れていないのに「無い」と言い切らない（エラーと空は別の状態）
        if (c.empty) await expect(page.getByText(c.empty.text, { exact: true })).toHaveCount(c.empty.others)
        const before = w.count('GET', c.get)
        const retry = page.getByRole('button', { name: '再試行' }).first()
        // 口が無い画面で待ち切らないよう、短く見て落とす（`test.fail` は時間切れを「期待どおりの失敗」と数えない）
        await expect(retry).toBeVisible({ timeout: 2000 })
        await retry.click()
        await expect(page.getByText(c.loaded).first()).toBeVisible()
        await expect(page.getByText(messageFor(f))).toHaveCount(0)
        expect(w.count('GET', c.get)).toBe(before + 1)
      })
    }

    test('遅い間に別の頁へ移っても、前の頁の失敗を新しい頁に出さない', async ({ page }) => {
      const w = await world(page)
      const release = w.hold('GET', c.get)
      w.failNext('GET', c.get, '500')
      await page.goto(c.url)
      await expect.poll(() => w.count('GET', c.get)).toBe(1)
      await expect(page.getByText(c.loaded)).toHaveCount(0)
      // メニューから別の頁へ移る（遷移はアプリのルータで、頁を読み直さない）
      const away = c.url === '/notifications' ? '/projects' : '/notifications'
      await page.locator(`nav.menu a[href="${away}"]`).first().click()
      await expect(page).toHaveURL(away)
      release()
      await page.waitForTimeout(300)
      await expect(page.getByText(SERVER_ERROR)).toHaveCount(0)
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  })
}

// ── 保存 ─────────────────────────────────────────────────────

/**
 * 遅い保存の間に二度押す → **送った数は1件** → その1件が 500 で返る → 文言が出る。
 * 二度押しは本物のダブルクリック（`dblclick`）で送る。見た目（押せない表示）では判定しない。
 */
async function pressTwiceThenFail(page: Page, w: Faults, method: string, path: RegExp, button: ReturnType<Page['locator']>): Promise<void> {
  const release = w.hold(method, path)
  w.failNext(method, path, '500')
  await button.dblclick()
  await expect.poll(() => w.count(method, path)).toBe(1)
  // 2回目が遅れて出ていく作りなら、ここで数が増える
  await page.waitForTimeout(300)
  expect(w.count(method, path)).toBe(1)
  release()
  await expect(page.getByText(SERVER_ERROR).first()).toBeVisible()
}

test('プロジェクトの作成：二度押しても1件、失敗したら入力を残し、もう一度で作れる', async ({ page }) => {
  await world(page)
  await page.route('**/api/v1/projects/check-key**', (route) => reply(route, { available: true, reason: null }))
  await page.route(/\/api\/v1\/projects$/, (route) => route.request().method() === 'POST'
    ? reply(route, { key: 'neo', name: '新しい計画', timezone: 'Asia/Tokyo', members: [], workflow: { statuses: [] }, settings: {}, version: 1 }, 201)
    : route.fallback())
  const f = await faults(page)
  await page.goto('/projects?new=1')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('プロジェクト名').fill('新しい計画')
  await dialog.getByLabel('プロジェクトキー').fill('neo')
  const create = dialog.getByRole('button', { name: '作成', exact: true })
  await expect(create).toBeEnabled()
  await pressTwiceThenFail(page, f, 'POST', /^\/api\/v1\/projects$/, create)
  await expect(dialog.getByLabel('プロジェクト名')).toHaveValue('新しい計画')
  await expect(dialog.getByLabel('プロジェクトキー')).toHaveValue('neo')
  await create.click()
  // 作ったプロジェクトへ送る（このモックの `/me` は新しいプロジェクトを返さないので、着地先の中身は見ない）
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).not.toHaveURL(/\/projects/)
  expect(f.count('POST', /^\/api\/v1\/projects$/)).toBe(2)
})

test('通知の既読：失敗したら未読のまま残し、文言を出す', async ({ page }) => {
  await world(page)
  await page.route(/\/api\/v1\/me\/notifications\/n1$/, (route) => reply(route, { ...NOTIFICATIONS[0], read_at: T0 + 1 }))
  const f = await faults(page)
  await page.goto('/notifications')
  const row = page.locator('article').filter({ hasText: NOTIFICATIONS[0].title }).first()
  const toggle = row.getByRole('button', { name: '既読にする' })
  f.failNext('PATCH', /\/me\/notifications\/n1$/, '500')
  await toggle.click()
  await expect(page.getByRole('alert')).toHaveText(SERVER_ERROR)
  await expect(row.getByRole('button', { name: '既読にする' })).toBeVisible()
  await toggle.click()
  await expect(row.getByRole('button', { name: '未読に戻す' })).toBeVisible()
})

test('通知の既読の切り替え：遅い間に二度押しても1件しか送らない', async ({ page }) => {
  await world(page)
  await page.route(/\/api\/v1\/me\/notifications\/n1$/, (route) => reply(route, { ...NOTIFICATIONS[0], read_at: T0 + 1 }))
  const f = await faults(page)
  await page.goto('/notifications')
  const row = page.locator('article').filter({ hasText: NOTIFICATIONS[0].title }).first()
  await pressTwiceThenFail(page, f, 'PATCH', /\/me\/notifications\/n1$/, row.getByRole('button', { name: '既読にする' }))
  // 失敗の後は押せる状態に戻り、もう一度で既読になる
  await row.getByRole('button', { name: '既読にする' }).click()
  await expect(row.getByRole('button', { name: '未読に戻す' })).toBeVisible()
})

test('通知の削除：遅い間に二度押しても1件しか送らない', async ({ page }) => {
  await world(page)
  await page.route(/\/api\/v1\/me\/notifications\/n1$/, (route) => route.fulfill({ status: 204 }))
  const f = await faults(page)
  await page.goto('/notifications')
  const row = page.locator('article').filter({ hasText: NOTIFICATIONS[0].title }).first()
  await pressTwiceThenFail(page, f, 'DELETE', /\/me\/notifications\/n1$/, row.getByRole('button', { name: '削除' }))
})

test('アカウントの無効化：二度押しても1件、失敗したら有効のまま文言を出す', async ({ page }) => {
  await world(page)
  const patched = { ...USERS[0], version: 2, is_active: false, identities: [], project_memberships: [], sessions: [], mfa_credential_count: 0, passkey_count: 0 }
  await page.route(new RegExp(`/api/v1/admin/users/${USER_ID}$`), (route) => route.request().method() === 'PATCH' ? reply(route, patched) : route.fallback())
  const f = await faults(page)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/admin/users')
  await page.getByRole('button', { name: '山田 太郎 の操作メニュー' }).click()
  await page.getByRole('menuitem', { name: '無効化' }).click()
  const PATCH = new RegExp(`^/api/v1/admin/users/${USER_ID}$`)
  await pressTwiceThenFail(page, f, 'PATCH', PATCH, page.getByRole('dialog').getByRole('button', { name: '無効化する' }))
  await expect(page.getByRole('row').filter({ hasText: '山田 太郎' })).not.toContainText('無効')
})

test('アカウント一覧の［⋯］：表の端で半分隠れたボタンでも、開いたまま残り、ボタンの脇に出て項目を選べる（1280×720）', async ({ page }) => {
  await world(page)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/admin/users')
  const trigger = page.getByRole('button', { name: '山田 太郎 の操作メニュー' })
  // 前提：ボタンが横スクロールの表の右端で切れている（これが無いと、押したときのフォーカスで表が動く場面にならない）
  const clipped = await trigger.evaluate((el) => el.getBoundingClientRect().right > el.closest('.table-scroll')!.getBoundingClientRect().right)
  expect(clipped).toBe(true)
  await trigger.click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // 閉じるのは遅れて届くスクロールの後なので、少し待ってからもう一度見る
  await page.waitForTimeout(300)
  await expect(menu).toBeVisible()
  // パネルは動いた後のボタンの実測位置に出る（右端が揃う）
  const t = (await trigger.boundingBox())!
  const m = (await menu.boundingBox())!
  expect(Math.abs((m.x + m.width) - (t.x + t.width))).toBeLessThan(2)
  await page.getByRole('menuitem', { name: '無効化' }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: '無効化する' })).toBeVisible()
})

test('ユーザー詳細の基本情報：二度押しても1件、失敗したら入力を残し、もう一度で保存できる', async ({ page }) => {
  await world(page)
  const PATCH = new RegExp(`^/api/v1/admin/users/${USER_ID}$`)
  await page.route(new RegExp(`/api/v1/admin/users/${USER_ID}$`), (route) => route.request().method() === 'PATCH'
    ? reply(route, { ...USERS[0], display_name: '山田 次郎', version: 2, identities: [], project_memberships: [], sessions: [], mfa_credential_count: 0, passkey_count: 0 })
    : route.fallback())
  const f = await faults(page)
  await page.goto(`/admin/users/${USER_ID}`)
  await page.getByRole('button', { name: '編集' }).first().click()
  const name = page.locator('input[name="display_name"]')
  await name.fill('山田 次郎')
  const save = page.getByRole('button', { name: '保存', exact: true }).first()
  await pressTwiceThenFail(page, f, 'PATCH', PATCH, save)
  await expect(name).toHaveValue('山田 次郎')
  await save.click()
  await expect(page.getByText('✓ 保存しました')).toBeVisible()
  expect(f.count('PATCH', PATCH)).toBe(2)
})

test('アプリケーション設定：二度押しても1件、失敗したら変更を残し、もう一度で保存できる', async ({ page }) => {
  await world(page)
  await page.route(/\/api\/v1\/admin\/settings$/, (route) => route.request().method() === 'PUT'
    ? reply(route, { items: [setting('log_level', 'ログレベル', { value: 'debug', source: 'database' })], config_file_path: null, pending_confirmation: null })
    : route.fallback())
  const f = await faults(page)
  await page.goto('/admin/settings')
  const row = page.locator('.row').filter({ has: page.locator('select option[value="debug"]') }).first()
  await row.locator('select').selectOption('debug')
  await expect(page.getByText('変更あり').first()).toBeVisible()
  const save = page.getByRole('button', { name: '変更を保存' })
  await pressTwiceThenFail(page, f, 'PUT', /^\/api\/v1\/admin\/settings$/, save)
  await expect(row.locator('select')).toHaveValue('debug')
  await expect(page.getByText('変更あり').first()).toBeVisible()
  await save.click()
  await expect(page.getByText('1件の設定を保存しました。')).toBeVisible()
})

test('監査ログの CSV：二度押しても1件、失敗したら文言を出し、もう一度で出力できる', async ({ page }) => {
  await world(page)
  await page.route('**/api/v1/admin/audit.csv**', (route) => route.fulfill({ status: 200, contentType: 'text/csv', body: 'occurred_at\n' }))
  const f = await faults(page)
  await page.goto('/admin/audit')
  await expect(page.getByText('login.success').first()).toBeVisible()
  const csv = page.locator('.export-button')
  await pressTwiceThenFail(page, f, 'GET', /^\/api\/v1\/admin\/audit\.csv/, csv)
  const download = page.waitForEvent('download')
  await csv.click()
  expect((await download).suggestedFilename()).toBe('pb-audit.csv')
})

test('自分の設定のプロフィール：二度押しても1件、失敗したら入力を残し、もう一度で保存できる', async ({ page }) => {
  const f = await world(page)
  await page.goto('/me')
  const name = page.locator('input[name="display_name"]')
  await name.fill('検証 次郎')
  const save = page.getByRole('button', { name: '保存', exact: true }).first()
  await pressTwiceThenFail(page, f, 'PATCH', /^\/api\/v1\/me$/, save)
  await expect(name).toHaveValue('検証 次郎')
  await save.click()
  await expect(page.getByText('✓ 保存しました').first()).toBeVisible()
  expect(f.count('PATCH', /^\/api\/v1\/me$/)).toBe(2)
})

test('アクセストークンの発行：二度押しても1件、失敗したら名前を残し、もう一度で発行できる', async ({ page }) => {
  await world(page)
  await page.route(/\/api\/v1\/me\/tokens$/, (route) => route.request().method() === 'POST'
    ? reply(route, { ...TOKENS[0], id: 'tk2', name: 'CLI（検証）', token: 'pb_api_0123456789abcdef' }, 201)
    : route.fallback())
  const f = await faults(page)
  await page.goto('/me/tokens')
  await page.getByRole('button', { name: /発行/ }).first().click()
  const dialog = page.getByRole('dialog', { name: 'アクセストークンを発行' })
  await dialog.locator('input[name="name"]').fill('CLI（検証）')
  const issue = dialog.getByRole('button', { name: '発行', exact: true })
  await pressTwiceThenFail(page, f, 'POST', /^\/api\/v1\/me\/tokens$/, issue)
  await expect(dialog.locator('input[name="name"]')).toHaveValue('CLI（検証）')
  await issue.click()
  await expect(page.getByRole('dialog', { name: 'アクセストークンを発行しました' })).toBeVisible()
})

test('自分のエージェントの無効化：二度押しても1件、失敗したら有効のまま文言を出す', async ({ page }) => {
  await world(page)
  const f = await faults(page)
  await page.goto('/me/agents')
  await page.getByRole('button', { name: /Claude Code 4 の操作メニュー/ }).click()
  await page.getByRole('menuitem', { name: '無効化' }).click()
  await pressTwiceThenFail(page, f, 'PATCH', /^\/api\/v1\/me\/agents\/a1$/, page.getByRole('dialog').getByRole('button', { name: '無効化する' }))
  await page.getByRole('button', { name: /Claude Code 4 の操作メニュー/ }).click()
  await expect(page.getByRole('menuitem', { name: '無効化' })).toBeVisible()
})

// ── ログイン ──────────────────────────────────────────────────

test.describe('ログインの送信', () => {
  /** 未ログインの模擬応答。ログインが通ったら `/me` がセッションを返す */
  async function loginWorld(page: Page): Promise<Faults> {
    let signedIn = false
    const session = {
      actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証 花子', email: 'e2e@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
      permissions: [], projects: [], expires_at: 4070908800000,
    }
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/v1/me') return signedIn ? reply(route, session) : reply(route, { error: { code: 'unauthenticated', message: 'ログインしてください' } }, 401)
      if (path === '/api/v1/auth/login') { signedIn = true; return reply(route, session) }
      if (path === '/api/v1/projects') return reply(route, { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 })
      return reply(route, { items: [], total: 0 })
    })
    return faults(page)
  }

  for (const fault of FAULTS) {
    test(`${fault} を受けたら文言を出し、メールアドレスを残す`, async ({ page }) => {
      const f = await loginWorld(page)
      await page.goto('/login')
      await page.locator('input[name="email"]').fill('e2e@example.com')
      await page.locator('input[name="password"]').fill('correct-horse-9')
      f.failNext('POST', /^\/api\/v1\/auth\/login$/, fault)
      await page.locator('button[type="submit"]').click()
      await expect(page.getByRole('alert')).toHaveText(messageFor(fault))
      await expect(page.locator('input[name="email"]')).toHaveValue('e2e@example.com')
      await expect(page).toHaveURL(/\/login/)
    })
  }

  test('遅い間に二度押しても1件、失敗の後にもう一度で入れる', async ({ page }) => {
    const f = await loginWorld(page)
    await page.goto('/login')
    await page.locator('input[name="email"]').fill('e2e@example.com')
    await page.locator('input[name="password"]').fill('correct-horse-9')
    const submit = page.locator('button[type="submit"]')
    await pressTwiceThenFail(page, f, 'POST', /^\/api\/v1\/auth\/login$/, submit)
    if (await page.locator('input[name="password"]').inputValue() === '') await page.locator('input[name="password"]').fill('correct-horse-9')
    await submit.click()
    await expect(page).toHaveURL(/\/projects$/)
    expect(f.count('POST', /^\/api\/v1\/auth\/login$/)).toBe(2)
  })
})

// ── 定期取得 ──────────────────────────────────────────────────

test('未読数の定期取得が失敗しても止まらず、前の数を出し続け、次の取得で新しい数になる', async ({ page }) => {
  await page.clock.install({ time: T0 })
  let unread = 2
  await mockSession(page)
  await page.route('**/api/v1/me/notifications/unread-count', (route) => reply(route, { count: unread }))
  const f = await faults(page)
  const COUNT = /\/me\/notifications\/unread-count$/
  await page.goto('/projects')
  const badge = page.locator('nav.menu a[href="/notifications"]')
  await expect(badge).toContainText('2')
  for (const fault of FAULTS) {
    const n = f.count('GET', COUNT)
    f.failNext('GET', COUNT, fault)
    await page.clock.runFor(30_000)
    await expect.poll(() => f.count('GET', COUNT)).toBe(n + 1)
    // 引けなくても画面に出さず、前の数のまま（GuiDesign.md 5.16）
    await expect(badge).toContainText('2')
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  unread = 5
  await page.clock.runFor(30_000)
  await expect(badge).toContainText('5')
})


test.describe('自分の設定のパスキー一覧の読み込み', () => {
  test('一覧の取得に失敗したら理由を出し、「登録されていません。」と言い切らない', async ({ page }) => {
    const w = await world(page)
    w.failNext('GET', /^\/api\/v1\/me\/passkeys$/, '500')
    await page.goto('/me')
    await expect(page.getByText(messageFor('500')).first()).toBeVisible()
    // 認証アプリは1件あるので、その節の空状態も出ない。出ていれば、取れていないパスキーの節である
    await expect(page.getByText('手元の認証アプリ')).toBeVisible()
    await expect(page.getByText('登録されていません。', { exact: true })).toHaveCount(0)
  })
})
