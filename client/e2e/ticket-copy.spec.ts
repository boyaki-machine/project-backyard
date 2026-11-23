import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * このチケットをもとに新規チケットを作成する（GuiDesign.md 5.5「もとにして作る」。pb-368）。
 *
 * - `[⋯]` の項目から、タイトル・説明・エピック・タグを初期値に入れたモーダルが開く
 * - 親チケット・担当などは引き継がない。エピックは親を辿った祖先（`epic`）
 * - 作るのは [作成] を押したときだけ。キャンセルでは何も送らない
 * - 作ったら詳細が新しいチケットへ切り替わり、一覧の条件（from=search）が残る
 * - エピックでは項目ごと出さない
 *
 * API はすべてモックする。題名は多バイト文字で書く。
 */

const JST = 9 * 3600_000
const D = (m: number, d: number) => Date.UTC(2026, m - 1, d) - JST
const NOW = Date.UTC(2026, 10, 4, 13, 10)

const statuses = [
  { key: 'todo', name: '未着手', category: 'todo', sort_order: 1 },
  { key: 'done', name: '完了', category: 'done', sort_order: 2 },
]
const tagDefs = [
  { id: '01K000000000000000000TAG01', name: '設計', sort_order: 1 },
  { id: '01K000000000000000000TAG02', name: '画面', sort_order: 2 },
  { id: '01K000000000000000000TAG03', name: '試験', sort_order: 3 },
]

function tk(seq: number, type: string, title: string, parent: number | null = null, tags: typeof tagDefs = []) {
  return {
    id: `01K0000000000000000000${String(seq).padStart(4, '0')}`, seq, type, title, status: statuses[0],
    priority: 'high', assignee: null, reporter: null, working_agent: null, parent_seq: parent, has_children: false,
    sort_key: `0|${String(seq).padStart(6, '0')}:`, staged_at: null, tags, sprint: null,
    estimate_point: 3, estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null,
    start_at: null, due_at: null, all_day: true, closed_at: null, version: 1, created_at: D(9, 1), updated_at: D(9, 1),
  }
}

// 900 エピック ─ 910 親 ─ 911 写す元（タグ2つ）。912 は説明が空
const tickets = [
  tk(900, 'epic', '写しの柱'),
  tk(910, 'story', '写しの親', 900),
  tk(911, 'task', '画面の文言をそろえる', 910, [tagDefs[0], tagDefs[2]]),
  tk(912, 'task', '説明のない仕事'),
]
const bodies: Record<number, string> = {
  900: '# 柱\n',
  910: '',
  911: '# 概要\n日本語の文言を、画面ごとにそろえる。\n',
  912: '',
}
const brief = (seq: number) => {
  const t = tickets.find((x) => x.seq === seq)!
  return { seq, title: t.title, type: t.type, status: t.status, assignee: null }
}

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

/** 送られた作成要求。キャンセルで何も送らないことも見る */
let created: Record<string, unknown>[] = []
/** 一覧の取得の回数（作ったあとに取り直すかを見る） */
let listFetches = 0

async function mockApi(page: Page) {
  created = []
  listFetches = 0
  await page.clock.install({ time: NOW })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証 六郎', email: 'e2e@example.com', system_role: 'pb_administrator', locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [],
        projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit', 'ticket.create'] }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') return reply(route, { key: 'demo', name: 'Demo', timezone: 'Asia/Tokyo', members: [], workflow: { statuses }, settings: {}, version: 1 })
    if (path === '/api/v1/projects/demo/tags') return reply(route, { items: tagDefs })
    if (path === '/api/v1/projects/demo/tickets' && req.method() === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>
      created.push(body)
      const made = { ...tk(950, String(body.type), String(body.title), (body.parent_seq as number) ?? null), body_md: body.body_md ?? '' }
      tickets.push(made)
      bodies[950] = String(body.body_md ?? '')
      return reply(route, { ...made, parent: null, epic: null, children: [], dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {} }, 201)
    }
    if (path === '/api/v1/projects/demo/tickets') {
      const onlyEpic = url.searchParams.get('type') === 'epic' && url.searchParams.get('sort') === null
      if (!onlyEpic) listFetches++
      const items = onlyEpic ? tickets.filter((t) => t.type === 'epic') : tickets
      return reply(route, { items, links: [], total: items.length, page: 1, per_page: 200, total_pages: 1 })
    }
    const one = /^\/api\/v1\/projects\/demo\/tickets\/(\d+)$/.exec(path)
    if (one) {
      const t = tickets.find((x) => x.seq === Number(one[1]))
      if (!t) return reply(route, {}, 404)
      const parent = t.parent_seq === null ? null : brief(t.parent_seq)
      const epic = t.seq === 910 || t.seq === 911 ? brief(900) : null
      const children = tickets.filter((x) => x.parent_seq === t.seq).map((x) => brief(x.seq))
      return reply(route, { ...t, body_md: bodies[t.seq] ?? '', parent, epic, children, dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {} })
    }
    if (path.endsWith('/calendar/days')) return reply(route, { days: [] })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
}

