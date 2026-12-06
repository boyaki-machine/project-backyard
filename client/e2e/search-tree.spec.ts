import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * チケット検索のツリー表示（GuiDesign.md 5.13「ツリー表示」。pb-362）。
 *
 * - 既定は平らな表。スイッチを入れたときだけ字下げと開閉を出す
 * - エピックも根として行に出て、配下がその下に並ぶ
 * - 親が条件で落ちた子は根に並ぶ（ApiDesign.md 9.2.4。補完しない）
 * - 並べ替えは兄弟の中で効く（サーバの順のまま組む）
 * - オン・オフと開閉はブラウザに残り、[解除] でも戻らず、切り替えで一覧を取り直さない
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

function tk(seq: number, type: string, title: string, parent: number | null = null) {
  return {
    id: `01K0000000000000000000${String(seq).padStart(4, '0')}`, seq, type, title, status: statuses[0],
    priority: null, assignee: null, reporter: null, working_agent: null, parent_seq: parent, has_children: false,
    sort_key: `0|${String(seq).padStart(6, '0')}:`, staged_at: null, tags: [], sprint: null,
    estimate_point: null, estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null,
    start_at: null, due_at: null, all_day: true, closed_at: null, version: 1, created_at: D(9, 1), updated_at: D(9, 1),
  }
}

// 800 エピック ─ 810 親 ─ 811 子 ─ 812 孫。820 は親を持たない。830 は 810 の2人目の子
const tickets = [
  tk(800, 'epic', '検索の柱'),
  tk(810, 'story', '検索の親', 800),
  tk(811, 'task', '検索の子', 810),
  tk(812, 'task', '検索の孫', 811),
  tk(820, 'task', '検索のひとり'),
  tk(830, 'task', '検索の弟', 810),
]

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

/** 一覧の取得の回数（エピックの語彙は除く）。切り替えで取り直していないかを見る */
let listFetches = 0

async function mockApi(page: Page) {
  listFetches = 0
  await page.clock.install({ time: NOW })
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証 五郎', email: 'e2e@example.com', system_role: 'pb_administrator', locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [],
        projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit'] }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') return reply(route, { key: 'demo', name: 'Demo', timezone: 'Asia/Tokyo', members: [], workflow: { statuses }, settings: {}, version: 1 })
    if (path === '/api/v1/projects/demo/tickets') {
      const types = (url.searchParams.get('type') ?? '').split(',').filter((v) => v !== '')
      if (types.length === 1 && types[0] === 'epic' && url.searchParams.get('sort') === null) {
        const items = tickets.filter((t) => t.type === 'epic')
        return reply(route, { items, links: [], total: items.length, page: 1, per_page: 200, total_pages: 1 })
      }
      listFetches++
      // サーバと同じく、選んだ列の順で返す（ここでは番号だけ）
      const dir = url.searchParams.get('order') === 'asc' ? 1 : -1
      const items = tickets
        .filter((t) => types.length === 0 || types.includes(t.type))
        .sort((a, b) => (a.seq - b.seq) * dir)
      return reply(route, { items, links: [], total: items.length, page: 1, per_page: 200, total_pages: 1 })
    }
    if (path === '/api/v1/projects/demo/tags') return reply(route, { items: [] })
    if (path.endsWith('/calendar/days')) return reply(route, { days: [] })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
}

const rows = (page: Page) => page.locator('.search-ticket-row')
const treeSwitch = (page: Page) => page.getByRole('switch', { name: 'ツリー表示' })

/** 行の並びを `seq:字下げ` で読む。字下げは `└` の左の余白から段数へ戻す */
async function shape(page: Page): Promise<string[]> {
  return rows(page).evaluateAll((trs) =>
    trs.map((tr) => {
      const seq = tr.querySelector('.search-seq')?.textContent?.trim().replace('demo-', '') ?? '?'
      const line = tr.querySelector<HTMLElement>('.search-title-line')
      const pad = line ? parseFloat(line.style.paddingLeft || '0') : 0
      return `${seq}:${pad / 20}`
    }),
  )
}

