import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, type Page, type Route } from '@playwright/test'

/**
 * タイムライン（PC。`TimelinePage`）の e2e の共通モック（pb-428）。
 *
 * **チケット・依存・設定の状態を持ち、送られた要求で書き換える。** 分割（pb-431）の前後で同じ spec が
 * 同じ結果になることを確かめるためのもので、画面がどの要求を送り、応答をどう出すかだけを見る。
 *
 * - 一覧（`view=timeline`）は ETag を返し、変わっていなければ 304（5秒ごとの定期取得）
 * - 連鎖のずらし（`reschedule`）は、きっかけを動かした量だけ FS の後続を順に送る（試算と確定）。
 *   `If-Match` がきっかけの版と違えば 409 `conflict`、`expect` の版が違えば 409 `stale_plan`
 * - `others(fn)`：他の人の変更として状態を書き換え、次の取得で返す
 * - `failNext`／`hold`：パスとクエリをつないだ文字列に当てる
 */

const here = dirname(fileURLToPath(import.meta.url))
/**
 * 画面の定義から数値の定数を読む（期待値を spec に直接書かない）。行末までの式を、
 * 注釈を落として評価する（`PPS_MAX = ZOOMS.sec * 2` のように ZOOMS を参照してよい）
 */
export function constIn(file: string, name: string): number {
  const src = readFileSync(join(here, '..', '..', 'src', file), 'utf8')
  const m = new RegExp(`const ${name}\\s*(?::[^=]+)?=\\s*([^\\n]+)`).exec(src)
  if (m === null) throw new Error(`${file} に ${name} が無い`)
  const expr = m[1]!.replace(/\/\/.*$/, '').trim()
  return Function('ZOOMS', `return (${expr})`)(zoomsIn()) as number
}

/** 段階ごとの1秒の幅（`time.ts` の `ZOOMS`） */
export function zoomsIn(): { sec: number; min: number; hour: number } {
  const src = readFileSync(join(here, '..', '..', 'src', 'plugins/event_view/time.ts'), 'utf8')
  const m = /const ZOOMS[^=]*=\s*(\{[^}]*\})/.exec(src)
  if (m === null) throw new Error('time.ts に ZOOMS が無い')
  return Function(`return (${m[1]})`)() as { sec: number; min: number; hour: number }
}

export const JST = 9 * 3600_000
/** 2026-10-24（土）の Asia/Tokyo の時:分 */
export const T = (h: number, m = 0, d = 24, mo = 10, y = 2026) => Date.UTC(y, mo - 1, d, h, m) - JST
export const NOW = T(11, 42)
export const MIN = 60_000

export const todo = { key: 'todo', name: '未着手', category: 'todo', sort_order: 1 }
export const doing = { key: 'in_progress', name: '進行中', category: 'in_progress', sort_order: 2 }
export const done = { key: 'done', name: '完了', category: 'done', sort_order: 3 }

export const EDIT_PERMS = ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.create', 'ticket.edit', 'project.edit', 'project.planning.manage']
export const VIEW_PERMS = ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view']

export interface Tk {
  seq: number
  epic: number
  title: string
  start_at: number | null
  due_at: number | null
  status: typeof todo
  version: number
  no_overlap: boolean
  all_day: boolean
  start_pinned: boolean
  due_pinned: boolean
}

export function tk(seq: number, epic: number, title: string, s: number | null, e: number | null, o: Partial<Tk> = {}): Tk {
  return { seq, epic, title, start_at: s, due_at: e, status: todo, version: 1, no_overlap: true, all_day: false, start_pinned: false, due_pinned: false, ...o }
}

export interface Ln { id: string; source_seq: number; target_seq: number; link_type: string; lag_days: number; lag_seconds: number }

export function fs(source: number, target: number, id = `l${source}-${target}`): Ln {
  return { id, source_seq: source, target_seq: target, link_type: 'FS', lag_days: 0, lag_seconds: 0 }
}

export interface Sent { method: string; path: string; query: URLSearchParams; body: unknown; ifMatch?: string }
type Canned = { status: number; body?: unknown } | 'abort'

