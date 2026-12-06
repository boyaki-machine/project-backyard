import { expect, test, type Page, type Request, type Route } from '@playwright/test'

import { layoutOf, mockSession, shot } from './fixtures'

/**
 * ホーム・プロジェクト一覧・通知・チケット検索のモバイル表示（GuiDesign.md 2.7.5）。6端末に流す。
 *
 * API は手元のモックで、送った要求を控える。端末ごとの違い（タイルの並び・iPad 横の一覧と詳細）は
 * `layoutOf` で画面の大きさから求める。
 */

const KEY = 'demo'
const ME = '01K00000000000000000000000'
const SUZUKI = '01K00000000000000000000SZK'

const STATUSES = [
  { key: 'todo', name: '未着手', category: 'todo' },
  { key: 'in_progress', name: '進行中', category: 'in_progress' },
  { key: 'review', name: 'レビュー中', category: 'review' },
  { key: 'done', name: '完了', category: 'done' },
] as const

const me = { id: ME, kind: 'user', display_name: '検証 花子' }

function ticketOf(seq: number, over: Record<string, unknown> = {}) {
  return {
    id: `T${seq}`, seq, type: 'task', title: `探すチケット${seq}`, status: STATUSES[seq % 4], priority: null,
    assignee: seq % 2 === 0 ? me : null, reporter: null, working_agent: null, parent_seq: null, has_children: false,
    tags: [], sprint: null, staged_at: 1, on_stage: true, sort_key: `0|${seq}:`, estimate_point: null,
    estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null, start_at: null,
    due_at: null, all_day: true, no_overlap: false, start_pinned: false, due_pinned: false, closed_at: null,
    created_at: 0, updated_at: 0, version: 1, ...over,
  }
}

function detailOf(seq: number) {
  return { ...ticketOf(seq), body_md: '', parent: null, epic: null, children: [], dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {}, delegation: null }
}

const list = (items: unknown[]) => ({ items, page: 1, per_page: 50, total: items.length, total_pages: 1 })

interface Backend {
  requests: Request[]
  ticketQueries: () => URLSearchParams[]
}

