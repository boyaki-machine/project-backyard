import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, type Page, type Route } from '@playwright/test'
import { apiError, EDIT_PERMS, statuses, VIEW_PERMS } from './ticket-detail-world'

export { apiError, EDIT_PERMS, statuses, VIEW_PERMS }

/**
 * バックログ（PC。`BacklogPage`）の e2e の共通モック（pb-427）。
 *
 * **一覧・並べ替え・親の付け替え・作成・スプリントの状態を持ち、送られた要求で書き換える。**
 * 分割（pb-430）の前後で同じ spec が同じ結果になることを確かめるためのもので、
 * 画面がどの要求を送り、応答をどう出すかだけを見る。
 *
 * - 並びは `items` の配列の順がそのまま `sort_key` の順である（`move` で配列を組み替える）
 * - `move` は `If-Match` を取らない（`ApiDesign.md` 9.4）。**409/412 を返さない**。
 *   人の経路の基準は親を問わない（基準の行が他で動いても 200。`backlog-server.spec.ts` で実測）
 * - `PATCH` は `If-Match` が手元の `version` と違えば、実サーバと同じく 409 を返す
 * - `failNext`：次の1回だけ、決めた応答（または通信断）を返す
 * - `hold`：次の1回の応答を止めておく
 */

const here = dirname(fileURLToPath(import.meta.url))
/** 画面の定義から数値の定数を読む（期待値を spec に直接書かない） */
export function constIn(file: string, name: string): number {
  const src = readFileSync(join(here, '..', '..', 'src', file), 'utf8')
  const m = new RegExp(`const ${name}\\s*=\\s*(\\d+)`).exec(src)
  if (m === null) throw new Error(`${file} に ${name} が無い`)
  return Number(m[1])
}

export const ACTOR_ID = '01K00000000000000000000000'
const actor = {
  id: ACTOR_ID, kind: 'user', display_name: '検証 八郎', email: 'e2e@example.com',
  system_role: 'operator', locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue',
  must_change_password: false,
}
export const SPRINT_PERMS = [...EDIT_PERMS, 'sprint.manage']

const pad = (n: number, w = 4) => String(n).padStart(w, '0')
const T0 = Date.UTC(2026, 10, 1)

export interface Row {
  seq: number
  type: string
  title: string
  parent_seq: number | null
  status: (typeof statuses)[number]
  staged_at: number | null
  on_stage: boolean
  assignee: { id: string; kind: string; display_name: string } | null
  tags: { id: string; name: string }[]
  version: number
  closed_at: number | null
}

export function row(seq: number, title: string, o: Partial<Row> & { staged?: boolean } = {}): Row {
  const staged = o.staged ?? false
  return {
    seq, type: 'task', title, parent_seq: null, status: statuses[0]!, staged_at: staged ? T0 : null,
    on_stage: staged, assignee: null, tags: [], version: 1, closed_at: null, ...o,
  }
}

interface Sprint { id: string; name: string; goal: string | null; start_at: number | null; end_at: number | null; all_day: boolean; status: 'planned' | 'active' | 'completed'; ticket_count: number; closed_count: number }

export interface ProjectState {
  key: string
  name: string
  items: Row[]
  epics: Row[]
  sprints: Sprint[]
  tags: { id: string; name: string; color: string | null }[]
  permissions: string[]
}

export interface Sent { method: string; path: string; query: URLSearchParams; body: unknown; ifMatch?: string }

type Canned = { status: number; body?: unknown } | 'abort'

export interface BacklogWorld {
  projects: Record<string, ProjectState>
  sent: Sent[]
  writes: () => Sent[]
  /** 一覧（エピック以外）の取得だけ */
  lists: (key?: string) => Sent[]
  /** `path` はパスとクエリ（`?…`）をつないだ文字列に当てる */
  failNext: (method: string, path: RegExp, res: Canned) => void
  hold: (method: string, path: RegExp) => () => void
  /** `per_page`（既定 200）。総件数がこれを超えると、画面は「先頭 N 件」を出す */
  perPage: number
}

