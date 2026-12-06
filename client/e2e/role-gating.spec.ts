import { expect, test, type Browser, type Page } from '@playwright/test'
import { api, retryOn429 } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * 実効権限ごとの画面の出し分け（`Testing.md` 6.3「権限による出し分け」。実サーバ）。
 *
 * **期待値はロール名で書かない**（`Testing.md` 3章）。使い捨てのプロジェクトに、オーナー・PM・メンバー・
 * 閲覧者の4人を入れ、**各人の `GET /me` が返す、このプロジェクトでの実効権限**から「出る／出ない」を決める。
 * 下の `GATES` が「画面の要素 ↔ 要る権限 ↔ 直に叩く API」の表で、各行で次を確かめる。
 *
 * - 権限を持つ人：要素が出て押せる
 * - 持たない人：要素が出ない（または押せない・読み取り専用・入口で `/403`）。**それでも API を直に叩くと 403**
 * - 各行に「持つ人」と「持たない人」が両方いる（片側しかいない行は何も確かめていない）
 *
 * 閲覧者とメンバーは、組み込みのままでは進捗分析（`analytics.view`）とガント（`plan.view`）の「持たない側」が
 * いない。**このプロジェクトのロール × 情報の種類の表**（`Design.md` 6.4.7、`ApiDesign.md` 5.9.2）で、
 * 閲覧者から分析を、メンバーから予定を外して両側を作る。
 *
 * 最後に、開いたまま権限を外された人が操作すると 403 の文言が出て画面が壊れないことを見る。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-gating-'
const PASSWORD = 'gating-password-1'
const ROLES = ['project_owner', 'project_manager', 'project_member', 'project_viewer'] as const
type Role = (typeof ROLES)[number]

interface Member {
  role: Role
  id: string
  page: Page
  /** このプロジェクトでの実効権限（`GET /me` の `projects[].permissions`） */
  perms: Set<string>
}

let admin: Page
let key = ''
let seq = 0
const members: Member[] = []

async function csrf(p: Page): Promise<Record<string, string>> {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

/** 本人の Cookie で API を叩く。CSRF を付け、429 なら待って打ち直す */
async function call(p: Page, method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, data?: unknown, headers: Record<string, string> = {}) {
  const h = { ...(await csrf(p)), ...headers }
  return retryOn429(() => p.request[method](`/api/v1${path}`, { headers: h, data }))
}

/** 今日の0時（日本時間）。ガントは今日の前後しか描かない（`Development.md` 8.8）ので日付を固定しない */
function todayJst(): number {
  const JST = 9 * 3600_000
  return Math.floor((Date.now() + JST) / 86_400_000) * 86_400_000 - JST
}

async function signedIn(browser: Browser, email: string): Promise<Page> {
  const p = await (await browser.newContext()).newPage()
  await p.setViewportSize({ width: 1440, height: 900 })
  const r = await api(p).post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.status(), await r.text()).toBe(200)
  return p
}

async function permsOf(p: Page): Promise<Set<string>> {
  const me = (await (await call(p, 'get', '/me')).json()) as { projects: { key: string; permissions: string[] }[] }
  return new Set(me.projects.find((x) => x.key === key)?.permissions ?? [])
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  admin = await (await browser.newContext()).newPage()
  await login(admin)
  key = `gate${Date.now().toString(36)}${test.info().workerIndex}`
  const made = await call(admin, 'post', '/projects', { key, name: '権限の出し分け', workflow_template: 'simple' })
  expect(made.status(), await made.text()).toBe(201)

  // 両側を作る（上の説明）。表の列と段階のキーは 5.9.1 の応答から読む
  for (const [role, cells] of [['project_viewer', { analytics: 'none' }], ['project_member', { plan: 'none' }]] as const) {
    const r = await call(admin, 'put', `/projects/${key}/role-table/${role}`, { cells })
    expect(r.status(), await r.text()).toBe(200)
  }

  for (const role of ROLES) {
    const email = `${PREFIX}${role}-${Date.now()}@example.com`
    const u = await call(admin, 'post', '/admin/users', { display_name: `${PREFIX}${role}`, email, password_mode: 'manual', password: PASSWORD, must_change_password: false })
    expect(u.status(), await u.text()).toBe(201)
    const id = ((await u.json()) as { id: string }).id
    const put = await call(admin, 'put', `/projects/${key}/members/${id}`, { roles: [role] })
    expect(put.ok(), await put.text()).toBe(true)
    members.push({ role, id, page: await signedIn(browser, email), perms: new Set() })
  }
  for (const m of members) m.perms = await permsOf(m.page)

  const day = todayJst()
  const t = await call(admin, 'post', `/projects/${key}/tickets`, { type: 'task', title: '権限を確かめる仕事', start_at: day, due_at: day + 3 * 86_400_000, all_day: true })
  expect(t.status(), await t.text()).toBe(201)
  seq = ((await t.json()) as { seq: number }).seq
  const d = await call(admin, 'post', `/projects/${key}/docs`, { title: '出し分けのメモ', slug: 'gating-note', body_md: '出し分けのメモの本文', classification: 'general' })
  expect(d.status(), await d.text()).toBe(201)
})