async function mockApi(page: Page): Promise<Backend> {
  const requests: Request[] = []
  const reply = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const notifications = [
    { id: 'N1', kind: 'ticket.assigned', title: 'pb-12 の担当になりました', body: '鈴木さんが割り当てました', link: `/p/${KEY}/tickets/12`, link_label: 'チケットを開く', project: { key: KEY, name: 'デモの計画' }, source: { kind: 'user', name: '鈴木 一郎' }, created_at: Date.UTC(2026, 10, 27, 1), read_at: null },
    { id: 'N2', kind: 'ticket.commented', title: 'pb-14 にコメント', body: '', link: `/p/${KEY}/tickets/14`, link_label: 'チケットを開く', project: { key: KEY, name: 'デモの計画' }, source: { kind: 'agent', name: 'Claude Code 1' }, created_at: Date.UTC(2026, 10, 26, 1), read_at: Date.UTC(2026, 10, 26, 2) },
  ]

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1', '')
    const method = req.method()
    if (path === '/me' || path === '/me/notifications/unread-count') return route.fallback()
    requests.push(req)

    if (path === '/projects' && method === 'GET') {
      return reply(route, list([
        { id: 'P1', key: KEY, name: 'デモの計画', description: null, status: 'active', ticket_count: 12, closed_count: 5, progress: 0.4, my_roles: [], updated_at: 0 },
        { id: 'P2', key: 'beta', name: '別の計画', description: null, status: 'active', ticket_count: 3, closed_count: 3, progress: 1, my_roles: [], updated_at: 0 },
      ]))
    }
    if (path === '/me/notifications' && method === 'GET') {
      const unread = url.searchParams.get('filter') === 'unread'
      const items = unread ? notifications.filter((n) => n.read_at === null) : notifications
      return reply(route, { items, page: 1, per_page: 50, total: items.length })
    }
    const read = /^\/me\/notifications\/(\w+)$/.exec(path)
    if (read && method === 'PATCH') {
      const n = notifications.find((x) => x.id === read[1])!
      n.read_at = Date.now()
      return reply(route, n)
    }
    if (path === '/me/notifications/read-all') {
      for (const n of notifications) n.read_at ??= Date.now()
      return reply(route, { updated: 1 })
    }
    const project = /^\/projects\/(\w+)(\/.*)?$/.exec(path)
    if (!project) return reply(route, list([]))
    const [, key, rest = ''] = project
    if (rest === '' && method === 'GET') {
      return reply(route, {
        key, name: key === KEY ? 'デモの計画' : '別の計画', timezone: 'Asia/Tokyo', settings: {}, version: 1,
        members: [
          { actor_id: ME, kind: 'user', display_name: me.display_name, roles: ['project_member'] },
          { actor_id: SUZUKI, kind: 'user', display_name: '鈴木 一郎', roles: ['project_member'] },
        ],
        workflow: { statuses: STATUSES.map((s, i) => ({ ...s, sort_order: i })) },
      })
    }
    if (rest === '/stats') {
      return reply(route, {
        onstage: { by_category: { todo: 4, in_progress: 3, review: 2, done: 6 }, total: 15, unknown: 0 },
        by_category: { todo: 4, in_progress: 3, review: 2, done: 6 }, total: 15, open: 9, overdue: 2,
        stale: { count: 1, threshold_days: 14 }, unassigned: 0,
      })
    }
    if (rest.startsWith('/ticket-trends')) {
      const daily = Array.from({ length: 28 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, todo: 10 - Math.floor(i / 4), in_progress: 4, done: i, new_todo: 0, unknown: 0, is_partial: false }))
      return reply(route, { period: '4w', days: 28, timezone: 'Asia/Tokyo', start_date: '2026-11-01', end_date: '2026-11-28', as_of: 0, basis: 'reconstructed_status_for_existing_tickets', latest: daily.at(-1), daily })
    }
    if (rest === '/tickets' && method === 'GET') {
      const p = url.searchParams
      if (p.get('type') === 'epic') return reply(route, list([ticketOf(1, { type: 'epic', title: 'モバイル対応' })]))
      if (p.get('assignee') === 'me' && p.get('per_page') === '1') return reply(route, { items: [], page: 1, per_page: 1, total: key === KEY ? 3 : 0, total_pages: 3 })
      if (p.get('assignee') === 'me') return reply(route, { items: [ticketOf(10), ticketOf(12)], page: 1, per_page: 5, total: 7, total_pages: 2 })
      // 検索：30件（スクロールして戻る確かめに使う）。q があれば当たるものだけ
      const q = p.get('q') ?? ''
      const all = Array.from({ length: 30 }, (_, i) => ticketOf(40 - i))
      const items = q === '' ? all : all.filter((t) => t.title.includes(q) || String(t.seq) === q)
      return reply(route, { items, page: 1, per_page: 200, total: items.length, total_pages: 1 })
    }
    const one = /^\/tickets\/(\d+)(\/[a-z]+)?$/.exec(rest)
    if (one && method === 'GET') {
      if (one[2] === '/transitions') return reply(route, { current: STATUSES[0], items: [] })
      if (one[2] === '/comments') return reply(route, list([]))
      return reply(route, detailOf(Number(one[1])))
    }
    if (rest === '/tags') return reply(route, list([{ id: 'g1', name: 'GUI', color: null, sort_order: 0 }]))
    return reply(route, list([]))
  })
  return {
    requests,
    ticketQueries: () =>
      requests
        .map((r) => new URL(r.url()))
        .filter((u) => u.pathname === `/api/v1/projects/${KEY}/tickets` && u.searchParams.get('retired') === 'true' && u.searchParams.get('type') !== 'epic')
        .map((u) => u.searchParams),
  }
}

