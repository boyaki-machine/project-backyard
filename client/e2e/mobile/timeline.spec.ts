import { expect, test, type Page, type Route } from '@playwright/test'

import { isLandscape, layoutOf, mockSession, shot } from './fixtures'

/**
 * タイムラインのモバイル表示（GuiDesign.md 2.7.7）。6端末に流す。
 *
 * - スマホの縦持ちは時刻が縦に流れ、エピックが列（メイン 104px・サブ 76px・1時間 84px）
 * - スマホの横持ち・タブレットは 5.15 と同じ横向き（サブは行の中で下に積む）
 * - バーを押すと詳細。状態の色は「さくら」
 *
 * 時計は 2026-10-25 11:10（JST）に止める。API は手元のモック。
 */

const KEY = 'demo'
const MIN = 60_000
const T = (h: number, m = 0) => Date.UTC(2026, 9, 25, h - 9, m)
const NOW = T(11, 10)

const todo = { key: 'todo', name: '未着手', category: 'todo' }
const doing = { key: 'in_progress', name: '進行中', category: 'in_progress' }
const done = { key: 'done', name: '完了', category: 'done' }

const EPICS = [
  { seq: 301, title: '体育館ステージ', status: doing, sort_key: '0|a', closed_at: null },
  { seq: 302, title: '中庭ステージ', status: doing, sort_key: '0|b', closed_at: null },
  { seq: 303, title: '本部', status: todo, sort_key: '0|c', closed_at: null },
]

function tk(seq: number, epic: number, title: string, s: number | null, e: number | null, status = todo, o: Record<string, unknown> = {}) {
  return {
    id: `01K0000000000000000000${String(seq).padStart(4, '0')}`, seq, type: 'task', title, status,
    priority: null, assignee: null, reporter: null, working_agent: null,
    parent_seq: epic, has_children: false, sort_key: `0|${seq}`,
    staged_at: null, tags: [], sprint: null, estimate_point: null, estimate_hours: null,
    actual_hours: null, actual_point: null, actual_point_version: null,
    start_at: s, due_at: e, all_day: false, no_overlap: true, start_pinned: false, due_pinned: false,
    epic_seq: epic, started_at: null, last_changed_by: null, closed_at: status === done ? e : null,
    version: 1, created_at: T(8), updated_at: T(8), ...o,
  }
}

/**
 * 体育館ステージ：メインに3件、サブに3件（椅子並べと客席の養生が重なってサブ×2）。
 * 中庭ステージ：押している1件・完了1件・開始だけの1件（サブ）。本部：バーなし
 */
const ITEMS = [
  tk(410, 301, '吹奏楽部 演奏', T(10), T(10, 40), done, { closed_at: T(10, 41) }),
  tk(411, 301, 'ダンス部', T(10, 50), T(11, 30), doing),
  tk(412, 301, '演劇部', T(11, 30), T(12, 20)),
  tk(413, 301, '照明・音響チェック', T(12, 15), T(12, 45), todo, { no_overlap: false }),
  tk(416, 301, '椅子並べ', T(9, 30), T(10, 10), done, { no_overlap: false }),
  tk(417, 301, '客席の養生', T(9, 40), T(10, 20), done, { no_overlap: false }),
  tk(420, 302, 'もちつき大会', T(10), T(10, 45), done, { closed_at: T(10, 50) }),
  tk(421, 302, 'クイズ大会', T(10, 30), T(11, 5), doing),
  tk(422, 302, 'テント撤収', T(12), null, todo, { no_overlap: false }),
]

