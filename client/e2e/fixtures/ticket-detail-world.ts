import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from '@playwright/test'

/**
 * チケット詳細（PC）の e2e の共通モック（pb-426）。
 *
 * **チケット・完了条件・参考リンク・関連の状態を持ち、送られた要求で書き換える。**
 * 分割（pb-429）の前後で同じ spec が同じ結果になることを確かめるためのもので、
 * 画面がどの要求を送り、応答をどう出すかだけを見る。
 *
 * - `failNext`：次の1回だけ、決めた応答（または通信断）を返す
 * - `hold`：次の1回の応答を止めておく（二重送信を確かめる）
 * - `If-Match` が手元の `version` と違えば、実サーバと同じく 409 を返す
 */

export const JST = 9 * 3600_000
/** 基準タイムゾーン（Asia/Tokyo）の日付の0時 */
export const D = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi) - JST
export const NOW = Date.UTC(2026, 10, 30, 3, 0)

export const statuses = [
  { key: 'todo', name: '未着手', category: 'todo', sort_order: 1 },
  { key: 'in_progress', name: '進行中', category: 'in_progress', sort_order: 2 },
  { key: 'done', name: '完了', category: 'done', sort_order: 3 },
]

export const EDIT_PERMS = [
  'project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view',
  'ticket.edit', 'ticket.create', 'ticket.assign', 'ticket.transition',
]
export const VIEW_PERMS = ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view']

// ── 上限は画面の定義から読む（期待値を spec に直接書かない） ─────────────
const here = dirname(fileURLToPath(import.meta.url))
function constIn(file: string, name: string): number {
  const src = readFileSync(join(here, '..', '..', 'src', file), 'utf8')
  const m = new RegExp(`const ${name}\\s*=\\s*(\\d+)`).exec(src)
  if (m === null) throw new Error(`${file} に ${name} が無い`)
  return Number(m[1])
}
export const LIMITS = {
  url: constIn('components/ReferenceModal.vue', 'MAX_URL'),
  label: constIn('components/ReferenceModal.vue', 'MAX_LABEL'),
  note: constIn('components/ReferenceModal.vue', 'MAX_NOTE'),
  lag: constIn('api/links.ts', 'MAX_LAG_DAYS'),
}

/** 多バイトの文字を n 字並べる */
export function jp(n: number, unit = '日本語の題名'): string {
  return unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
}

export interface Dod { id: string; body: string; is_satisfied: boolean }
export interface Ref { id: string; kind: 'code' | 'doc'; url: string | null; label: string | null; note: string | null; repository?: string | null; branch?: string | null; commit_sha?: string | null; sort_order: number; created_at: number }
export interface Link { id: string; source: number; target: number; link_type: string; lag_days: number; lag_seconds: number }

export interface Tk {
  seq: number
  type: string
  title: string
  parent_seq: number | null
  status: (typeof statuses)[number]
  start_at: number | null
  due_at: number | null
  all_day: boolean
  version: number
  body_md: string
  dod: Dod[]
  references: Ref[]
}

export function tk(seq: number, title: string, o: Partial<Tk> = {}): Tk {
  return {
    seq, type: 'task', title, parent_seq: null, status: statuses[0]!, start_at: null, due_at: null,
    all_day: true, version: 1, body_md: '', dod: [], references: [], ...o,
  }
}

export interface Sent { method: string; path: string; body: unknown; ifMatch?: string }

type Canned = { status: number; body?: unknown; raw?: string } | 'abort'

export interface WorldOptions {
  tickets: Tk[]
  links?: Link[]
  permissions?: string[]
  /** 見る人のタイムゾーン（`setTimezone`）。基準タイムゾーンは Asia/Tokyo のまま */
  viewerTimezone?: string
  theme?: 'light' | 'dark'
  members?: { id: string; kind: string; display_name: string }[]
}

export interface World {
  tickets: Tk[]
  links: Link[]
  sent: Sent[]
  /** 書き込み（GET 以外）だけ */
  writes: () => Sent[]
  failNext: (method: string, path: RegExp, res: Canned) => void
  /** 次に当たる要求の応答を止める。返る関数で放す */
  hold: (method: string, path: RegExp) => () => void
}

const pad = (n: number, w = 4) => String(n).padStart(w, '0')
const idOf = (seq: number) => `01K0000000000000000000${pad(seq)}`

function brief(t: Tk) {
  return { seq: t.seq, title: t.title, type: t.type, status: t.status, assignee: null }
}

