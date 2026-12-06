import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * チケットの削除は部分木ごと消える。確認ダイアログは配下の件数を出し、配下があれば ID の入力を求める
 * （GuiDesign.md 6.3、ApiDesign.md 9.5.3。pb-333）。
 *
 * - 配下（子・孫）の件数は、確認を開くときに `?parent=<seq>&retired=true` の total から数える
 * - 配下が1件以上なら、ID と完全に一致するまで「削除する」を押せない
 * - 配下が無ければ、ID の入力を求めずに押せる
 * - 数えられなかったら、件数の代わりに「配下も一緒に削除されます」と出して ID を求める
 * - キャンセルでは何も送らない
 *
 * API はすべてモックする。題名は多バイト文字で書く。
 */

const NOW = Date.UTC(2026, 10, 25, 3, 0)

const statuses = [
  { key: 'todo', name: '未着手', category: 'todo', sort_order: 1 },
  { key: 'done', name: '完了', category: 'done', sort_order: 2 },
]

function tk(seq: number, type: string, title: string, parent: number | null = null) {
  return {
    id: `01K0000000000000000000${String(seq).padStart(4, '0')}`, seq, type, title, status: statuses[0],
    priority: null, assignee: null, reporter: null, working_agent: null, parent_seq: parent, has_children: false,
    sort_key: `0|${String(seq).padStart(6, '0')}:`, staged_at: null, tags: [], sprint: null,
    estimate_point: null, estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null,
    start_at: null, due_at: null, all_day: true, closed_at: null, version: 1, created_at: NOW, updated_at: NOW,
  }
}

// 710 親 ─ 711 子 ─ 712 孫。720 は配下を持たない
const tickets = [
  tk(710, 'story', '消える親の仕事'),
  tk(711, 'task', '一緒に消える子', 710),
  tk(712, 'task', '一緒に消える孫', 711),
  tk(720, 'task', '配下の無い仕事'),
]
const brief = (seq: number) => {
  const t = tickets.find((x) => x.seq === seq)!
  return { seq, title: t.title, type: t.type, status: t.status, assignee: null }
}

/** 自分と全子孫の seq（API の parent と同じ） */
function subtree(root: number): number[] {
  const out = [root]
  for (let i = 0; i < out.length; i++) out.push(...tickets.filter((t) => t.parent_seq === out[i]).map((t) => t.seq))
  return out
}

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

interface State {
  deleted: number[]
  counts: string[]
}

async function mockApi(page: Page, o: { countFails?: boolean } = {}): Promise<State> {
  const state: State = { deleted: [], counts: [] }
  await page.clock.install({ time: NOW })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証 七郎', email: 'e2e@example.com', system_role: 'pb_administrator', locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [],
        projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit', 'ticket.create', 'ticket.delete'] }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') return reply(route, { key: 'demo', name: 'Demo', timezone: 'Asia/Tokyo', members: [], workflow: { statuses }, settings: {}, version: 1 })
    if (path === '/api/v1/projects/demo/tags') return reply(route, { items: [] })
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: 0 })
    if (path === '/api/v1/projects/demo/tickets') {
      const parent = url.searchParams.get('parent')
      if (parent !== null) {
        // 確認ダイアログの数え方（6.3）。どの条件で数えたかを残す
        state.counts.push(url.search)
        if (o.countFails) return reply(route, { error: { code: 'internal_error', message: '数えられません' } }, 500)
        const items = tickets.filter((t) => subtree(Number(parent)).includes(t.seq))
        return reply(route, { items: items.slice(0, 1), links: [], total: items.length, page: 1, per_page: 1, total_pages: items.length })
      }
      return reply(route, { items: tickets, links: [], total: tickets.length, page: 1, per_page: 200, total_pages: 1 })
    }
    const one = /^\/api\/v1\/projects\/demo\/tickets\/(\d+)$/.exec(path)
    if (one) {
      const seq = Number(one[1])
      if (req.method() === 'DELETE') {
        state.deleted.push(seq)
        return route.fulfill({ status: 204, body: '' })
      }
      const t = tickets.find((x) => x.seq === seq)
      if (!t) return reply(route, {}, 404)
      const parent = t.parent_seq === null ? null : brief(t.parent_seq)
      const children = tickets.filter((x) => x.parent_seq === t.seq).map((x) => brief(x.seq))
      return reply(route, { ...t, body_md: '', parent, epic: null, children, dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {} })
    }
    if (path.endsWith('/calendar/days')) return reply(route, { days: [] })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  return state
}

const detail = (page: Page) => page.locator('.split-secondary')
const dialog = (page: Page) => page.getByRole('dialog', { name: 'チケットを削除しますか？' })

async function openDelete(page: Page, seq: number, title: string) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/p/demo/tickets/${seq}?from=search`)
  await expect(detail(page).getByText(title).first()).toBeVisible()
  await detail(page).getByRole('button', { name: `demo-${seq} の操作メニュー` }).click()
  await page.getByRole('menuitem', { name: 'このチケットを削除' }).click()
  await expect(dialog(page)).toBeVisible()
}

test('配下があれば件数を出し、ID と一致するまで削除できない', async ({ page }, info) => {
  const state = await mockApi(page)
  await openDelete(page, 710, '消える親の仕事')
  const d = dialog(page)
  // 子と孫の2件（自分を除く）。棚に戻ったものも数える
  await expect(d.getByTestId('delete-descendants')).toContainText('配下のチケット 2件')
  expect(state.counts).toHaveLength(1)
  const q = new URLSearchParams(state.counts[0])
  expect(q.get('parent')).toBe('710')
  expect(q.get('retired')).toBe('true')

  const button = d.getByRole('button', { name: '削除する' })
  const input = d.getByRole('textbox')
  await expect(button).toBeDisabled()
  await input.fill('demo-71')
  await expect(button).toBeDisabled()
  await input.fill(' demo-710 ')
  await expect(button).toBeEnabled()
  await d.screenshot({ path: info.outputPath('delete-subtree.png') })
  await button.click()
  await expect(d).toBeHidden()
  expect(state.deleted).toEqual([710])
})

test('配下が無ければ ID を求めず、そのまま削除できる', async ({ page }) => {
  const state = await mockApi(page)
  await openDelete(page, 720, '配下の無い仕事')
  const d = dialog(page)
  await expect(d.getByRole('textbox')).toHaveCount(0)
  await expect(d.getByTestId('delete-descendants')).toHaveCount(0)
  // 子が無ければ数えに行かない（孫も居ない）
  expect(state.counts).toEqual([])
  await d.getByRole('button', { name: '削除する' }).click()
  await expect(d).toBeHidden()
  expect(state.deleted).toEqual([720])
})

test('数えられなかったら、件数の代わりに「配下も一緒に」と出して ID を求める', async ({ page }) => {
  const state = await mockApi(page, { countFails: true })
  await openDelete(page, 711, '一緒に消える子')
  const d = dialog(page)
  await expect(d.getByTestId('delete-descendants')).toContainText('配下のチケット（子・孫…）も一緒に削除されます')
  const button = d.getByRole('button', { name: '削除する' })
  await expect(button).toBeDisabled()
  await d.getByRole('textbox').fill('demo-711')
  await expect(button).toBeEnabled()
  // キャンセルでは何も送らない
  await d.getByRole('button', { name: 'キャンセル' }).click()
  await expect(d).toBeHidden()
  expect(state.deleted).toEqual([])
})