async function mockTimeline(page: Page, opts: { epics?: number[] } = {}): Promise<{ gets: () => number }> {
  const target = opts.epics ?? [301, 302, 303]
  let gets = 0
  const reply = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  await page.route(`**/api/v1/projects/${KEY}**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(`/api/v1/projects/${KEY}`, '')
    if (path === '') {
      return reply(route, {
        key: KEY, name: 'デモの計画', timezone: 'Asia/Tokyo', version: 1, members: [],
        settings: { views: { timeline: true }, timeline_snap_seconds: 60, timeline_epics: target },
        workflow: { statuses: [todo, doing, done].map((s, i) => ({ ...s, sort_order: i })) },
      })
    }
    if (path === '/tickets') {
      if (url.searchParams.get('type') === 'epic') {
        const list = EPICS.map((e) => ({ ...tk(e.seq, 0, e.title, null, null, e.status), type: 'epic', parent_seq: null }))
        return reply(route, { items: list, total: list.length, page: 1, per_page: 200, total_pages: 1 })
      }
      if (url.searchParams.get('view') === 'timeline') {
        gets++
        // WebKit はモックから 304 を返せない（redirect として拒む）ので、毎回 200 で返す
        const tag = 'W/"tl-1"'
        const shown = ITEMS.filter((t) => target.includes(t.epic_seq))
        return reply(route, {
          items: shown, epics: EPICS.filter((e) => target.includes(e.seq)), links: [],
          baselines: { count: 0, latest_id: null, latest_created_at: null },
          page: 1, per_page: 5000, total: shown.length, total_pages: 1,
        }, 200, { ETag: tag })
      }
    }
    const one = /^\/tickets\/(\d+)(\/[a-z]+)?$/.exec(path)
    if (one) {
      const t = ITEMS.find((x) => x.seq === Number(one[1])) ?? tk(Number(one[1]), 0, 'エピック', null, null)
      const sub = one[2] ?? ''
      if (sub === '/transitions') return reply(route, { current: t.status, items: [] })
      if (sub === '/comments') return reply(route, { items: [], page: 1, per_page: 50, total: 0, total_pages: 0 })
      return reply(route, { ...t, body_md: '', parent: null, epic: null, children: [], dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', scope: {} })
    }
    return reply(route, { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 })
  })
  return { gets: () => gets }
}

async function open(page: Page, opts: { epics?: number[]; theme?: 'light' | 'dark' } = {}) {
  await page.clock.install({ time: NOW })
  await mockSession(page, { theme: opts.theme })
  const backend = await mockTimeline(page, opts)
  await page.goto(`/p/${KEY}/timeline`)
  await expect(page.getByTestId('mobile-timeline')).toBeVisible()
  return backend
}

const bar = (page: Page, seq: number) => page.getByTestId(`tl-bar-${seq}`)
const box = async (page: Page, seq: number) => (await bar(page, seq).boundingBox())!
const vertical = (page: Page) => layoutOf(page) === 'phone' && !isLandscape(page)

/**
 * `oklch(L C H)` を成分の数値 `[L, C, H]` に分ける（L の `%` は 0〜1 に直す）。配列・オブジェクトの中も替える。
 * oklch でない値は文字のまま返すので、形が崩れていれば比べたときに落ちる
 */
function oklchParts(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(oklchParts)
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, oklchParts(x)]))
  if (typeof v !== 'string') return v
  const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(v)
  if (!m) return v
  const round = (n: number) => Math.round(n * 10_000) / 10_000
  return [round(Number(m[1]) / (m[2] === '%' ? 100 : 1)), round(Number(m[3])), round(Number(m[4]))]
}

test('スマホの縦持ちは時刻を縦に、それ以外は横に流す（切り替えのボタンは置かない）', async ({ page }, testInfo) => {
  await open(page)
  const v = vertical(page)
  await expect(page.getByTestId('mobile-timeline')).toHaveAttribute('data-orient', v ? 'vertical' : 'horizontal')
  await expect(bar(page, 411)).toBeVisible()
  // ダンス部（10:50–11:30）と演劇部（11:30–12:20）は同じメインの列で続く
  const a = await box(page, 411)
  const b = await box(page, 412)
  const perHour = v ? 84 : layoutOf(page) === 'phone' ? 110 : 150
  if (v) {
    // 時刻が縦：40分＝56px、後ろは前の終わりの下に来る
    expect(a.height).toBeCloseTo((40 / 60) * perHour, 0)
    expect(b.y - a.y).toBeCloseTo((40 / 60) * perHour, 0)
    expect(b.x).toBeCloseTo(a.x, 0)
    expect(a.width).toBeCloseTo(104 - 4, 0)
  } else {
    expect(a.width).toBeCloseTo((40 / 60) * perHour, 0)
    expect(b.x - a.x).toBeCloseTo((40 / 60) * perHour, 0)
    expect(b.y).toBeCloseTo(a.y, 0)
    expect(a.height).toBeCloseTo(36, 0)
  }
  await expect(page.getByRole('button', { name: /縦|横|向き/ })).toHaveCount(0)
  await shot(page, testInfo, 'timeline')
})

test('重なりは 5.15 のメインとサブのまま。縦向きはサブを列として右に、横向きは行として下に足す', async ({ page }) => {
  await open(page)
  // 椅子並べ（9:30–）と客席の養生（9:40–）が重なり、照明（12:15–）は空いた1本目のサブに入る
  await expect(bar(page, 410)).toHaveAttribute('data-lane', '0')
  await expect(bar(page, 416)).toHaveAttribute('data-lane', '1')
  await expect(bar(page, 417)).toHaveAttribute('data-lane', '2')
  await expect(bar(page, 413)).toHaveAttribute('data-lane', '1')
  await expect(page.getByTestId('tl-epic-301')).toContainText('サブ×2')
  await expect(bar(page, 416)).toHaveClass(/free/)
  // 見えるところまで送ってから、箱の位置を比べる
  await page.getByTestId('tl-scroll').evaluate((el, v) => {
    const b = el.querySelector('[data-testid="tl-bar-416"]') as HTMLElement
    if (v) el.scrollTop = b.offsetTop - 10
    else el.scrollLeft = b.offsetLeft - 10
  }, vertical(page))
  const main = await box(page, 410)
  const sub1 = await box(page, 416)
  const sub2 = await box(page, 417)
  if (vertical(page)) {
    // 列：メイン 104px の右にサブ 76px ずつ（箱は左右 2px ずつ内側）
    expect(sub1.x - main.x).toBeCloseTo(104, 0)
    expect(sub2.x - sub1.x).toBeCloseTo(76, 0)
    expect(sub1.width).toBeCloseTo(72, 0)
    const row = (await page.getByTestId('tl-row-301').boundingBox())!
    expect(row.width).toBeCloseTo(104 + 76 * 2, 0)
  } else {
    expect(sub1.y - main.y).toBeCloseTo(46, 0)
    expect(sub2.y - sub1.y).toBeCloseTo(46, 0)
    const row = (await page.getByTestId('tl-row-301').boundingBox())!
    expect(row.height).toBeCloseTo(3 * 46 + 10, 0)
  }
  // バーの無いエピックも行（列）を出す
  await expect(page.getByTestId('tl-row-303')).toHaveCount(1)
})

test('バーを押すと詳細を開き、戻るとタイムラインの位置が残る', async ({ page }, testInfo) => {
  await open(page)
  const scroll = page.getByTestId('tl-scroll')
  await scroll.evaluate((el, v) => (v ? (el.scrollTop += 60) : (el.scrollLeft += 60)), vertical(page))
  // 戻ると、見ていた時刻を真ん中にして描き直す（5.15「時間軸の範囲」）。スクロールの px ではなく、
  // バーが画面のどこに見えていたかで比べる
  const before = await box(page, 411)
  await bar(page, 412).click()
  await expect(page).toHaveURL(/\/tickets\/412\?from=timeline/)
  await expect(page.getByTestId('mobile-ticket-detail')).toBeVisible()
  await shot(page, testInfo, 'timeline-detail')
  if (layoutOf(page) === 'tablet-landscape') {
    // iPad 横はタイムラインの右に並べる
    await expect(scroll).toBeVisible()
    return
  }
  await expect(scroll).toBeHidden()
  await page.getByTestId('mobile-back').click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/timeline$`))
  await expect.poll(async () => (await box(page, 411)).x).toBeCloseTo(before.x, 0)
  expect((await box(page, 411)).y).toBeCloseTo(before.y, 0)
})