test.afterAll(async () => {
  if (!admin) return
  test.setTimeout(120_000)
  for (const m of members) await m.page.context().close()
  if (key !== '') {
    await call(admin, 'post', `/projects/${key}/archive`)
    const removed = await call(admin, 'delete', `/projects/${key}`, { confirm_key: key })
    expect(removed.status(), await removed.text()).toBe(204)
  }
  // **作った記録ではなく接頭辞で拾って消す**——準備が途中で止まると、記録に載る前のユーザが残る
  const made = (await (await call(admin, 'get', `/admin/users?kind=user&is_active=all&per_page=100&q=${PREFIX}`)).json()) as { items: { id: string }[] }
  for (const u of made.items) expect((await call(admin, 'delete', `/admin/users/${u.id}`)).status()).toBe(204)
  const left = (await (await call(admin, 'get', `/admin/users?kind=user&is_active=all&q=${PREFIX}`)).json()) as { items: unknown[] }
  expect(left.items).toHaveLength(0)
  await admin.context().close()
})

// ── 表：画面の要素 ↔ 要る権限 ↔ 直に叩く API ─────────────────────

type State = 'on' | 'off'

interface Gate {
  name: string
  /**
   * 要る権限（**どれか1つ**で足りる）。権限カタログ（`Design.md` 6.4.2）のどの行かを `catalog` に書く。
   * 画面の判定（`auth.canInProject`）とルートの宣言（`server/internal/httpapi/v1/routes.go`）の両方に合わせる
   */
  perms: string[]
  /** その画面に入るのに要る権限（**すべて**要る）。持たない人は入口で止まるので、要素は off になる */
  requires?: string[]
  catalog: string
  url: () => string
  /** 要素が「出て押せる」なら on。出ない・押せない・読み取り専用・入口で `/403` なら off */
  ui: (p: Page) => Promise<State>
  /** 持たない人が直に叩く API。403 を期待する */
  api: (p: Page) => ReturnType<typeof call>
}

/** 出ていて押せるか。数が0なら off（出ない）、押せなければ off */
async function enabled(loc: ReturnType<Page['locator']>): Promise<State> {
  if ((await loc.count()) === 0) return 'off'
  return (await loc.first().isEnabled()) ? 'on' : 'off'
}

/** 入口のルートで `/403` に送られたら off */
async function routeState(p: Page, ready: ReturnType<Page['locator']>): Promise<State> {
  await expect(ready.or(p.getByRole('heading', { name: 'このページを表示する権限がありません' }))).toBeVisible()
  return /\/403$/.test(p.url()) ? 'off' : 'on'
}