async function setup(page: Page, unread = 1): Promise<Backend> {
  await mockSession(page, { unread, projectPermissions: ['ticket.edit', 'ticket.transition', 'ticket.assign', 'comment.create'] })
  return mockApi(page)
}

// ── ホーム ──────────────────────────────────────────────────

test('ホーム：状態別のタイルはスマホで 2×2、タブレットで横に4つ。押すとバックログをその状態で開く', async ({ page }, testInfo) => {
  await setup(page)
  await page.goto(`/p/${KEY}`)
  const tiles = page.getByTestId('home-tile')
  await expect(tiles).toHaveCount(4)
  await expect(tiles.nth(1)).toContainText('3')
  const ys = await tiles.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  // スマホは横に持っても 2×2（幅ではなく端末で決める）
  expect(new Set(ys).size).toBe(layoutOf(page) === 'phone' ? 2 : 1)
  // 要対応は件数だけ（0件の未割当は出さない）
  const attention = page.getByTestId('home-attention')
  await expect(attention).toContainText('14日以上更新なし')
  await expect(attention).toContainText('期限超過')
  await expect(attention.locator('[data-key="unassigned"]')).toHaveCount(0)
  // 自分の担当と、未完了の推移
  await expect(page.getByTestId('home-mine').getByTestId('ticket-card')).toHaveCount(2)
  await expect(page.getByTestId('home-mine-more')).toContainText('7')
  await expect(page.getByTestId('home-trend').locator('polyline')).toHaveCount(2)
  await expect(page.getByTestId('home-trend')).toContainText('今日')
  await shot(page, testInfo, 'home')

  await tiles.nth(1).click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/backlog\\?status_category=in_progress`))
  await expect(page.getByTestId('mobile-backlog')).toBeVisible()
})

// ── プロジェクト一覧 ──────────────────────────────────────────

test('プロジェクト一覧：1枚のカードに自分の未完了と全体の未完了。押すとそのホームへ', async ({ page }, testInfo) => {
  const backend = await setup(page)
  await page.goto('/projects')
  const cards = page.getByTestId('project-card')
  await expect(cards).toHaveCount(2)
  await expect(cards.first().getByTestId('project-counts')).toHaveText('自分の未完了 3件 ・ 全体 7件')
  await expect(cards.last().getByTestId('project-counts')).toHaveText('自分の未完了 0件 ・ 全体 0件')
  // 自分の未完了はプロジェクトごとに1本ずつ数える
  const counts = backend.requests.filter((r) => {
    const u = new URL(r.url())
    return u.pathname.endsWith('/tickets') && u.searchParams.get('assignee') === 'me' && u.searchParams.get('open') === 'true' && u.searchParams.get('per_page') === '1'
  })
  expect(counts).toHaveLength(2)
  await shot(page, testInfo, 'projects')

  await cards.first().click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}$`))
  await expect(page.getByTestId('mobile-dashboard')).toBeVisible()
})

// ── 通知 ───────────────────────────────────────────────────