test('状態の色の凡例を `いま` の左に並べ、スマホを横にしたら下部タブを隠す', async ({ page }) => {
  await open(page)
  const legend = page.getByTestId('tl-legend')
  await expect(legend).toBeVisible()
  await expect(legend.locator('li')).toHaveText(['進行中', '押している', '完了', '未着手', '開始待ち'])
  // 凡例は `いま` と同じ帯に並べ（左右に置き、上下に積まない）、説明の文は置かない
  const now = (await page.getByTestId('tl-now').boundingBox())!
  const lg = (await legend.boundingBox())!
  expect(lg.x + lg.width).toBeLessThanOrEqual(now.x + 1)
  expect(lg.y).toBeLessThan(now.y + now.height)
  expect(lg.y + lg.height).toBeGreaterThan(now.y)
  // 凡例は折り返しても2行までで、`いま` の高さに収まる
  const rows = new Set(await legend.locator('li').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top))))
  expect(rows.size).toBeLessThanOrEqual(2)
  await expect(page.getByText('バーを押すと詳細が開きます')).toHaveCount(0)
  const hidden = layoutOf(page) === 'tablet-landscape' || (layoutOf(page) === 'phone' && isLandscape(page))
  await expect(page.getByTestId('mobile-tabbar')).toHaveCount(hidden ? 0 : 1)
  // 状態の札：押している（クイズ大会は 11:05 に終わるはずだった）・開始だけ（テント撤収）
  await expect(bar(page, 421)).toHaveClass(/st-late/)
  await expect(bar(page, 421)).toContainText('押している')
  await expect(bar(page, 422)).toHaveClass(/half-s/)
})