function listRow(t: Tk, all: Tk[]) {
  return {
    id: idOf(t.seq), seq: t.seq, type: t.type, title: t.title, status: t.status, priority: null,
    assignee: null, reporter: null, working_agent: null, parent_seq: t.parent_seq,
    has_children: all.some((x) => x.parent_seq === t.seq), sort_key: `0|${pad(t.seq, 6)}:`, staged_at: null,
    tags: [], sprint: null, estimate_point: null, estimate_hours: null, actual_hours: null, actual_point: null,
    actual_point_version: null, start_at: t.start_at, due_at: t.due_at, all_day: t.all_day, closed_at: null,
    no_overlap: false, start_pinned: false, due_pinned: false,
    version: t.version, created_at: D(2026, 11, 1), updated_at: D(2026, 11, 1),
  }
}

/** そのチケットから見た向きで返す（`ticket` は常に相手。9.10.1 の順序） */
function linksOf(w: { tickets: Tk[]; links: Link[] }, seq: number) {
  const find = (s: number) => w.tickets.find((t) => t.seq === s)!
  const rows = w.links.flatMap((l) => {
    const base = { id: l.id, link_type: l.link_type, lag_days: l.lag_days, lag_seconds: l.lag_seconds, origin: 'human', created_at: D(2026, 11, 1) }
    if (l.source === seq) return [{ ...base, direction: 'outgoing', ticket: brief(find(l.target)) }]
    if (l.target === seq) return [{ ...base, direction: 'incoming', ticket: brief(find(l.source)) }]
    return []
  })
  return rows.sort((a, b) =>
    a.direction !== b.direction ? (a.direction === 'outgoing' ? -1 : 1)
      : a.link_type !== b.link_type ? (a.link_type < b.link_type ? -1 : 1)
        : a.ticket.seq - b.ticket.seq)
}

function dodRow(d: Dod, i: number) {
  return { ...d, type: 'manual', sort_order: (i + 1) * 10, created_at: D(2026, 11, 1), updated_at: D(2026, 11, 1), satisfied_at: d.is_satisfied ? D(2026, 11, 2) : null, satisfied_by: null }
}

function detail(w: { tickets: Tk[]; links: Link[] }, t: Tk) {
  const parent = t.parent_seq === null ? null : brief(w.tickets.find((x) => x.seq === t.parent_seq)!)
  return {
    ...listRow(t, w.tickets), body_md: t.body_md, parent, epic: null,
    children: w.tickets.filter((x) => x.parent_seq === t.seq).map(brief),
    dod: t.dod.map(dodRow), links: linksOf(w, t.seq), references: t.references,
    comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {},
    on_stage: false, delegation: null,
  }
}

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

export function apiError(status: number, code: string, message: string, details: { field: string; code: string; message: string }[] = []): Canned {
  return { status, body: { error: { code, message, details, request_id: '01M00000000000000000000000' } } }
}