function listRow(r: Row, all: Row[], i: number) {
  return {
    id: `01K0000000000000000000${pad(r.seq)}`, seq: r.seq, type: r.type, title: r.title, status: r.status,
    priority: null, assignee: r.assignee, reporter: null, working_agent: null, parent_seq: r.parent_seq,
    has_children: all.some((x) => x.parent_seq === r.seq), sort_key: `0|${pad(i, 6)}:`,
    staged_at: r.staged_at, on_stage: r.on_stage, tags: r.tags, sprint: null, estimate_point: null,
    estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null,
    start_at: null, due_at: null, all_day: true, no_overlap: false, start_pinned: false, due_pinned: false,
    closed_at: r.closed_at, version: r.version, created_at: T0, updated_at: T0,
  }
}

function detail(p: ProjectState, r: Row) {
  const all = [...p.items, ...p.epics]
  const brief = (x: Row) => ({ seq: x.seq, title: x.title, type: x.type, status: x.status, assignee: null })
  const parent = r.parent_seq === null ? null : all.find((x) => x.seq === r.parent_seq)
  return {
    ...listRow(r, all, 0), body_md: '', parent: parent ? brief(parent) : null, epic: null,
    children: all.filter((x) => x.parent_seq === r.seq).map(brief), dod: [], links: [], references: [],
    comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {},
    delegation: null,
  }
}

/** 一覧の取得条件のうち、spec が結果の件数で確かめるものだけを当てる */
function filtered(p: ProjectState, q: URLSearchParams): Row[] {
  let items = p.items
  const types = (q.get('type') ?? '').split(',').filter(Boolean)
  if (types.length > 0) items = items.filter((r) => types.includes(r.type))
  const kw = q.get('q')
  if (kw) items = items.filter((r) => r.title.includes(kw) || `${p.key}-${r.seq}` === kw)
  const st = q.get('status')
  if (st) items = items.filter((r) => st.split(',').includes(r.status.key))
  const as = q.get('assignee')
  if (as === 'me') items = items.filter((r) => r.assignee?.id === ACTOR_ID)
  else if (as === 'none') items = items.filter((r) => r.assignee === null)
  else if (as) items = items.filter((r) => r.assignee?.id === as)
  const parents = (q.get('parent') ?? '').split(',').filter(Boolean).map(Number)
  if (parents.length > 0) {
    const under = (r: Row): boolean => r.parent_seq !== null && (parents.includes(r.parent_seq) || under(p.items.find((x) => x.seq === r.parent_seq) ?? row(0, '')))
    items = items.filter(under)
  }
  if (q.get('staged') === 'true') items = items.filter((r) => r.on_stage)
  return items
}

/** 部分木（自分と子孫）。配下は親と一緒に段を移る（9.4.1） */
function subtree(items: Row[], seq: number): Row[] {
  const out = items.filter((r) => r.seq === seq)
  for (let i = 0; i < out.length; i++) out.push(...items.filter((r) => r.parent_seq === out[i]!.seq))
  return out
}

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

