import { expect, test, type Locator, type Page, type Route } from '@playwright/test'

import { mockBacklogWorld, openBacklog, row, rowOf, SPRINT_PERMS } from './fixtures/backlog-world'
import { faults } from './fixtures/faults'
import { EDIT_PERMS, mockWorld, openDetail, pane, tk } from './fixtures/ticket-detail-world'
import { mockSession } from './mobile/fixtures'

/**
 * キーボード操作とフォーカス（`Testing.md` 6.3「アクセシビリティ」。`GuiDesign.md` 9.1・9.2）。API はモックする。
 *
 * **ダイアログのフォーカスの扱いは `Modal.vue` に集まっている**（最初の入力へ置く・Tab を中で回す・Esc で閉じる・
 * 閉じたら開いた要素へ戻す）。`role="dialog"` を持つ部品が Modal と一覧に載せた自前のもの以外に増えないことは
 * `tests/unit/dialogs.test.ts` が見る。ここでは土台の約束を、本文で名指しした5種（新規チケット・削除の確認・
 * スプリントの開始・メンバーの追加・トークンの発行）と、名前の欄を Enter で送るパスキーで確かめ、
 * 自前のダイアログ（予定期間）を個別に見る。
 *
 * **Enter で送る・送らないは各フォームの側にある。** 送ったかどうかは**要求の数**で数える。
 * IME の変換中の Enter は、CDP で変換を始めてから仮想キー 229 の Enter を送る（実機の keydown は
 * `isComposing: true`・`keyCode: 229` で来る。`ticketDetailContext.ts` の注記）。
 */

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** いまのフォーカスがダイアログの中か */
const focusInDialog = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))

/** 開いた要素に印を付け、閉じた後にそこへ戻ったかを見る */
async function mark(opener: Locator): Promise<void> {
  await opener.evaluate((el) => el.setAttribute('data-e2e-opener', '1'))
}
const focusOnOpener = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-e2e-opener') === '1')

/** IME で変換を始め、変換を確定する Enter を送り、確定した文字を入れる（いまフォーカスのある欄へ） */
async function imeEnter(page: Page, reading: string, committed: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: reading, selectionStart: reading.length, selectionEnd: reading.length })
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 })
  await cdp.send('Input.insertText', { text: committed })
  await cdp.detach()
}

/**
 * 土台（`Modal.vue`）の約束を1つのダイアログで確かめる。
 * `opener` にキーボードでフォーカスを置いて Enter で開き、`first` に最初のフォーカスが来ることを見る。
 * 最後に Esc で閉じ、`opener` へ戻ることを見る。
 */
async function modalContract(page: Page, opener: Locator, first: Locator): Promise<void> {
  await mark(opener)
  await opener.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(first).toBeFocused()

  // Tab を「中の要素の数＋2」回押しても外へ出ない
  const n = await dialog.evaluate((d, sel) => d.querySelectorAll(sel).length, FOCUSABLE)
  expect(n).toBeGreaterThan(1)
  for (let i = 0; i < n + 2; i++) {
    await page.keyboard.press('Tab')
    expect(await focusInDialog(page), `Tab ${i + 1} 回目`).toBe(true)
  }
  // 先頭で Shift+Tab を押すと末尾へ回る
  await dialog.evaluate((d, sel) => (d.querySelector(sel) as HTMLElement).focus(), FOCUSABLE)
  await page.keyboard.press('Shift+Tab')
  expect(await dialog.evaluate((d, sel) => {
    const all = [...d.querySelectorAll<HTMLElement>(sel)]
    return document.activeElement === all[all.length - 1]
  }, FOCUSABLE)).toBe(true)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await focusOnOpener(page)).toBe(true)
}

// ── 新規チケット ───────────────────────────────────────────────