async function open(page: Page, query = '', count = tickets.length) {
  await mockApi(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/p/demo/search${query}`)
  await expect(page.getByRole('heading', { level: 1, name: 'チケット検索' })).toBeVisible()
  await expect(rows(page)).toHaveCount(count)
}

test('既定は平らな表で、字下げも開閉も出さない', async ({ page }) => {
  await open(page)
  await expect(treeSwitch(page)).toHaveAttribute('aria-checked', 'false')
  expect(await shape(page)).toEqual(['830:0', '820:0', '812:0', '811:0', '810:0', '800:0'])
  await expect(page.locator('.search-tree-toggle')).toHaveCount(0)
  await expect(page.locator('.search-branch')).toHaveCount(0)
})

test('スイッチを入れると、エピックを根に親子で並び、兄弟は列の順のまま。取り直さない', async ({ page }) => {
  await open(page)
  const before = listFetches
  await treeSwitch(page).click()
  await expect(treeSwitch(page)).toHaveAttribute('aria-checked', 'true')
  // 番号の降順：根は 820 → 800。810 の子は 830 → 811
  expect(await shape(page)).toEqual(['820:0', '800:0', '810:1', '830:2', '811:2', '812:3'])
  await expect(page.locator('.search-branch')).toHaveCount(4)
  expect(listFetches).toBe(before)

  // 昇順にすると兄弟の中だけ入れ替わる
  await page.getByRole('button', { name: /^ID/ }).click()
  await expect(page).toHaveURL(/order=asc/)
  await expect.poll(() => shape(page)).toEqual(['800:0', '810:1', '811:2', '812:3', '830:2', '820:0'])
})

test('親が条件で落ちた子は根に並ぶ', async ({ page }) => {
  await open(page, '?type=task', 4)
  await treeSwitch(page).click()
  // 810（ストーリー）が落ちたので 830 と 811 は根。812 は 811 の下に残る
  await expect.poll(() => shape(page)).toEqual(['830:0', '820:0', '811:0', '812:1'])
})

test('畳むと配下が隠れ、オン・オフと開閉は再読み込みと [解除] の後も残る', async ({ page }) => {
  await open(page, '?type=epic,story,task')
  await treeSwitch(page).click()
  await page.getByRole('button', { name: '検索の柱 の配下を開閉する' }).click()
  await expect.poll(() => shape(page)).toEqual(['820:0', '800:0'])
  await expect(page.getByRole('button', { name: '検索の柱 の配下を開閉する' })).toHaveAttribute('aria-expanded', 'false')

  await page.reload()
  await expect(treeSwitch(page)).toHaveAttribute('aria-checked', 'true')
  await expect.poll(() => shape(page)).toEqual(['820:0', '800:0'])

  await page.getByRole('button', { name: '解除' }).click()
  await expect(page).toHaveURL(/\/p\/demo\/search$/)
  await expect(treeSwitch(page)).toHaveAttribute('aria-checked', 'true')

  // 開き直して、オフに戻せば平らに戻る
  await page.getByRole('button', { name: '検索の柱 の配下を開閉する' }).click()
  await expect(rows(page)).toHaveCount(tickets.length)
  await treeSwitch(page).click()
  expect(await shape(page)).toEqual(['830:0', '820:0', '812:0', '811:0', '810:0', '800:0'])
})

test('詳細を開いて縮んだ一覧でも、スイッチと字下げが残る', async ({ page }) => {
  await open(page)
  await treeSwitch(page).click()
  await rows(page).filter({ hasText: '検索の孫' }).locator('.search-seq').click()
  await expect(page).toHaveURL(/\/p\/demo\/tickets\/812\?from=search/)
  await expect(treeSwitch(page)).toBeVisible()
  expect(await shape(page)).toEqual(['820:0', '800:0', '810:1', '830:2', '811:2', '812:3'])
})