const detail = (page: Page) => page.locator('.split-secondary')
const modal = (page: Page) => page.getByRole('dialog', { name: '新規チケット' })
const COPY = 'このチケットをもとに新規チケットを作成する'

async function openDetail(page: Page, seq: number, title: string) {
  await mockApi(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/p/demo/tickets/${seq}?from=search&q=%E5%86%99`)
  await expect(detail(page).getByText(title).first()).toBeVisible()
}

async function openMenu(page: Page, seq: number) {
  await detail(page).getByRole('button', { name: `demo-${seq} の操作メニュー` }).click()
}

test('タイトル・説明・エピック・タグを引き継いでモーダルが開き、親や担当は引き継がない', async ({ page }) => {
  await openDetail(page, 911, '画面の文言をそろえる')
  await openMenu(page, 911)
  await page.getByRole('menuitem', { name: COPY }).click()

  const m = modal(page)
  await expect(m).toBeVisible()
  await expect(m.getByRole('textbox', { name: /^タイトル/ })).toHaveValue('画面の文言をそろえる')
  await expect(m.getByRole('textbox', { name: '説明', exact: true })).toHaveValue(bodies[911])
  await expect(m.getByLabel('エピック')).toHaveValue('900')
  await expect(m.getByLabel('親チケット')).toHaveValue('')
  await expect(m.getByRole('checkbox', { name: '設計' })).toBeChecked()
  await expect(m.getByRole('checkbox', { name: '試験' })).toBeChecked()
  await expect(m.getByRole('checkbox', { name: '画面' })).not.toBeChecked()
  // 引き継がない欄は 5.4.3 の既定のまま
  await expect(m.getByLabel('種別')).toHaveValue('task')
  await expect(m.getByLabel('優先度')).toHaveValue('')
  await expect(m.getByLabel('見積（ポイント）')).toHaveValue('')

  // 開いただけでは何も作らない
  await m.getByRole('button', { name: 'キャンセル' }).click()
  await expect(m).toHaveCount(0)
  expect(created).toHaveLength(0)
})

test('[作成] で作り、詳細が新しいチケットへ切り替わり、一覧の条件が残る', async ({ page }) => {
  await openDetail(page, 911, '画面の文言をそろえる')
  const before = listFetches
  await openMenu(page, 911)
  await page.getByRole('menuitem', { name: COPY }).click()
  await modal(page).getByRole('textbox', { name: /^タイトル/ }).fill('画面の文言をそろえる（英語）')
  await modal(page).getByRole('button', { name: '作成' }).click()

  await expect(page).toHaveURL(/\/p\/demo\/tickets\/950\?/)
  const q = new URL(page.url()).searchParams
  expect(q.get('from')).toBe('search')
  expect(q.get('q')).toBe('写')
  await expect(detail(page).getByText('画面の文言をそろえる（英語）').first()).toBeVisible()

  expect(created).toHaveLength(1)
  // エピックは parent_seq で送る（5.4.3「親チケットとエピック」）
  expect(created[0]).toMatchObject({
    type: 'task',
    title: '画面の文言をそろえる（英語）',
    body_md: bodies[911],
    parent_seq: 900,
    tag_ids: [tagDefs[0].id, tagDefs[2].id],
  })
  expect(created[0]).not.toHaveProperty('priority')
  expect(created[0]).not.toHaveProperty('estimate_point')
  await expect.poll(() => listFetches).toBeGreaterThan(before)
})

test('説明が空なら、テンプレートを入れず空のまま写す', async ({ page }) => {
  await openDetail(page, 912, '説明のない仕事')
  await openMenu(page, 912)
  await page.getByRole('menuitem', { name: COPY }).click()
  await expect(modal(page).getByRole('textbox', { name: /^タイトル/ })).toHaveValue('説明のない仕事')
  await expect(modal(page).getByRole('textbox', { name: '説明', exact: true })).toHaveValue('')
})

test('エピックでは項目を出さない', async ({ page }) => {
  await openDetail(page, 900, '写しの柱')
  await openMenu(page, 900)
  await expect(page.getByRole('menuitem', { name: 'このチケットを削除' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: COPY })).toHaveCount(0)
})