const GATES: Gate[] = [
  {
    name: 'ダッシュボードの［+ 新規チケット］', perms: ['ticket.create'], catalog: 'ticket: ticket.create',
    url: () => `/p/${key}`,
    ui: async (p) => {
      await expect(p.getByRole('heading', { level: 1 })).toBeVisible()
      await p.waitForLoadState('networkidle')
      return enabled(p.getByRole('button', { name: '+ 新規チケット' }))
    },
    api: (p) => call(p, 'post', `/projects/${key}/tickets`, { type: 'task', title: '作れないはず' }),
  },
  {
    name: 'バックログの［+ 新規チケット］', perms: ['ticket.create'], catalog: 'ticket: ticket.create',
    url: () => `/p/${key}/backlog`,
    ui: async (p) => {
      await expect(p.getByRole('link', { name: '権限を確かめる仕事' }).first()).toBeVisible()
      return enabled(p.getByRole('button', { name: '+ 新規チケット' }))
    },
    api: (p) => call(p, 'post', `/projects/${key}/tickets`, { type: 'task', title: '作れないはず' }),
  },
  {
    name: 'バックログの［スプリントを開始］', perms: ['project.edit', 'sprint.manage'], catalog: 'project: project.edit / sprint.manage',
    url: () => `/p/${key}/backlog`,
    ui: async (p) => {
      await expect(p.getByRole('link', { name: '権限を確かめる仕事' }).first()).toBeVisible()
      return enabled(p.getByRole('button', { name: 'スプリントを開始' }))
    },
    api: (p) => call(p, 'post', `/projects/${key}/sprints/start`, { name: '開けないはず' }),
  },
  {
    name: 'バックログの行の［移動操作］', perms: ['ticket.edit'], catalog: 'ticket: ticket.edit',
    url: () => `/p/${key}/backlog`,
    ui: async (p) => {
      await expect(p.getByRole('link', { name: '権限を確かめる仕事' }).first()).toBeVisible()
      return enabled(p.getByRole('button', { name: `${key}-${seq}の移動操作`, exact: true }))
    },
    // 並び替えの口は self_edit でも通る（エージェントの並び。Design.md 6.4.4）ので、項目の更新で見る
    api: async (p) => call(p, 'patch', `/projects/${key}/tickets/${seq}`, { title: '直せないはず' }, { 'If-Match': '"1"' }),
  },
  {
    name: '検索の行の状態', perms: ['ticket.transition'], catalog: 'ticket: ticket.transition',
    url: () => `/p/${key}/search`,
    ui: async (p) => {
      await expect(p.getByText('権限を確かめる仕事').first()).toBeVisible()
      return enabled(p.locator('.status-trigger'))
    },
    api: (p) => call(p, 'post', `/projects/${key}/tickets/${seq}/transition`, { to: 'in_progress' }),
  },
  {
    name: 'チケット詳細のタイトル', perms: ['ticket.edit'], catalog: 'ticket: ticket.edit',
    url: () => `/p/${key}/tickets/${seq}`,
    ui: async (p) => {
      const title = p.locator('.split-secondary .title-view')
      await expect(title).toBeVisible()
      return enabled(title)
    },
    api: (p) => call(p, 'patch', `/projects/${key}/tickets/${seq}`, { title: '直せないはず' }, { 'If-Match': '"1"' }),
  },
  {
    name: 'チケット詳細の［このチケットを削除］', perms: ['ticket.delete'], catalog: 'ticket: ticket.delete',
    url: () => `/p/${key}/tickets/${seq}`,
    ui: async (p) => {
      await p.getByRole('button', { name: `${key}-${seq} の操作メニュー` }).click()
      const item = p.getByRole('menuitem', { name: /このチケットを削除/ })
      await expect(item).toBeVisible()
      const s = await enabled(item)
      await p.keyboard.press('Escape')
      return s
    },
    api: (p) => call(p, 'delete', `/projects/${key}/tickets/${seq}`),
  },
  {
    name: 'チケット詳細のコメント欄', perms: ['comment.create'], catalog: 'comment: comment.create',
    url: () => `/p/${key}/tickets/${seq}`,
    ui: async (p) => {
      await expect(p.locator('.split-secondary .title-view')).toBeVisible()
      await p.waitForLoadState('networkidle')
      // 書く欄（`.tc-composer`）は comment.create を持つ人にだけ出す（TicketComments.vue）
      return enabled(p.locator('.split-secondary .tc-composer textarea, .split-secondary .tc-composer [contenteditable="true"]'))
    },
    api: (p) => call(p, 'post', `/projects/${key}/tickets/${seq}/comments`, { body_md: '書けないはず' }),
  },
  {
    name: 'ガントの入口', perms: ['plan.view'], catalog: 'view: plan.view',
    url: () => `/p/${key}/gantt`,
    ui: (p) => routeState(p, p.getByRole('heading', { level: 1, name: 'ガント' })),
    api: (p) => call(p, 'get', `/projects/${key}/tickets?view=gantt`),
  },
  {
    name: 'ガントの帯の編集', perms: ['ticket.edit'], requires: ['plan.view'], catalog: 'ticket: ticket.edit（入口は view: plan.view）',
    url: () => `/p/${key}/gantt`,
    ui: async (p) => {
      if ((await routeState(p, p.getByRole('heading', { level: 1, name: 'ガント' }))) === 'off') return 'off'
      return ganttDragSends(p)
    },
    api: (p) => call(p, 'patch', `/projects/${key}/tickets/${seq}`, { start_at: todayJst() + 86_400_000 }, { 'If-Match': '"1"' }),
  },
  {
    name: '文書の［+ 文書を追加］', perms: ['doc.edit'], catalog: 'doc: doc.edit',
    url: () => `/p/${key}/docs`,
    ui: async (p) => {
      await expect(p.getByRole('link', { name: '出し分けのメモ' }).first()).toBeVisible()
      return enabled(p.getByRole('button', { name: '+ 文書を追加' }))
    },
    api: (p) => call(p, 'post', `/projects/${key}/docs`, { title: '作れないはず', slug: 'nope' }),
  },
  {
    name: '文書の［編集］', perms: ['doc.edit'], catalog: 'doc: doc.edit',
    url: () => `/p/${key}/docs/gating-note`,
    ui: async (p) => {
      await expect(p.getByText('出し分けのメモの本文')).toBeVisible()
      return enabled(p.getByRole('button', { name: '編集', exact: true }))
    },
    api: (p) => call(p, 'patch', `/projects/${key}/docs/gating-note`, { body_md: '直せないはず' }, { 'If-Match': '"1"' }),
  },
  {
    name: 'プロジェクト設定の入口', perms: ['project.edit', 'project.planning.manage', 'project.membership.manage', 'role.manage'],
    catalog: 'project: project.edit / project.planning.manage / project.membership.manage、admin: role.manage',
    url: () => `/p/${key}/settings`,
    ui: (p) => routeState(p, p.getByRole('heading', { level: 2, name: '基本情報' })),
    api: (p) => call(p, 'get', `/projects/${key}/role-table`),
  },
  {
    name: 'プロジェクト設定の基本情報', perms: ['project.edit'], catalog: 'project: project.edit',
    url: () => `/p/${key}/settings`,
    ui: async (p) => {
      if ((await routeState(p, p.getByRole('heading', { level: 2, name: '基本情報' }))) === 'off') return 'off'
      return enabled(p.locator('input[name="name"]'))
    },
    api: (p) => call(p, 'patch', `/projects/${key}`, { name: '直せないはず' }, { 'If-Match': '"1"' }),
  },
  {
    name: 'プロジェクト設定の［+ メンバーを追加］', perms: ['project.membership.manage'], catalog: 'project: project.membership.manage',
    url: () => `/p/${key}/settings`,
    ui: async (p) => {
      if ((await routeState(p, p.getByRole('heading', { level: 2, name: '基本情報' }))) === 'off') return 'off'
      await p.getByRole('tab', { name: 'メンバー', exact: true }).click()
      return enabled(p.getByRole('button', { name: '+ メンバーを追加', exact: true }))
    },
    api: (p) => call(p, 'put', `/projects/${key}/members/${members[0]!.id}`, { roles: ['project_viewer'] }),
  },
  {
    name: 'エージェント設定の入口', perms: ['agent.setup'], catalog: 'agent: agent.setup',
    url: () => `/p/${key}/settings/agents`,
    ui: (p) => routeState(p, p.getByRole('heading', { level: 1 }).filter({ hasText: /エージェント/ })),
    api: (p) => call(p, 'get', `/projects/${key}/agent-setup?clients=claude_code`),
  },
  {
    name: '進捗分析の入口', perms: ['analytics.view'], catalog: 'view: analytics.view',
    url: () => `/p/${key}/insights`,
    ui: (p) => routeState(p, p.getByRole('heading', { level: 1, name: '進捗分析' })),
    api: (p) => call(p, 'get', `/projects/${key}/agent-usage`),
  },
]