for (const theme of ['light', 'dark'] as const) {
  test(`状態の色は「さくら」（${theme}）`, async ({ page }, testInfo) => {
    await open(page, { theme })
    const expected = theme === 'light'
      ? { prog: ['oklch(0.925 0.045 250)', 'oklch(0.68 0.11 252)'], late: ['oklch(0.935 0.05 40)', 'oklch(0.75 0.12 42)'], done: ['oklch(0.945 0.035 155)', 'oklch(0.76 0.08 155)'], on: 'oklch(0.22 0.03 250)' }
      : { prog: ['oklch(0.35 0.06 252)', 'oklch(0.77 0.10 252)'], late: ['oklch(0.37 0.06 40)', 'oklch(0.80 0.10 42)'], done: ['oklch(0.33 0.04 155)', 'oklch(0.72 0.07 155)'], on: 'oklch(0.18 0.02 250)' }
    const tokens = await page.getByTestId('mobile-timeline').evaluate((el) => {
      const s = getComputedStyle(el)
      const v = (n: string) => s.getPropertyValue(n).trim()
      return {
        prog: [v('--tl-prog-bg'), v('--tl-prog-line')],
        late: [v('--tl-late-bg'), v('--tl-late-line')],
        done: [v('--tl-done-bg'), v('--tl-done-line')],
        on: v('--tl-on'),
      }
    })
    // 書き方（`0.945` と `94.5%`、`0.035` と `.035`）に依らず、成分の数値で比べる。本番ビルドは CSS を縮めて書き換える
    expect(oklchParts(tokens)).toEqual(oklchParts(expected))
    // トークンがバーに効いている（進行中の地は --tl-prog-bg）
    const probe = await page.getByTestId('mobile-timeline').evaluate((el, c) => {
      const d = document.createElement('div')
      d.style.background = c
      el.appendChild(d)
      const v = getComputedStyle(d).backgroundColor
      d.remove()
      return v
    }, expected.prog[0])
    expect(await bar(page, 411).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(probe)
    // 本体のトークンには足さない（:root に --tl-* が無い）
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--tl-prog-bg'))).toBe('')
    await shot(page, testInfo, `timeline-${theme}`)
  })
}

test('時間軸は端へ送っても切れない（前後3画面を描き、端へ近づいたら描き直す）', async ({ page }) => {
  await open(page)
  const scroll = page.getByTestId('tl-scroll')
  const v = vertical(page)
  // 先の方へ何度も送る。描き直すので、端に張り付かない
  for (let i = 0; i < 6; i++) {
    await scroll.evaluate((el, vert) => {
      if (vert) el.scrollTop = el.scrollHeight - el.clientHeight
      else el.scrollLeft = el.scrollWidth - el.clientWidth
    }, v)
    await page.waitForTimeout(50)
  }
  const atEnd = await scroll.evaluate((el, vert) =>
    vert ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollWidth - el.clientWidth - el.scrollLeft, v)
  expect(atEnd).toBeGreaterThan(100)
  // `いま` で「いま」の線へ戻る
  await page.getByTestId('tl-now').click()
  await expect(page.getByTestId('tl-now-line')).toBeInViewport()
})

test('タイムライン対象エピックが無ければ、選ぶよう促す', async ({ page }) => {
  await open(page, { epics: [] })
  await expect(page.getByTestId('tl-empty')).toContainText('タイムライン対象エピックを選んでください')
  await expect(page.getByTestId('tl-empty')).toContainText('プロジェクト管理者に依頼してください')
})

test('絞り込みの不正値（parent=all など）はサーバへ送らず、既定へ倒して開く（pb-459）', async ({ page }) => {
  await page.clock.install({ time: NOW })
  await mockSession(page)
  await mockTimeline(page)
  const sent = page.waitForRequest((r) => r.method() === 'GET' && new URL(r.url()).searchParams.get('view') === 'timeline')
  await page.goto(`/p/${KEY}/timeline?parent=all&status_category=bogus&open=perhaps`)
  const q = new URL((await sent).url()).searchParams
  for (const k of ['parent', 'status_category', 'open']) expect(q.get(k), k).toBeNull()
  await expect(bar(page, 411)).toBeVisible()
})

test('5秒ごとに取り直す', async ({ page }) => {
  const backend = await open(page)
  await expect(bar(page, 411)).toBeVisible()
  const n = backend.gets()
  await page.clock.runFor(5_500)
  await expect.poll(() => backend.gets()).toBeGreaterThan(n)
  await expect(bar(page, 411)).toBeVisible()
})

test('開いたとき「いま」が見えている', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('tl-now-line')).toBeInViewport()
})