export async function mockBacklogWorld(page: Page, demo: Partial<ProjectState> & { items: Row[] }, alt: Partial<ProjectState> = {}): Promise<BacklogWorld> {
  const fails: { method: string; path: RegExp; res: Canned }[] = []
  const holds: { method: string; path: RegExp; gate: Promise<void> }[] = []
  const project = (key: string, name: string, o: Partial<ProjectState>): ProjectState => ({
    key, name, items: [], epics: [], sprints: [], tags: [], permissions: EDIT_PERMS, ...o,
  })
  const w: BacklogWorld = {
    projects: { demo: project('demo', 'デモの計画', demo), alt: project('alt', '別の計画', { items: [row(1, '別の計画の行')], ...alt }) },
    sent: [],
    writes: () => w.sent.filter((s) => s.method !== 'GET'),
    lists: (key = 'demo') => w.sent.filter((s) => s.method === 'GET' && s.path === `/api/v1/projects/${key}/tickets` && s.query.get('type') !== 'epic'),
    failNext: (method, path, res) => { fails.push({ method, path, res }) },
    hold: (method, path) => {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      holds.push({ method, path, gate })
      return release
    },
    perPage: 200,
  }
  let seqNext = 900

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    const body: unknown = method !== 'GET' && req.postData() ? req.postDataJSON() : undefined
    w.sent.push({ method, path, query: url.searchParams, body, ifMatch: req.headers()['if-match'] })

    // 取得の条件まで含めて当てる（一覧とエピックの取得は同じパスで、クエリだけが違う）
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
        actor, permissions: [],
        projects: Object.values(w.projects).map((p) => ({ key: p.key, name: p.name, roles: ['project_member'], permissions: p.permissions })),
        features: { delegation: false }, expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: 0 })
    const pm = /^\/api\/v1\/projects\/(\w+)(\/.*)?$/.exec(path)
    const p = pm ? w.projects[pm[1]!] : undefined
    if (!pm || !p) return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
    const rest = pm[2] ?? ''
    if (rest === '') {
      return reply(route, {
        key: p.key, name: p.name, timezone: 'Asia/Tokyo', settings: {}, version: 1, workflow: { statuses },
        members: [{ actor_id: ACTOR_ID, kind: 'user', display_name: actor.display_name, roles: ['project_member'] }],
      })
    }
    if (rest === '/tickets' && method === 'GET') {
      if (url.searchParams.get('type') === 'epic') {
        const epics = p.epics.filter((e) => url.searchParams.get('retired') === 'true' || e.closed_at === null)
        return reply(route, { items: epics.map((e, i) => listRow(e, p.epics, i)), total: epics.length, page: 1, per_page: 200, total_pages: 1 })
      }
      const items = filtered(p, url.searchParams)
      const all = [...p.items, ...p.epics]
      return reply(route, {
        items: items.slice(0, w.perPage).map((r) => listRow(r, all, p.items.indexOf(r))),
        total: items.length, page: 1, per_page: w.perPage, total_pages: Math.max(1, Math.ceil(items.length / w.perPage)),
      })
    }
    if (rest === '/tickets' && method === 'POST') {
      const b = body as { title: string; type: string; parent_seq?: number | null }
      const r = row(seqNext++, b.title, { type: b.type, parent_seq: b.parent_seq ?? null })
      if (r.type === 'epic') p.epics.push(r)
      else p.items.push(r)
      return reply(route, detail(p, r), 201)
    }
    const mv = /^\/tickets\/(\d+)\/move$/.exec(rest)
    if (mv) {
      const b = body as { before_seq?: number; after_seq?: number; position?: 'first' | 'last'; staged?: boolean; parent_seq?: null }
      const src = p.items.find((r) => r.seq === Number(mv[1]))
      if (!src) return reply(route, { error: { code: 'not_found', message: 'チケットが見つかりません', details: [] } }, 404)
      const moving = subtree(p.items, src.seq)
      if (b.staged !== undefined) for (const r of moving) { r.on_stage = b.staged; if (r === src) r.staged_at = b.staged ? T0 + 1 : null }
      if (b.parent_seq === null) src.parent_seq = null
      p.items = p.items.filter((r) => r !== src)
      let at: number
      if (b.position !== undefined) {
        const stage = b.staged ?? src.on_stage
        const same = p.items.filter((r) => r.on_stage === stage)
        at = same.length === 0 ? (stage ? 0 : p.items.length)
          : b.position === 'first' ? p.items.indexOf(same[0]!) : p.items.indexOf(same.at(-1)!) + 1
      } else {
        const ref = p.items.findIndex((r) => r.seq === (b.before_seq ?? b.after_seq))
        at = b.before_seq !== undefined ? ref : ref + 1
      }
      p.items.splice(at, 0, src)
      src.version++
      return reply(route, { seq: src.seq, sort_key: `0|${pad(at, 6)}:`, staged_at: src.staged_at, version: src.version, rebalanced: false })
    }
    const one = /^\/tickets\/(\d+)$/.exec(rest)
    if (one) {
      const r = [...p.items, ...p.epics].find((x) => x.seq === Number(one[1]))
      if (!r) return reply(route, { error: { code: 'not_found', message: 'チケットが見つかりません', details: [] } }, 404)
      if (method === 'PATCH') {
        const m = req.headers()['if-match']
        if (m !== `"${r.version}"`) return reply(route, { error: { code: 'conflict', message: '他の変更と競合しました。最新の状態を読み込んでからやり直してください', details: [] } }, 409)
        Object.assign(r, body as object)
        r.version++
      }
      return reply(route, detail(p, r))
    }
    if (rest === '/tags') return reply(route, { items: p.tags })
    if (rest === '/sprints') return reply(route, { items: p.sprints })
    if (rest === '/sprints/start' && method === 'POST') {
      const b = body as { name: string; goal?: string | null; start_at?: number | null; end_at?: number | null; all_day?: boolean }
      const sp: Sprint = { id: `01KSPRINT${pad(p.sprints.length + 1, 17)}`, name: b.name, goal: b.goal ?? null, start_at: b.start_at ?? null, end_at: b.end_at ?? null, all_day: b.all_day ?? true, status: 'active', ticket_count: p.items.filter((r) => r.on_stage).length, closed_count: 0 }
      p.sprints.push(sp)
      return reply(route, sp, 201)
    }
    const fin = /^\/sprints\/(\w+)\/finish$/.exec(rest)
    if (fin) {
      const sp = p.sprints.find((s) => s.id === fin[1])!
      sp.status = 'completed'
      for (const r of p.items) { r.on_stage = false; r.staged_at = null }
      return reply(route, sp)
    }
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  return w
}