/** 帯の中ほどを1日ぶん横へ動かし、更新の要求が出たら on（`gantt-edit.spec.ts` の barOf と同じ読み方） */
async function ganttDragSends(p: Page): Promise<State> {
  await expect(p.locator('.gantt-svg rect.b').first()).toBeAttached()
  const b = await p.evaluate((id) => {
    const svg = document.querySelector('.gantt-svg') as SVGSVGElement
    const r = svg.getBoundingClientRect()
    const lbl = [...svg.querySelectorAll('text.lbl')].find((t) => t.querySelector('.lid')?.textContent === id)!
    const cy = Number(lbl.getAttribute('y')) - 3.5
    const bar = [...svg.querySelectorAll('g.bar:not(.ghost g) rect.b')].find((x) => Math.abs(Number(x.getAttribute('y')) + 6 - cy) < 0.6)!
    const x = Number(bar.getAttribute('x'))
    return { x: r.left + x + Number(bar.getAttribute('width')) / 2, y: r.top + cy }
  }, `${key}-${seq}`)
  let sent = false
  const watch = (r: { method(): string; url(): string }) => { if (r.method() === 'PATCH' && r.url().endsWith(`/tickets/${seq}`)) sent = true }
  p.on('request', watch)
  await p.mouse.move(b.x, b.y)
  await p.mouse.down()
  await p.mouse.move(b.x + 30, b.y, { steps: 4 })
  await p.mouse.move(b.x + 53, b.y, { steps: 4 })
  await p.mouse.up()
  await p.waitForTimeout(800)
  p.off('request', watch)
  return sent ? 'on' : 'off'
}