test.describe('新規チケット', () => {
  const titleOf = (page: Page) => page.getByRole('dialog').locator('input[type="text"][data-max-chars="200"]')

  test('開くと種別に、Tab は外へ出ず、Esc で閉じて［+ 新規チケット］へ戻る', async ({ page }) => {
    await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')] })
    await openBacklog(page)
    const dialog = page.getByRole('dialog')
    await modalContract(page, page.getByRole('button', { name: '+ 新規チケット' }).first(), dialog.locator('select').first())
  })

  test('題名の Enter で送り、本文（複数行）の Enter では送らず改行する。IME の変換を確定する Enter では送らない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')] })
    await openBacklog(page)
    await page.getByRole('button', { name: '+ 新規チケット' }).first().click()
    const dialog = page.getByRole('dialog')
    const posts = () => w.writes().filter((s) => s.method === 'POST' && s.path.endsWith('/tickets')).length

    // 本文の Enter は改行
    const body = dialog.locator('textarea')
    await body.click()
    await page.keyboard.type('一行目')
    await page.keyboard.press('Enter')
    await page.keyboard.type('二行目')
    // 本文には雛形（見出し）が入っている。打った2行が改行でつながっていればよい
    await expect(body).toHaveValue(/一行目\n二行目/)
    // 題名を IME で打ち、変換を確定する Enter
    await titleOf(page).click()
    await imeEnter(page, 'かだい', '課題')
    await expect(titleOf(page)).toHaveValue('課題')
    await page.waitForTimeout(300)
    expect(posts()).toBe(0)
    await expect(dialog).toBeVisible()
    // 変換の外の Enter で送る
    await page.keyboard.press('Enter')
    await expect.poll(posts).toBe(1)
    await expect(dialog).toHaveCount(0)
  })
})

// ── チケットの削除の確認 ───────────────────────────────────────

test.describe('チケットの削除の確認', () => {
  async function open(page: Page) {
    await mockWorld(page, { tickets: [tk(620, '消す仕事'), tk(621, '子の仕事', { parent_seq: 620 })], permissions: [...EDIT_PERMS, 'ticket.delete'] })
    await page.route(/\/api\/v1\/projects\/demo\/tickets\/620$/, (route) => route.request().method() === 'DELETE' ? route.fulfill({ status: 204 }) : route.fallback())
    const f = await faults(page)
    await openDetail(page, 620, '消す仕事')
    return f
  }

  test('開くと ID の欄に、Tab は外へ出ず、Esc で閉じて操作メニューへ戻る', async ({ page }) => {
    await open(page)
    const menu = pane(page).getByRole('button', { name: 'demo-620 の操作メニュー' })
    await menu.click()
    await page.getByRole('menuitem', { name: /このチケットを削除/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('input[name="confirm_ticket_id"]')).toBeFocused()
    // 開いた要素（メニューの項目）は閉じると消えるので、戻り先はメニューのボタンになる
    await mark(menu)
    const n = await dialog.evaluate((d, sel) => d.querySelectorAll(sel).length, FOCUSABLE)
    for (let i = 0; i < n + 2; i++) {
      await page.keyboard.press('Tab')
      expect(await focusInDialog(page)).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await focusOnOpener(page)).toBe(true)
  })

  test('配下を数えている間は［キャンセル］に置き、数え終えて ID の欄が出たら欄へ移す', async ({ page }) => {
    const f = await open(page)
    const release = f.hold('GET', /\/projects\/demo\/tickets\?.*parent=620/)
    await pane(page).getByRole('button', { name: 'demo-620 の操作メニュー' }).click()
    await page.getByRole('menuitem', { name: /このチケットを削除/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByTestId('delete-counting')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'キャンセル' })).toBeFocused()
    release()
    await expect(dialog.locator('input[name="confirm_ticket_id"]')).toBeFocused()
  })

  test('配下が無ければ ID の欄は出ず、［キャンセル］に置く（削除するには置かない）', async ({ page }) => {
    await mockWorld(page, { tickets: [tk(630, '子の無い仕事')], permissions: [...EDIT_PERMS, 'ticket.delete'] })
    await openDetail(page, 630, '子の無い仕事')
    await pane(page).getByRole('button', { name: 'demo-630 の操作メニュー' }).click()
    await page.getByRole('menuitem', { name: /このチケットを削除/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('button', { name: '削除する' })).toBeEnabled()
    await expect(dialog.locator('input[name="confirm_ticket_id"]')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'キャンセル' })).toBeFocused()
  })

  test('ID が合ったときだけ Enter で消す。IME の変換を確定する Enter では消さない', async ({ page }) => {
    const f = await open(page)
    await pane(page).getByRole('button', { name: 'demo-620 の操作メニュー' }).click()
    await page.getByRole('menuitem', { name: /このチケットを削除/ }).click()
    const input = page.getByRole('dialog').locator('input[name="confirm_ticket_id"]')
    const DEL = /\/tickets\/620$/
    await input.fill('demo-62')
    await input.press('Enter')
    await page.waitForTimeout(200)
    expect(f.count('DELETE', DEL)).toBe(0)
    await input.fill('demo-620')
    // ID は合っている。続けて IME で何か打ち、その変換を確定する Enter
    await imeEnter(page, 'あ', 'あ')
    await page.waitForTimeout(300)
    expect(f.count('DELETE', DEL), 'IME の確定の Enter で消した').toBe(0)
    await input.fill('demo-620')
    await input.press('Enter')
    await expect.poll(() => f.count('DELETE', DEL)).toBe(1)
  })
})