export function apiError(status: number, code: string, message: string): Canned {
  return { status, body: { error: { code, message, details: [], request_id: '01M00000000000000000000000' } } }
}
export function messageOf(res: Canned): string | null {
  return res === 'abort' ? null : (res.body as { error: { message: string } }).error.message
}

export interface TimelineWorld {
  items: Tk[]
  links: Ln[]
  epics: { seq: number; title: string }[]
  settings: { views: Record<string, boolean>; timeline_snap_seconds: number; timeline_epics: number[] }
  sent: Sent[]
  writes: () => Sent[]
  /** 一覧（view=timeline）の取得だけ */
  lists: () => Sent[]
  failNext: (method: string, path: RegExp, res: Canned) => void
  hold: (method: string, path: RegExp) => () => void
  /** 他の人の変更として書き換える（次の取得で返る） */
  others: (fn: (w: TimelineWorld) => void) => void
}

export interface WorldOptions {
  items: Tk[]
  links?: Ln[]
  epics?: { seq: number; title: string }[]
  permissions?: string[]
  timezone?: string
  now?: number
  snap?: number
}

const pad = (n: number) => String(n).padStart(4, '0')

function row(t: Tk) {
  return {
    id: `01K0000000000000000000${pad(t.seq)}`, seq: t.seq, type: 'task', title: t.title, status: t.status,
    priority: null, assignee: null, reporter: null, working_agent: null, parent_seq: t.epic, has_children: false,
    sort_key: `0|${t.seq}`, staged_at: null, tags: [], sprint: null, estimate_point: null, estimate_hours: null,
    actual_hours: null, actual_point: null, actual_point_version: null, start_at: t.start_at, due_at: t.due_at,
    all_day: t.all_day, no_overlap: t.no_overlap, start_pinned: t.start_pinned, due_pinned: t.due_pinned,
    epic_seq: t.epic, started_at: null, last_changed_by: null, closed_at: t.status.category === 'done' ? t.due_at : null,
    version: t.version, created_at: T(8), updated_at: T(8),
  }
}

async function reply(route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) {
  await route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
}