/** 行の権限そのものを持つか（API の口はこれで決まる） */
const holds = (m: Member, g: Gate) => g.perms.some((x) => m.perms.has(x))
/** 画面で要素が出るはずか（入口の権限も要る） */
const has = (m: Member, g: Gate) => holds(m, g) && (g.requires ?? []).every((x) => m.perms.has(x))

test('表の各行に、権限を持つ人と持たない人が両方いる', () => {
  for (const g of GATES) {
    const sides = members.map((m) => has(m, g))
    // API の 403 を確かめる人（行の権限そのものを持たない人）も、少なくとも1人いる
    expect(members.some((m) => !holds(m, g)), `${g.name} の API を拒まれる人`).toBe(true)
    expect(sides, `${g.name}（${g.perms.join(' / ')}）`).toContain(true)
    expect(sides, `${g.name}（${g.perms.join(' / ')}）`).toContain(false)
  }
})

for (const g of GATES) {
  test(`${g.name}：持つ人には出て押せ、持たない人には出ず、API を直に叩くと 403`, async () => {
    test.setTimeout(120_000)
    const seen: string[] = []
    for (const m of members) {
      await m.page.goto(g.url())
      const want: State = has(m, g) ? 'on' : 'off'
      const got = await g.ui(m.page)
      seen.push(`${m.role}:${got}`)
      expect(got, `${g.name} を ${m.role}（${[...m.perms].filter((x) => g.perms.includes(x)).join(',') || '権限なし'}）で開いた`).toBe(want)
      // 入口で止まっただけの人（行の権限は持つ）は、API を叩けば通ってしまうので当てない。入口の行で見る
      if (!holds(m, g)) {
        const r = await g.api(m.page)
        expect(r.status(), `${m.role} が直に叩いた：${await r.text()}`).toBe(403)
      }
    }
    test.info().annotations.push({ type: 'seen', description: seen.join(' ') })
  })
}

test('開いたまま権限を外されてから保存すると、403 の文言を出し、画面は壊れない', async () => {
  const member = members.find((m) => m.role === 'project_member')!
  const p = member.page
  await p.goto(`/p/${key}/tickets/${seq}`)
  const title = p.locator('.split-secondary .title-view')
  await expect(title).toBeEnabled()
  // 開いている間に、閲覧者へ下げる（画面の /me はまだ前の権限のまま）
  const put = await call(admin, 'put', `/projects/${key}/members/${member.id}`, { roles: ['project_viewer'] })
  expect(put.ok(), await put.text()).toBe(true)
  try {
    await title.click()
    const input = p.locator('.split-secondary').getByRole('textbox', { name: 'タイトル' })
    await input.fill('外された後の題名')
    const sent = p.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/tickets/${seq}`))
    await input.press('Enter')
    expect((await sent).status()).toBe(403)
    await expect(p.locator('.split-secondary').getByText('この操作を行う権限がありません')).toBeVisible()
    // 画面は残る：見出しと一覧は出たまま、ログインや 404 へ飛ばない
    await expect(p).toHaveURL(new RegExp(`/p/${key}/tickets/${seq}$`))
    await expect(p.getByRole('link', { name: '権限を確かめる仕事' }).first()).toBeVisible()
    const t = (await (await call(admin, 'get', `/projects/${key}/tickets/${seq}`)).json()) as { title: string }
    expect(t.title).not.toBe('外された後の題名')
  } finally {
    await call(admin, 'put', `/projects/${key}/members/${member.id}`, { roles: ['project_member'] })
  }
})