// ── スプリントの開始 ───────────────────────────────────────────

test.describe('スプリントの開始', () => {
  test('開くと名前に、Tab は外へ出ず、Esc で閉じてボタンへ戻る。名前の Enter で送り、IME の確定では送らない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')], permissions: SPRINT_PERMS })
    await openBacklog(page)
    const opener = page.getByRole('button', { name: 'スプリントを開始' })
    const dialog = page.getByRole('dialog')
    const name = dialog.locator('input').first()
    await modalContract(page, opener, name)

    await opener.click()
    const starts = () => w.writes().filter((s) => s.path.endsWith('/sprints/start')).length
    await name.fill('')
    await imeEnter(page, 'すぷりんと', 'スプリント')
    await page.waitForTimeout(300)
    expect(starts()).toBe(0)
    await expect(dialog).toBeVisible()
    await name.press('Enter')
    await expect.poll(starts).toBe(1)
  })
})

// ── メンバーの追加 ─────────────────────────────────────────────

test.describe('メンバーの追加', () => {
  async function mockSettings(page: Page) {
    const perms = ['project.view', 'project.edit', 'project.membership.manage', 'ticket.view']
    const statuses = [{ key: 'todo', name: '未着手', category: 'todo', sort_order: 1 }]
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/v1/me') {
        return reply(route, {
          actor: { id: 'u1', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
          permissions: [], projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: perms }], expires_at: 4070908800000,
        })
      }
      if (path === '/api/v1/projects/demo') {
        return reply(route, {
          key: 'demo', name: 'Demo', description: null, status: 'active', timezone: 'Asia/Tokyo', version: 1, settings: {},
          members: [{ actor_id: 'u1', kind: 'user', display_name: '検証', email: 'test@example.com', roles: ['project_owner'], joined_at: 1788080592000 }], my_permissions: perms, my_roles: ['project_owner'], workflow: { key: 'simple', name: 'シンプル', statuses },
        })
      }
      if (path === '/api/v1/projects/demo/member-candidates') return reply(route, { items: [{ actor_id: 'u2', kind: 'user', display_name: '山田 太郎', email: 'yamada@example.com' }] })
      if (path === '/api/v1/roles') return reply(route, { items: [] })
      return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
    })
    return faults(page)
  }

  test('開くと検索の欄に、Tab は外へ出ず、Esc で閉じてボタンへ戻る。検索の欄の Enter で探し、IME の確定では探さない', async ({ page }) => {
    const f = await mockSettings(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/settings')
    // 読み終える前にタブを押すと、一般のまま残る
    await expect(page.locator('input[name="name"]')).toHaveValue('Demo')
    await page.getByRole('tab', { name: 'メンバー', exact: true }).click()
    const opener = page.getByRole('button', { name: '+ メンバーを追加', exact: true })
    const dialog = page.getByRole('dialog')
    const query = dialog.locator('input').first()
    await modalContract(page, opener, query)

    await opener.click()
    const CANDS = /\/member-candidates\?/
    await imeEnter(page, 'やまだ', '山田')
    await page.waitForTimeout(300)
    expect(f.count('GET', CANDS)).toBe(0)
    await query.press('Enter')
    await expect.poll(() => f.count('GET', CANDS)).toBe(1)
    await expect(dialog.getByText('山田 太郎').first()).toBeAttached()
  })
})

// ── アクセストークンの発行 ─────────────────────────────────────