export async function mockTimelineWorld(page: Page, o: WorldOptions): Promise<TimelineWorld> {
  const fails: { method: string; path: RegExp; res: Canned }[] = []
  const holds: { method: string; path: RegExp; gate: Promise<void> }[] = []
  let etagN = 1
  const epics = o.epics ?? [{ seq: 301, title: '体育館ステージ' }, { seq: 302, title: '中庭ステージ' }]
  const perms = o.permissions ?? EDIT_PERMS
  const w: TimelineWorld = {
    items: o.items,
    links: o.links ?? [],
    epics,
    settings: { views: { timeline: true }, timeline_snap_seconds: o.snap ?? 60, timeline_epics: epics.map((e) => e.seq) },
    sent: [],
    writes: () => w.sent.filter((s) => s.method !== 'GET'),
    lists: () => w.sent.filter((s) => s.method === 'GET' && s.query.get('view') === 'timeline'),
    failNext: (method, path, res) => { fails.push({ method, path, res }) },
    hold: (method, path) => {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      holds.push({ method, path, gate })
      return release
    },
    others: (fn) => { fn(w); etagN++ },
  }
  const find = (seq: number) => w.items.find((t) => t.seq === seq)

  /** きっかけを動かした量だけ、FS の後続を順に送る（深さ優先。同じものは1回） */
  function ripple(seq: number, body: { start_at?: number; due_at?: number }) {
    const t = find(seq)!
    const changes: { seq: number; reason: string; before: { start_at: number | null; due_at: number | null }; after: { start_at: number | null; due_at: number | null }; version: number }[] = []
    const ds = body.start_at !== undefined && t.start_at !== null ? body.start_at - t.start_at : 0
    const de = body.due_at !== undefined && t.due_at !== null ? body.due_at - t.due_at : ds
    if (body.start_at !== undefined || body.due_at !== undefined) {
      changes.push({ seq, reason: 'target', before: { start_at: t.start_at, due_at: t.due_at }, after: { start_at: body.start_at ?? t.start_at, due_at: body.due_at ?? (t.due_at === null ? null : t.due_at + ds) }, version: t.version })
    }
    const seen = new Set([seq])
    const walk = (from: number) => {
      for (const l of w.links.filter((x) => x.source_seq === from && x.link_type === 'FS')) {
        if (seen.has(l.target_seq)) continue
        seen.add(l.target_seq)
        const n = find(l.target_seq)
        if (!n || de === 0) continue
        changes.push({ seq: n.seq, reason: 'ripple', before: { start_at: n.start_at, due_at: n.due_at }, after: { start_at: n.start_at === null ? null : n.start_at + de, due_at: n.due_at === null ? null : n.due_at + de }, version: n.version })
        walk(n.seq)
      }
    }
    walk(seq)
    return changes
  }

  await page.clock.install({ time: o.now ?? NOW })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    const body: unknown = method !== 'GET' && req.postData() ? req.postDataJSON() : undefined
    w.sent.push({ method, path, query: url.searchParams, body, ifMatch: req.headers()['if-match'] })
    const target = path + url.search
    const hi = holds.findIndex((h) => h.method === method && h.path.test(target))
    if (hi >= 0) {
      const [h] = holds.splice(hi, 1)
      await h!.gate
    }
    const fi = fails.findIndex((f) => f.method === method && f.path.test(target))
    if (fi >= 0) {
      const [f] = fails.splice(fi, 1)
      if (f!.res === 'abort') return route.abort('connectionrefused')
      return reply(route, f!.res.body ?? {}, f!.res.status)
    }

    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証 太郎', email: 'e2e@example.com', system_role: 'operator', locale: 'ja', timezone: o.timezone ?? 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [], projects: [{ key: 'fes', name: '文化祭', roles: ['project_member'], permissions: perms }],
        features: { delegation: false }, expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: 0 })
    if (path === '/api/v1/projects/fes') {
      return reply(route, { key: 'fes', name: '文化祭', description: null, status: 'active', timezone: o.timezone ?? 'Asia/Tokyo', version: 3, settings: w.settings, members: [], my_permissions: perms, workflow: { key: 'simple', name: 'シンプル', statuses: [todo, doing, done] } })
    }
    if (path === '/api/v1/projects/fes/tickets' && method === 'GET') {
      if (url.searchParams.get('type') === 'epic') {
        const list = w.epics.map((e) => ({ ...row(tk(e.seq, 0, e.title, null, null)), type: 'epic', parent_seq: null }))
        return reply(route, { items: list, total: list.length, page: 1, per_page: 200, total_pages: 1 })
      }
      if (url.searchParams.get('view') === 'timeline') {
        const tag = `W/"tl-${etagN}"`
        if (req.headers()['if-none-match'] === tag) return route.fulfill({ status: 304, headers: { ETag: tag } })
        const parent = url.searchParams.get('parent')
        const rows = parent ? parent.split(',').map(Number).filter((n) => w.settings.timeline_epics.includes(n)) : w.settings.timeline_epics
        const shown = w.items.filter((t) => rows.includes(t.epic) && !t.all_day)
        return reply(route, {
          items: shown.map(row), epics: w.epics.filter((e) => rows.includes(e.seq)).map((e) => ({ ...e, status: doing, sort_key: `0|${e.seq}`, closed_at: null })),
          links: w.links.map((l) => ({ ...l, origin: 'human' })), baselines: { count: 0, latest_id: null, latest_created_at: null },
          page: 1, per_page: 5000, total: shown.length, total_pages: 1,
        }, 200, { ETag: tag })
      }
    }
    if (path === '/api/v1/projects/fes/schedule-baselines') return reply(route, { items: [] })
    const lp = /^\/api\/v1\/projects\/fes\/tickets\/(\d+)\/links$/.exec(path)
    if (lp && method === 'POST') {
      const b = body as { target_seq: number; link_type: string; lag_days: number; lag_seconds: number }
      const l: Ln = { id: `n${w.links.length + 1}`, source_seq: Number(lp[1]), target_seq: b.target_seq, link_type: b.link_type, lag_days: b.lag_days, lag_seconds: b.lag_seconds }
      w.links.push(l)
      etagN++
      const t = find(b.target_seq)
      return reply(route, { id: l.id, direction: 'outgoing', link_type: l.link_type, lag_days: 0, lag_seconds: 0, origin: 'human', created_at: T(8), ticket: { seq: b.target_seq, title: t?.title ?? '', type: 'task', status: todo } }, 201)
    }
    const rs = /^\/api\/v1\/projects\/fes\/tickets\/(\d+)\/reschedule$/.exec(path)
    if (rs) {
      const seq = Number(rs[1])
      const t = find(seq)!
      const b = body as { dry_run: boolean; start_at?: number; due_at?: number; expect?: { seq: number; version: number }[] }
      if (req.headers()['if-match'] !== `"${t.version}"`) return reply(route, { error: { code: 'conflict', message: '他の変更と競合しました。最新の状態を読み込んでからやり直してください', details: [] } }, 409)
      const changes = ripple(seq, b)
      if (b.dry_run) return reply(route, { applied: false, result: 'ok', changes, block: null, alternative: null })
      const stale = (b.expect ?? []).some((e) => find(e.seq)?.version !== e.version)
      if (stale) return reply(route, { error: { code: 'stale_plan', message: '他の人が先に予定を変えました', details: [] } }, 409)
      for (const c of changes) {
        const x = find(c.seq)!
        x.start_at = c.after.start_at
        x.due_at = c.after.due_at
        x.version++
      }
      etagN++
      return reply(route, { applied: true, result: 'ok', changes, block: null, alternative: null, items: changes.map((c) => row(find(c.seq)!)) })
    }
    const one = /^\/api\/v1\/projects\/fes\/tickets\/(\d+)$/.exec(path)
    if (one && method === 'GET') {
      const seq = Number(one[1])
      const t = find(seq)
      const e = w.epics.find((x) => x.seq === seq)
      if (!t && !e) return reply(route, { error: { code: 'not_found', message: 'チケットが見つかりません', details: [] } }, 404)
      const base = t ? row(t) : { ...row(tk(e!.seq, 0, e!.title, null, null)), type: 'epic', parent_seq: null }
      const brief = (s: number) => { const x = find(s); return { seq: s, title: x?.title ?? '', type: 'task', status: todo, assignee: null } }
      const rel = w.links.flatMap((l) =>
        l.source_seq === seq ? [{ id: l.id, direction: 'outgoing', link_type: l.link_type, lag_days: l.lag_days, lag_seconds: l.lag_seconds, origin: 'human', created_at: T(8), ticket: brief(l.target_seq) }]
          : l.target_seq === seq ? [{ id: l.id, direction: 'incoming', link_type: l.link_type, lag_days: l.lag_days, lag_seconds: l.lag_seconds, origin: 'human', created_at: T(8), ticket: brief(l.source_seq) }] : [])
      return reply(route, { ...base, body_md: '', links: rel, references: [], children: [], dod: [], scope: {}, execution_mode: 'agent_draft', readiness: null, readiness_note: null, epic: null, parent: null, comment_count: 0, delegation: null })
    }
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  return w
}

// ── 画面の見方 ──────────────────────────────────────────────────

export const bar = (page: Page, seq: number) => page.locator(`.bar[data-seq="${seq}"]`)
export const notice = (page: Page) => page.locator('.tl-notice')

export async function openTimeline(page: Page, query = '', size = { width: 1600, height: 800 }): Promise<void> {
  await page.setViewportSize(size)
  await page.goto(`/p/fes/timeline${query}`)
  await expect(page.locator('.tl-row').first()).toBeVisible()
}

/** 倍率の札（`1時間＝13px` など） */
export const zoomText = (page: Page) => page.locator('.tl-legend .r, .r.mono').first()

/** 本体の見えている幅と、スクロールの状態 */
export async function scrollState(page: Page): Promise<{ left: number; width: number; body: number }> {
  return page.locator('.tl-scroller').evaluate((el) => ({ left: el.scrollLeft, width: el.scrollWidth, body: el.clientWidth - 210 }))
}
