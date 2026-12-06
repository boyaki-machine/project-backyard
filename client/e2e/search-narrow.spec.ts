import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * チケット検索の一覧は、狭い窓でもタイトルが読める幅で出る（GuiDesign.md 5.13「狭い窓」。pb-373）。
 *
 * - 一覧の幅が 900px 未満：優先と期限を落とす
 * - 一覧の幅が 600px 未満：担当と完了日も落とし、ID・タイトル・状態の3列にする
 *
 * API はすべてモックする。題名は多バイト文字で書く。
 */

const statuses = [
  { key: 'todo', name: '未着手', category: 'todo', sort_order: 1 },
  { key: 'done', name: '完了', category: 'done', sort_order: 2 },
]

const member = { id: '01K00000000000000000000001', kind: 'user', display_name: '検証 五郎' }

function tk(seq: number, title: string) {
  return {
    id: `01K0000000000000000000${String(seq).padStart(4, '0')}`, seq, type: 'task', title, status: statuses[0],
    priority: 'high', assignee: member, reporter: null, working_agent: null, parent_seq: null, has_children: false,
    sort_key: `0|${String(seq).padStart(6, '0')}:`, staged_at: null, tags: [], sprint: null,
    estimate_point: null, estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null,
    start_at: null, due_at: null, all_day: true, closed_at: null, version: 1, created_at: 1, updated_at: 1,
  }
}

const tickets = [
  tk(373, 'チケット検索の一覧で、幅の狭い窓でもタイトルが読めるようにする'),
  tk(374, '短い題名'),
]

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: member.id, kind: 'user', display_name: member.display_name, email: 'e2e@example.com', system_role: 'pb_administrator', locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [],
        projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit'] }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') return reply(route, { key: 'demo', name: 'Demo', timezone: 'Asia/Tokyo', members: [], workflow: { statuses }, settings: {}, version: 1 })
    if (path === '/api/v1/projects/demo/tickets') return reply(route, { items: tickets, links: [], total: tickets.length, page: 1, per_page: 200, total_pages: 1 })
    if (path === '/api/v1/projects/demo/tags') return reply(route, { items: [] })
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: 0 })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
}

/** 見えている列の見出しの class と、タイトルの文字が実際に使える幅 */
async function measure(page: Page) {
  const columns = await page.locator('.search-table thead th').evaluateAll((ths) =>
    ths.filter((th) => getComputedStyle(th).display !== 'none').map((th) => th.className.split(' ')[0] || 'title'),
  )
  // **見えている幅**で測る。題名の span は `min-width: 6em` でセルからはみ出せるので、span の幅だけでは
  // セルが幅0でも 84px と出る。span とセル（余白を除く）の重なりを取る
  const titleWidth = await page.locator('.search-ticket-row').first().locator('.search-title').evaluate((el) => {
    const cell = el.closest('td') as HTMLElement
    const span = el.getBoundingClientRect()
    const box = cell.getBoundingClientRect()
    const style = getComputedStyle(cell)
    const left = Math.max(span.left, box.left + parseFloat(style.paddingLeft))
    const right = Math.min(span.right, box.right - parseFloat(style.paddingRight))
    return Math.max(0, right - left)
  })
  return { columns, titleWidth }
}

// 一覧の幅（窓からメニューと余白を引いたもの）が 600px・900px の境をまたぐ窓を選ぶ
const cases = [
  { width: 390, hidden: ['search-assignee-col', 'search-closed-col', 'search-priority-col', 'search-due-col'] },
  { width: 600, hidden: ['search-assignee-col', 'search-closed-col', 'search-priority-col', 'search-due-col'] },
  { width: 900, hidden: ['search-priority-col', 'search-due-col'] },
  { width: 1280, hidden: [] as string[] },
]

for (const { width, hidden } of cases) {
  test(`幅 ${width}px でもタイトルが読める幅で出る`, async ({ page }, info) => {
    await mockApi(page)
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/p/demo/search')
    await expect(page.locator('.search-ticket-row')).toHaveCount(tickets.length)
    const { columns, titleWidth } = await measure(page)
    await page.screenshot({ path: info.outputPath(`search-${width}.png`), fullPage: true })
    info.annotations.push({ type: 'measure', description: `${width}px: ${columns.join(',')} title=${titleWidth}` })
    for (const col of hidden) expect(columns, `${col} を落とす`).not.toContain(col)
    expect(columns).toContain('search-id-col')
    expect(columns).toContain('search-status-col')
    // 全角で8文字（14px）を下回らない
    expect(titleWidth).toBeGreaterThanOrEqual(112)
  })
}

/**
 * 条件の領域も、狭い窓で潰れない（5.13「狭い窓」。pb-383）。
 *
 * 1行目の5欄（エピック・タグ・状態・種別・担当）は基準の幅を持って折り返す。
 * 基準が 0 だと折り返さずに潰れ、390px でエピックの欄が幅0になり「タグ」のラベルと重なった。
 */
for (const width of [390, 600, 1280]) {
  test(`幅 ${width}px で条件のラベルと選択中の値が重ならずに読める`, async ({ page }, info) => {
    await mockApi(page)
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/p/demo/search')
    await expect(page.locator('.search-ticket-row')).toHaveCount(tickets.length)
    const boxes = await page.locator('.search-conditions .search-filter').evaluateAll((filters) =>
      filters.flatMap((f, i) => {
        const label = f.querySelector('.search-filter-label') as HTMLElement
        const value = f.querySelector('.trigger-label, .multi-select-trigger-label, input') as HTMLElement
        return [label, value].map((el, k) => {
          const r = el.getBoundingClientRect()
          return {
            name: `${i}:${label.textContent?.trim()}:${k === 0 ? 'label' : 'value'}`,
            left: r.left, right: r.right, top: r.top, bottom: r.bottom,
            // 値の文字が欄の中で切れていない（省略記号になっていない）か。入力欄は値が空なので見ない
            clipped: el.tagName !== 'INPUT' && el.scrollWidth > el.clientWidth + 1,
          }
        })
      }),
    )
    await page.locator('.search-conditions').screenshot({ path: info.outputPath(`conditions-${width}.png`) })
    // 1行目の5欄と、2行目のキーワード・番号・着手日・完了日がそろって数えられている
    expect(boxes.length).toBeGreaterThanOrEqual(18)
    for (const b of boxes) {
      expect(b.right - b.left, `${b.name} に幅がある`).toBeGreaterThan(20)
      expect(b.clipped, `${b.name} の文字が切れない`).toBe(false)
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j]
        const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
        expect(overlap, `${a.name} と ${b.name} が重ならない`).toBe(false)
      }
    }
  })
}