test('通知：未読は点。押すと既読にしてチケットを開く。「すべて既読」は上部バーの右', async ({ page }, testInfo) => {
  const backend = await setup(page)
  await page.goto('/notifications')
  const rows = page.getByTestId('notification')
  await expect(rows).toHaveCount(2)
  await expect(rows.first().locator('.dot')).toHaveAttribute('aria-label', '未読')
  await expect(rows.last().locator('.dot')).toHaveAttribute('aria-label', '既読')
  const readAll = page.getByTestId('mobile-topbar').getByTestId('notifications-read-all')
  await expect(readAll).toBeEnabled()
  await shot(page, testInfo, 'notifications-list')

  await rows.first().click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/tickets/12`))
  const patch = backend.requests.find((r) => r.method() === 'PATCH' && r.url().endsWith('/me/notifications/N1'))
  expect(patch?.postDataJSON()).toEqual({ read: true })

  await page.goto('/notifications')
  await expect(page.getByTestId('notification').first().locator('.dot')).toHaveAttribute('aria-label', '既読')
})

test('通知：「すべて既読」で全部を既読にする', async ({ page }) => {
  const backend = await setup(page, 1)
  await page.goto('/notifications')
  await expect(page.getByTestId('notification')).toHaveCount(2)
  await page.getByTestId('notifications-read-all').click()
  await expect.poll(() => backend.requests.some((r) => r.url().endsWith('/me/notifications/read-all'))).toBe(true)
  await expect(page.getByTestId('notifications-read-all')).toBeDisabled()
})

// ── チケット検索 ──────────────────────────────────────────────

test('検索：入力欄は上に固定。打つと q で探し、条件のチップはシートで選んで URL に載せる', async ({ page }, testInfo) => {
  const backend = await setup(page)
  await page.goto(`/p/${KEY}/search`)
  await expect(page.getByTestId('search-count')).toHaveText('30件')
  // 既定は番号の降順。棚に戻ったものも探す
  const first = backend.ticketQueries()[0]!
  expect([first.get('sort'), first.get('order'), first.get('retired')]).toEqual(['seq', 'desc', 'true'])

  await page.getByTestId('search-keyword').fill('探すチケット3')
  await expect(page).toHaveURL(/q=/)
  await expect.poll(() => backend.ticketQueries().at(-1)?.get('q')).toBe('探すチケット3')

  const chips = page.getByTestId('search-chips')
  await chips.locator('[data-chip="status"]').click()
  await page.getByTestId('search-sheet-status').locator('[data-value="review"]').click()
  await page.getByTestId('search-sheet-status').locator('[data-value="todo"]').click()
  await expect.poll(() => backend.ticketQueries().at(-1)?.get('status')).toBe('review,todo')
  await shot(page, testInfo, 'search-sheet')
  await page.getByTestId('search-sheet-done').click()
  await expect(chips.locator('[data-chip="status"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(chips.locator('[data-chip="status"]')).toContainText('2')

  // その他の条件：番号の範囲と期間を1回で載せる
  await chips.locator('[data-chip="more"]').click()
  await page.getByTestId('more-seq-from').fill('20')
  await page.getByTestId('more-closed-to').fill('2026-11-27')
  await page.getByTestId('more-apply').click()
  await expect.poll(() => backend.ticketQueries().at(-1)?.get('seq_from')).toBe('20')
  // 期間の終わりはその日を含める（翌日の0時未満。利用者のタイムゾーン Asia/Tokyo）
  expect(backend.ticketQueries().at(-1)?.get('closed_before')).toBe(String(Date.UTC(2026, 10, 27, 15)))

  // 並べ替え
  await chips.locator('[data-chip="sort"]').click()
  await page.getByTestId('search-sheet-sort').locator('[data-value="due_at"]').click()
  await expect.poll(() => backend.ticketQueries().at(-1)?.get('sort')).toBe('due_at')

  await page.keyboard.press('Escape')
  await chips.locator('[data-chip="clear"]').click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/search$`))
  await expect(page.getByTestId('search-keyword')).toHaveValue('')
})

test('検索：URL の番号・日付の範囲が数でなければ送らず、その他の条件の欄も空にする（PC と同じ）', async ({ page }) => {
  const backend = await setup(page)
  await page.goto(`/p/${KEY}/search?seq_from=abc&seq_to=-&started_since=yesterday&closed_before=NaN`)
  await expect(page.getByTestId('search-count')).toHaveText('30件')
  const sent = backend.ticketQueries().at(-1)!
  for (const k of ['seq_from', 'seq_to', 'started_since', 'closed_before']) expect(sent.has(k), k).toBe(false)
  await page.getByTestId('search-chips').locator('[data-chip="more"]').click()
  await expect(page.getByTestId('more-seq-from')).toHaveValue('')
  await expect(page.getByTestId('more-closed-to')).toHaveValue('')
})