test.describe('アクセストークンの発行', () => {
  test('開くと名前に、Tab は外へ出ず、Esc で閉じて［+ 発行］へ戻る。名前の Enter で送り、IME の確定では送らない', async ({ page }) => {
    await mockSession(page)
    await page.route('**/api/v1/me/tokens', (route) => route.request().method() === 'POST'
      ? reply(route, { id: 'tk2', name: '鍵', token_prefix: 'pb_api_X', token: 'pb_api_0123456789', scopes: [], issued_at: 1788080592000, last_used_at: null, expires_at: null, status: 'active' }, 201)
      : reply(route, { items: [] }))
    const f = await faults(page)
    await page.goto('/me/tokens')
    const opener = page.getByRole('button', { name: '+ 発行' })
    const dialog = page.getByRole('dialog', { name: 'アクセストークンを発行' })
    const name = dialog.locator('input[name="name"]')
    await modalContract(page, opener, name)

    await opener.click()
    const POST = /^\/api\/v1\/me\/tokens$/
    await imeEnter(page, 'かぎ', '鍵')
    await page.waitForTimeout(300)
    expect(f.count('POST', POST)).toBe(0)
    await name.press('Enter')
    await expect.poll(() => f.count('POST', POST)).toBe(1)
  })
})

// ── パスキーの登録 ─────────────────────────────────────────────

test('パスキーの名前：英字の後に IME で変換して確定する Enter で、登録を始めない', async ({ page, baseURL }) => {
  await mockSession(page)
  await page.route('**/api/v1/me/passkeys', (route) => reply(route, { items: [] }))
  await page.route('**/api/v1/me/mfa', (route) => reply(route, { totp: [], recovery_codes: null }))
  await page.route('**/api/v1/me/passkeys/options', (route) => reply(route, { error: { code: 'internal_error', message: '試験では開始しない' } }, 500))
  const f = await faults(page)
  // **`localhost` で開く。** 画面は IP アドレスで開くと追加を止める（`Development.md` 8.7）。既定の接続先は 127.0.0.1
  const url = new URL('/me', baseURL)
  url.hostname = 'localhost'
  await page.goto(url.href)
  await page.getByRole('button', { name: '+ パスキーを追加' }).click()
  const name = page.getByRole('dialog').locator('input[name="name"]')
  await expect(name).toBeFocused()
  await page.keyboard.type('MacBook ')
  await imeEnter(page, 'しごと', '仕事')
  await page.waitForTimeout(300)
  expect(f.count('POST', /\/me\/passkeys\/options$/), 'IME の確定の Enter で登録を始めた').toBe(0)
})

// ── 担当の絞り込み ─────────────────────────────────────────────

test('担当の絞り込み：候補が1人に絞れていても、IME の変換を確定する Enter では選ばず、続く Enter で選ぶ', async ({ page }) => {
  const w = await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')] })
  await openBacklog(page)
  await rowOf(page, 'いちの仕事').getByTitle('担当を変える').click()
  const search = page.getByRole('textbox', { name: '担当を名前で絞り込む' })
  await expect(search).toBeFocused()
  // 「検」で候補は1人（検証 八郎）に絞れている。続けて「証」を変換して確定する
  await page.keyboard.insertText('検')
  await imeEnter(page, 'しょう', '証')
  await page.waitForTimeout(300)
  const patches = () => w.sent.filter((s) => s.method === 'PATCH' && /\/tickets\/1$/.test(s.path)).length
  expect(patches(), 'IME の確定の Enter で担当を選んだ').toBe(0)
  await expect(search).toHaveValue('検証')
  await search.press('Enter')
  await expect.poll(patches).toBe(1)
})

// ── 自前のダイアログ：予定期間 ─────────────────────────────────

test('予定期間のパネル：開くと開始日に、Esc で閉じてボタンへ戻る', async ({ page }) => {
  await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')] })
  await openBacklog(page)
  const opener = page.getByRole('button', { name: /^予定期間：/ })
  await mark(opener)
  await opener.focus()
  await page.keyboard.press('Enter')
  const panel = page.getByRole('dialog', { name: /予定期間を指定/ })
  await expect(panel).toBeVisible()
  await expect(panel.getByLabel(/予定期間の開始日/)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await focusOnOpener(page)).toBe(true)
})

// ── 主要画面：Tab だけで届き、フォーカスが見える ───────────────