/** 失敗の応答に載せた message（通信断は null） */
export function messageOf(res: ReturnType<typeof apiError>): string | null {
  return res === 'abort' ? null : (res.body as { error: { message: string } }).error.message
}

// ── 画面の見方 ──────────────────────────────────────────────────

export const sections = (page: Page) => page.locator('.group-section')
export const onstage = (page: Page) => sections(page).first()
export const backlogSection = (page: Page) => sections(page).last()
export const rowOf = (page: Page, title: string) =>
  page.locator('.row').filter({ has: page.getByRole('link', { name: title, exact: true }) })
/** 画面に出ている行の題名を、上から順に */
export const titles = (scope: ReturnType<Page['locator']>) => scope.locator('.row .title-text').allTextContents()

/** 一覧の取得（エピックの取得を除く）に当たる正規表現 */
export const LIST = (key = 'demo') => new RegExp(`/projects/${key}/tickets\\?(?=.*search_mode=backlog)`)

export async function openBacklog(page: Page, query = '', width = 1440): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await page.goto(`/p/demo/backlog${query}`)
  await expect(page.getByRole('heading', { level: 1, name: 'バックログ' })).toBeVisible()
}

/**
 * 行を本物のドラッグで落とす。**ちょうどの px で落とさない**（端数を混ぜる）。
 * `y` は相手の行の高さに対する割合（上 1/4・中央 1/2・下 1/4。`lib/dnd.ts` の `zoneOf`）。
 */
export async function dragRow(page: Page, from: string, to: ReturnType<Page['locator']>, y: number): Promise<void> {
  const box = (await to.boundingBox())!
  await rowOf(page, from).dragTo(to, { targetPosition: { x: box.width * 0.41 + 0.37, y: box.height * y + 0.29 } })
}