/** 検索の結果を縦に送っている枠の scrollTop（iPad 横は一覧の枠、それ以外はシェルの本文） */
const searchScroll = (page: Page) => page.getByTestId('search-results').evaluate((start) => {
  for (let e: HTMLElement | null = start; e; e = e.parentElement) {
    const oy = getComputedStyle(e).overflowY
    if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e.scrollTop
  }
  return 0
})

test('検索：別の画面を挟んで端末の戻るで戻ると、離れたときのスクロール位置へ戻す（GuiDesign.md 3.3）', async ({ page }) => {
  await setup(page)
  await page.goto(`/p/${KEY}/search?type=task`)
  await expect(page.getByTestId('search-count')).toHaveText('30件')
  await page.locator('[data-row-seq="20"]').scrollIntoViewIfNeeded()
  const before = await searchScroll(page)
  expect(before).toBeGreaterThan(0)

  // 下部タブ（横向きはレール）の通知へ移り、端末の戻るで戻る
  await page.locator('[data-testid="mobile-tabbar"] [data-tab="notifications"], [data-testid="mobile-rail"] a[href="/notifications"]').first().click()
  await expect(page).toHaveURL(/\/notifications$/)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/search\\?type=task$`))
  await expect(page.getByTestId('search-count')).toHaveText('30件')
  await expect.poll(async () => Math.abs((await searchScroll(page)) - before)).toBeLessThanOrEqual(2)
})

test('検索を送ってから下部タブ（横はレール）で別の画面へ移ると、移った先は先頭から出る（GuiDesign.md 3.3）', async ({ page }, testInfo) => {
  await setup(page)
  // 移る先は、前の位置を持ち越せる長さのあるバックログ（通知は短く、位置が縮んで隠れる）
  await page.goto(`/p/${KEY}/search?type=task`)
  await expect(page.getByTestId('search-count')).toHaveText('30件')
  await page.locator('[data-row-seq="11"]').scrollIntoViewIfNeeded()
  expect(await searchScroll(page)).toBeGreaterThan(0)

  await page.locator(`[data-testid="mobile-tabbar"] [data-tab="backlog"], [data-testid="mobile-rail"] a[href="/p/${KEY}/backlog"]`).first().click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/backlog$`))
  const first = page.locator('[data-row-seq="11"]')
  await expect(first).toBeVisible()
  // 先頭のカードが見え、シェルの本文は先頭にある
  await expect(first).toBeInViewport()
  expect(await page.locator('.m-content').evaluate((el) => el.scrollTop)).toBe(0)
  await shot(page, testInfo, 'tab-to-backlog-top')
})

/** バックログの一覧を縦に送っている枠の scrollTop（カードから上へ辿った最初のスクロールできる祖先。MobileBacklogPage.vue の scroller と同じ選び方） */
const backlogScroll = (page: Page) => page.locator('[data-row-seq="40"]').evaluate((start) => {
  for (let e: HTMLElement | null = start.parentElement; e; e = e.parentElement) {
    const oy = getComputedStyle(e).overflowY
    if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e.scrollTop
  }
  return 0
})
const tabTo = (page: Page, tab: 'notifications' | 'backlog') =>
  page.locator(tab === 'notifications'
    ? '[data-testid="mobile-tabbar"] [data-tab="notifications"], [data-testid="mobile-rail"] a[href="/notifications"]'
    : `[data-testid="mobile-tabbar"] [data-tab="backlog"], [data-testid="mobile-rail"] a[href="/p/${KEY}/backlog"]`).first().click()