/** Tab を押し続けて `target` に届くまでの回数（届かなければ null） */
async function tabUntil(page: Page, target: Locator, max = 60): Promise<number | null> {
  await target.evaluate((el) => el.setAttribute('data-e2e-target', '1'))
  await page.locator('body').click({ position: { x: 1, y: 1 } })
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press('Tab')
    if (await page.evaluate(() => document.activeElement?.getAttribute('data-e2e-target') === '1')) return i
  }
  return null
}

/** フォーカスが見えるか：輪郭か影のどちらかが付いている */
const focusVisible = (target: Locator) => target.evaluate((el) => {
  const s = getComputedStyle(el)
  return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow !== 'none' && s.boxShadow !== '')
})

test.describe('主要画面のキーボード', () => {
  const cases: { name: string; setup: (page: Page) => Promise<void>; url: string; target: (page: Page) => Locator }[] = [
    { name: 'バックログの［+ 新規チケット］', setup: async (p) => { await mockBacklogWorld(p, { items: [row(1, 'いちの仕事')] }) }, url: '/p/demo/backlog', target: (p) => p.getByRole('button', { name: '+ 新規チケット' }).first() },
    { name: 'バックログの検索', setup: async (p) => { await mockBacklogWorld(p, { items: [row(1, 'いちの仕事')] }) }, url: '/p/demo/backlog', target: (p) => p.getByRole('searchbox', { name: 'バックログを検索' }) },
    { name: 'プロジェクト一覧の［+ 新規プロジェクト］', setup: async (p) => { await mockSession(p, { admin: true, adminPermissions: ['project.create'] }) }, url: '/projects', target: (p) => p.getByRole('link', { name: '+ 新規プロジェクト' }).first() },
    { name: '検索の検索語', setup: async (p) => { await mockBacklogWorld(p, { items: [row(1, 'いちの仕事')] }) }, url: '/p/demo/search', target: (p) => p.getByPlaceholder('タイトル・本文・コメント') },
    { name: '通知の［未読］の絞り込み', setup: async (p) => { await mockSession(p) }, url: '/notifications', target: (p) => p.getByRole('button', { name: /^未読/ }).first() },
    { name: 'アカウント一覧の［+ ユーザー追加］', setup: async (p) => { await mockSession(p, { admin: true, adminPermissions: ['user.manage'] }) }, url: '/admin/users', target: (p) => p.getByRole('button', { name: '+ ユーザー追加' }).first() },
    { name: '監査ログの［CSV］', setup: async (p) => { await mockSession(p, { admin: true, adminPermissions: ['auditlog.view'] }) }, url: '/admin/audit', target: (p) => p.locator('.export-button') },
    { name: '自分のエージェントの［+ 登録］', setup: async (p) => { await mockSession(p); await p.route('**/api/v1/me/agents', (r) => reply(r, { items: [] })) }, url: '/me/agents', target: (p) => p.getByRole('button', { name: '+ 登録' }) },
    { name: 'アクセストークンの［+ 発行］', setup: async (p) => { await mockSession(p); await p.route('**/api/v1/me/tokens', (r) => reply(r, { items: [] })) }, url: '/me/tokens', target: (p) => p.getByRole('button', { name: '+ 発行' }) },
  ]
  for (const c of cases) {
    test(`${c.name}に Tab だけで届き、フォーカスが見える`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await c.setup(page)
      await page.goto(c.url)
      const target = c.target(page)
      await expect(target).toBeVisible()
      const n = await tabUntil(page, target)
      expect(n, `${c.name} に届かない`).not.toBeNull()
      expect(await focusVisible(target)).toBe(true)
    })
  }

  test('ログイン：メール → パスワード → ログインの順に進み、第2要素へ移ると確認コードの欄にフォーカスがある', async ({ page }) => {
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/v1/me') return reply(route, { error: { code: 'unauthenticated', message: 'ログインしてください' } }, 401)
      if (path === '/api/v1/auth/login') return reply(route, { mfa_required: true, mfa_token: 'mt', methods: ['totp'], expires_at: 4070908800000 })
      return reply(route, { items: [] })
    })
    await page.goto('/login')
    const email = page.locator('input[name="email"]')
    await expect(email).toBeFocused()
    await page.keyboard.type('e2e@example.com')
    await page.keyboard.press('Tab')
    await expect(page.locator('input[name="password"]')).toBeFocused()
    await page.keyboard.type('correct-horse-9')
    await page.keyboard.press('Enter')
    await expect(page.locator('input[name="code"]')).toBeFocused()
  })
})