export async function mockWorld(page: Page, o: WorldOptions): Promise<World> {
  const fails: { method: string; path: RegExp; res: Canned }[] = []
  const holds: { method: string; path: RegExp; gate: Promise<void> }[] = []
  let seqNext = 900
  let idNext = 1
  const w: World = {
    tickets: o.tickets,
    links: o.links ?? [],
    sent: [],
    writes: () => w.sent.filter((s) => s.method !== 'GET'),
    failNext: (method, path, res) => { fails.push({ method, path, res }) },
    hold: (method, path) => {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      holds.push({ method, path, gate })
      return release
    },
  }
  const newId = (p: string) => `01K${p}${pad(idNext++, 8)}`.padEnd(26, '0')
  const ticket = (seq: number) => w.tickets.find((t) => t.seq === seq)

  await page.clock.install({ time: NOW })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    let body: unknown = undefined
    if (method !== 'GET' && method !== 'DELETE') body = req.postDataJSON()
    else if (method === 'DELETE' && req.postData()) body = req.postDataJSON()
    w.sent.push({ method, path, body, ifMatch: req.headers()['if-match'] })

    const hi = holds.findIndex((h) => h.method === method && h.path.test(path))
    if (hi >= 0) {
      const [h] = holds.splice(hi, 1)
      await h!.gate
    }
    const fi = fails.findIndex((f) => f.method === method && f.path.test(path))
    if (fi >= 0) {
      const [f] = fails.splice(fi, 1)
      if (f!.res === 'abort') return route.abort('connectionrefused')
      const c = f!.res
      return route.fulfill({ status: c.status, contentType: c.raw === undefined ? 'application/json' : 'text/plain', body: c.raw ?? JSON.stringify(c.body) })
    }

    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証 八郎', email: 'e2e@example.com', system_role: 'operator', locale: 'ja', timezone: o.viewerTimezone ?? 'Asia/Tokyo', theme: o.theme ?? 'light', hue: 'blue', must_change_password: false },
        permissions: [],
        projects: [{ key: 'demo', name: 'デモの計画', roles: ['project_member'], permissions: o.permissions ?? EDIT_PERMS }],
        features: { delegation: false }, expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') {
      return reply(route, { key: 'demo', name: 'デモの計画', timezone: 'Asia/Tokyo', members: o.members ?? [], workflow: { statuses }, settings: {}, version: 1 })
    }
    if (path === '/api/v1/projects/demo/tickets') {
      if (method === 'POST') {
        const b = body as { title: string; type: string; parent_seq?: number | null }
        const t = tk(seqNext++, b.title, { type: b.type ?? 'task', parent_seq: b.parent_seq ?? null })
        w.tickets.push(t)
        return reply(route, detail(w, t), 201)
      }
      const items = url.searchParams.get('type') === 'epic' ? w.tickets.filter((t) => t.type === 'epic') : w.tickets
      return reply(route, { items: items.map((t) => listRow(t, w.tickets)), links: [], total: items.length, page: 1, per_page: 200, total_pages: 1 })
    }

    const one = /^\/api\/v1\/projects\/demo\/tickets\/(\d+)(\/.*)?$/.exec(path)
    if (one) {
      const t = ticket(Number(one[1]))
      if (!t) return reply(route, { error: { code: 'not_found', message: 'チケットが見つかりません', details: [] } }, 404)
      const rest = one[2] ?? ''
      if (rest === '') {
        if (method === 'PATCH') {
          if (req.headers()['if-match'] !== undefined && req.headers()['if-match'] !== `"${t.version}"` && req.headers()['if-match'] !== String(t.version)) {
            return reply(route, { error: { code: 'conflict', message: '他の変更と競合しました。最新の状態を読み込んでからやり直してください', details: [] } }, 409)
          }
          Object.assign(t, body as object)
          t.version++
        }
        return reply(route, detail(w, t))
      }
      if (rest === '/dod' && method === 'POST') {
        const b = body as { body: string }
        const d = { id: newId('DOD'), body: b.body, is_satisfied: false }
        t.dod.push(d)
        return reply(route, dodRow(d, t.dod.length - 1), 201)
      }
      const dm = /^\/dod\/(\w+)$/.exec(rest)
      if (dm) {
        const i = t.dod.findIndex((d) => d.id === dm[1])
        if (method === 'DELETE') { t.dod.splice(i, 1); return route.fulfill({ status: 204 }) }
        Object.assign(t.dod[i]!, body as object)
        return reply(route, dodRow(t.dod[i]!, i))
      }
      if (rest === '/references' && method === 'POST') {
        const b = body as Ref
        const r: Ref = { id: newId('REF'), kind: 'doc', url: b.url, label: b.label ?? null, note: b.note ?? null, sort_order: (t.references.filter((x) => x.kind === 'doc').length + 1) * 10, created_at: NOW + idNext }
        t.references.push(r)
        return reply(route, r, 201)
      }
      const rm = /^\/references\/(\w+)$/.exec(rest)
      if (rm) {
        const i = t.references.findIndex((r) => r.id === rm[1])
        if (method === 'DELETE') { t.references.splice(i, 1); return route.fulfill({ status: 204 }) }
        Object.assign(t.references[i]!, body as object)
        return reply(route, t.references[i])
      }
      if (rest === '/links' && method === 'POST') {
        const b = body as { target_seq: number; link_type: string; lag_days: number; lag_seconds: number }
        const l: Link = { id: newId('LNK'), source: t.seq, target: b.target_seq, link_type: b.link_type, lag_days: b.lag_days, lag_seconds: b.lag_seconds }
        w.links.push(l)
        return reply(route, linksOf(w, t.seq).find((x) => x.id === l.id), 201)
      }
      const lm = /^\/links\/(\w+)$/.exec(rest)
      if (lm) {
        const i = w.links.findIndex((l) => l.id === lm[1])
        if (method === 'DELETE') { w.links.splice(i, 1); return route.fulfill({ status: 204 }) }
        Object.assign(w.links[i]!, body as object)
        return reply(route, linksOf(w, t.seq).find((x) => x.id === lm[1]))
      }
      if (rest === '/transitions') return reply(route, { items: [] })
      return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
    }
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: 0 })
    if (path.endsWith('/calendar/days')) return reply(route, { days: [] })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  return w
}

/** バックログの上に開いた詳細（`/p/demo/tickets/:seq`） */
export const pane = (page: Page) => page.locator('.split-secondary')

export async function openDetail(page: Page, seq: number, title: string, width = 1440): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await page.goto(`/p/demo/tickets/${seq}`)
  await pane(page).getByText(title).first().waitFor()
}