test('バックログ：送る → 下部タブ（横はレール）で通知 → 戻る → 進む → 戻る で、離れたときの位置へ戻す（GuiDesign.md 3.3）', async ({ page }) => {
  await setup(page)
  await page.goto(`/p/${KEY}/backlog`)
  await expect(page.locator('[data-row-seq="11"]')).toBeAttached()
  // **送るカードを画面に入れてから測る**
  await page.locator('[data-row-seq="35"]').scrollIntoViewIfNeeded()
  const before = await backlogScroll(page)
  expect(before).toBeGreaterThan(0)

  await tabTo(page, 'notifications')
  await expect(page).toHaveURL(/\/notifications$/)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/backlog$`))
  await expect.poll(async () => Math.abs((await backlogScroll(page)) - before)).toBeLessThanOrEqual(2)

  // 進むで通知へ行き、もう一度戻っても同じ位置
  await page.goForward()
  await expect(page).toHaveURL(/\/notifications$/)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/backlog$`))
  await expect.poll(async () => Math.abs((await backlogScroll(page)) - before)).toBeLessThanOrEqual(2)
})

test('バックログ：下部タブ（横はレール）で来たとき（控えのある履歴の位置でも）は先頭から出る（GuiDesign.md 3.3）', async ({ page }) => {
  await setup(page)
  const backlogByTab = async () => {
    await tabTo(page, 'backlog')
    await expect(page).toHaveURL(new RegExp(`/p/${KEY}/backlog$`))
    await expect(page.locator('[data-row-seq="11"]')).toBeAttached()
    // 戻すなら描き終えた後なので、少し待ってから読む
    await page.waitForTimeout(300)
  }
  // 起点はプロジェクトの中の画面（通知からはプロジェクトが決まらず、タブがプロジェクト一覧へ行く）
  await page.goto(`/p/${KEY}/search?type=task`)
  await expect(page.getByTestId('search-count')).toHaveText('30件')
  await backlogByTab()
  await page.locator('[data-row-seq="35"]').scrollIntoViewIfNeeded()
  expect(await backlogScroll(page)).toBeGreaterThan(0)

  // 戻って、同じ履歴の位置へタブで開き直す。**控えはある**が、戻る／進むではないので先頭から
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/search\\?type=task$`))
  await backlogByTab()
  expect(await backlogScroll(page)).toBe(0)

  // 対照：同じ一覧でも、戻るなら位置が戻る
  await page.locator('[data-row-seq="35"]').scrollIntoViewIfNeeded()
  const before = await backlogScroll(page)
  expect(before).toBeGreaterThan(0)
  await tabTo(page, 'notifications')
  await expect(page).toHaveURL(/\/notifications$/)
  await page.goBack()
  await expect.poll(async () => Math.abs((await backlogScroll(page)) - before)).toBeLessThanOrEqual(2)
})

test('検索：結果から詳細を開いて戻ると、条件とスクロール位置が残る', async ({ page }, testInfo) => {
  const backend = await setup(page)
  await page.goto(`/p/${KEY}/search?type=task`)
  await expect(page.getByTestId('search-count')).toHaveText('30件')
  const content = page.locator('.m-content')
  const card = page.locator('[data-row-seq="20"]')
  await card.scrollIntoViewIfNeeded()
  const scrolled = await content.evaluate((el) => el.scrollTop)
  const before = backend.ticketQueries().length

  await card.click()
  await expect(page).toHaveURL(new RegExp(`/tickets/20\\?type=task&from=search|/tickets/20\\?.*from=search`))
  await expect(page.getByTestId('mobile-ticket-detail')).toBeVisible()
  await shot(page, testInfo, 'search-detail')

  if (layoutOf(page) === 'tablet-landscape') {
    // iPad 横は一覧と並べるので、一覧はそのまま見えている
    await expect(page.getByTestId('search-results')).toBeVisible()
    return
  }
  await page.getByTestId('mobile-back').click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/search\\?type=task$`))
  await expect(page.getByTestId('search-results')).toBeVisible()
  // 取り直さず、スクロール位置を戻す
  expect(backend.ticketQueries().length).toBe(before)
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(scrolled)
  expect(scrolled).toBeGreaterThan(0)
})
