<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import BottomSheet from '../components/mobile/BottomSheet.vue'
import ChipRow from '../components/mobile/ChipRow.vue'
import EditModeButton from '../components/mobile/EditModeButton.vue'
import MobileTicketDetail from '../components/mobile/MobileTicketDetail.vue'
import SegmentedControl from '../components/mobile/SegmentedControl.vue'
import { ApiError } from '../api/client'
import * as calendarApi from '../api/calendar'
import type { ProjectCalendarDay } from '../api/calendar'
import { readGanttSnap } from '../api/projects'
import * as tagsApi from '../api/tags'
import type { Tag } from '../api/tags'
import * as ticketsApi from '../api/tickets'
import { backlogTicketTypes, statusCategoryLabels, statusCategoryOrder, statusMarks } from '../api/tickets'
import type { StatusCategory, Ticket, TicketDetail } from '../api/tickets'
import { useEditMode } from '../composables/useEditMode'
import { currentTimezone, planInstant } from '../lib/datetime'
import { planAt } from '../lib/gantt/edit'
import type { EditKind, EditOp, Plan } from '../lib/gantt/edit'
import { buildRows, spanOf, timeRange, toItems } from '../lib/gantt/model'
import type { GItem } from '../lib/gantt/model'
import { rangeLabel } from '../lib/gantt/render'
import { DAY, days, hm, md, wall, wallParts, ymd } from '../lib/gantt/time'
import type { DayTick } from '../lib/gantt/time'
import { calendarStyle, edgeStep, MOBILE_ZOOMS, pinch, stepSpan, tOf, xOf, zoomOf } from '../lib/mobileGantt'
import type { MobileZoom, Span } from '../lib/mobileGantt'
import { uiText } from '../locales/ui'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'
import { useUiStore } from '../stores/ui'

/**
 * ガントのモバイル表示（`GuiDesign.md` 2.7.6）。PC の `GanttPage`（5.14）と URL・API・権限を共有し、
 * 出し方だけを変える。`TicketViewsPage` がモバイル表示のときにこちらを出す。
 *
 * - **画面の向きによらず、時間を横に流す。** チケット名の列（118px）は横に送っても左に残り、押すと詳細
 * - 帯は 5.14「帯」の描き分けのまま縮める（高さ 12px・四隅の鉤括弧・未着手は斜線・レビュー中は破線・
 *   角を立てる・右に番号と期間）。土日祝の塗りと「今」の線も 5.14 のまま
 * - **帯を押すと**、開始と期日を `−` `＋` で1日ずつ動かすシート（ドラッグの代わり）
 * - **`編集` の間だけ**帯の両端に掴みしろ（22×38px）を出し、ドラッグで動かす（5.14「編集」の規則の
 *   まま：吸着・終日と時刻付き・応答までは破線・409 は取り直して知らせる）
 * - `日` / `週` / `月` の切替と、2本指のピンチ（指の中点の下の時刻を動かさない）
 * - 絞り込みは PC のガントと同じクエリ（`staged=true`・`sprint=active`・`status_category`）をチップで
 *
 * **依存線・スプリントの枠・グループ化・ツリーの開閉・依存を引く操作・袖章は出さない**（PC の画面で扱う）。
 * 行はツリーの並びのまま字下げだけする。
 *
 * 描くのは DOM の箱である（PC の `render.ts` の SVG は PC の寸法とマウスの操作に結びついている）。
 * 行の組み立て・時間の計算・吸着とドラッグの計算は PC の `lib/gantt` をそのまま使う。
 */
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const projectStore = useProjectStore()
const ui = useUiStore()
const edit = useEditMode()

/** チケット名の列の幅（2.7.6） */
const NAMEW = 118
/** 行の高さ。押せる大きさ（44px）を保つ */
const ROWH = 44
/** 時間軸のヘッダの高さ（年月の段＋日付の段） */
const HEADH = 36
/** マイルストーン（`[┄` / `┄]`）の破線の長さ（5.14 と同じ） */
const TAIL = 28
const fns = { wall, wallParts }

const projectKey = computed(() => String(route.params.key ?? ''))
const canEdit = computed(() => auth.canInProject(projectKey.value, 'ticket.edit'))
const baseTz = computed(() => projectStore.planTimezone)
const viewTz = computed(() => currentTimezone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
const calStyle = computed(() => calendarStyle(viewTz.value))
const snapUnit = computed(() => readGanttSnap(projectStore.current?.settings))

const detailSeq = computed<number | null>(() => {
  const s = Number(route.params.seq)
  return Number.isInteger(s) && s > 0 ? s : null
})
const sideBySide = computed(() => ui.mobileLayout === 'tablet-landscape')
const ganttShown = computed(() => sideBySide.value || detailSeq.value === null)

// ── URL クエリ（PC の 5.14 と同じ名前）──────────────────────────

function queryValue(name: string): string {
  const v = route.query[name]
  return typeof v === 'string' ? v : ''
}

const ganttQuery = computed<Record<string, string>>(() => {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    if (k !== 'from' && typeof v === 'string' && v !== '') q[k] = v
  }
  return q
})

function setQuery(patch: Record<string, string>): void {
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries({ ...route.query, ...patch })) {
    if (typeof v === 'string' && v !== '') next[k] = v
  }
  void router.replace({ path: route.path, query: next })
}

/** 予定期間は URL では日付のまま持ち、API へは基準タイムゾーンの半開区間で送る（PC と同じ） */
function plannedParam(date: string, isEnd: boolean): string | undefined {
  const ms = date === '' ? null : planInstant(date, baseTz.value, isEnd)
  return ms === null ? undefined : String(ms)
}

// ── データ ───────────────────────────────────────────────────

const tickets = ref<Ticket[]>([])
const total = ref(0)
const loading = ref(false)
const loaded = ref(false)
const error = ref<string | null>(null)
const tags = ref<Tag[]>([])
const epics = ref<Ticket[]>([])
const members = computed(() => projectStore.current?.members ?? [])
let fetchSeq = 0

const now = ref(Date.now())
let nowTimer: ReturnType<typeof setInterval> | undefined

function messageOf(e: unknown): string {
  return e instanceof ApiError ? (e.details[0]?.message ?? e.message) : uiText('予期しないエラーが発生しました')
}

async function loadTickets(): Promise<void> {
  const mine = ++fetchSeq
  const key = projectKey.value
  if (key === '') return
  loading.value = true
  error.value = null
  try {
    const open = queryValue('open')
    const res = await ticketsApi.listTickets(key, {
      view: 'gantt',
      type: backlogTicketTypes.join(','),
      parent: queryValue('parent'),
      tag: queryValue('tag'),
      status: queryValue('status'),
      status_category: queryValue('status_category'),
      open: open === 'true' || open === 'false' ? open : undefined,
      planned_from: plannedParam(queryValue('planned_from'), false),
      planned_to: plannedParam(queryValue('planned_to'), true),
      staged: queryValue('staged') === 'true' ? 'true' : undefined,
      sprint: queryValue('sprint') === 'active' ? 'active' : undefined,
      sort: 'sort_key',
      order: 'asc',
    })
    if (mine !== fetchSeq) return
    const first = !loaded.value
    tickets.value = res.items
    total.value = res.total
    loaded.value = true
    void loadCalendar()
    if (first) {
      await nextTick()
      scrollToToday()
    }
  } catch (e) {
    if (mine !== fetchSeq) return
    error.value = messageOf(e)
    tickets.value = []
  } finally {
    if (mine === fetchSeq) loading.value = false
  }
}

async function loadVocabulary(): Promise<void> {
  const key = projectKey.value
  const [t, e] = await Promise.allSettled([tagsApi.listTags(key), ticketsApi.listTickets(key, { type: 'epic' })])
  if (t.status === 'fulfilled') tags.value = t.value.items
  if (e.status === 'fulfilled') epics.value = e.value.items
}

/** 取得の鍵。詳細の開閉（パスと `from`）では取り直さない */
const fetchKey = computed(() => `${projectKey.value}?${new URLSearchParams(ganttQuery.value).toString()}`)
watch(fetchKey, () => void loadTickets(), { immediate: true })
watch(projectKey, () => void loadVocabulary(), { immediate: true })
onMounted(() => {
  void projectStore.fetchCurrent(projectKey.value)
  nowTimer = setInterval(() => (now.value = Date.now()), 60_000)
})
onUnmounted(() => {
  projectStore.clearCurrent()
  clearInterval(nowTimer)
})
watch(projectKey, (key) => void projectStore.fetchCurrent(key))

// ── 休日（5.14「土日祝」。失敗しても土日だけで塗る）─────────────────

const calendarDays = ref(new Map<string, ProjectCalendarDay>())
const calendarLoaded = ref(false)
let calendarRange = ''

async function loadCalendar(): Promise<void> {
  const key = projectKey.value
  const tz = baseTz.value
  const end = range.value.t1 + DAY
  const want = `${key}|${tz}|${ymd(tz, range.value.t0)}|${ymd(tz, end)}`
  if (want === calendarRange) return
  calendarRange = want
  try {
    const out = new Map<string, ProjectCalendarDay>()
    const p = wallParts(tz, range.value.t0)
    // 1回 1,098日まで（`ApiDesign.md` 5.8.5）
    for (let i = 0; ; i += 1098) {
      const a = wall(tz, p.y, p.m, p.d + i)
      if (a > end) break
      const b = Math.min(wall(tz, p.y, p.m, p.d + i + 1098), end)
      const res = await calendarApi.listDays(key, ymd(tz, a), ymd(tz, b))
      for (const d of res.days) out.set(d.day, d)
      if (b >= end) break
    }
    if (calendarRange !== want) return
    calendarDays.value = out
    calendarLoaded.value = true
  } catch {
    if (calendarRange === want) calendarRange = ''
  }
}

function dayKey(d: DayTick): string {
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`
}

function dayKind(d: DayTick): '' | 'sat' | 'sun' | 'hol' {
  const weekend = d.wd === 6 ? 'sat' : d.wd === 0 ? 'sun' : ''
  if (!calendarLoaded.value) return weekend
  const entry = calendarDays.value.get(dayKey(d))
  if (!entry || !entry.is_holiday) return ''
  if (entry.reason === 'weekend') return weekend === '' ? 'sun' : weekend
  return 'hol'
}

// ── 行と時間軸 ─────────────────────────────────────────────────

/** 編集中・応答待ちの予定（帯をこの予定で描く） */
const override = ref(new Map<number, Plan>())
const pending = ref(new Set<number>())

const items = computed(() => toItems(tickets.value, now.value))
const rows = computed(() =>
  buildRows(
    tickets.value,
    items.value,
    '',
    { projectKey: projectKey.value, tickets: tickets.value, epics: epics.value, tags: tags.value, sprints: [], members: members.value, statuses: projectStore.current?.workflow?.statuses ?? [] },
    new Set(),
    new Set(),
  ).flatMap((r) => (r.kind === 'ticket' ? [{ item: r.item, depth: Math.min(r.depth, 5) }] : [])),
)

/** 時間軸の範囲。基準の0時に揃える（日の塗りと目盛りの境を合わせる） */
const range = computed(() => {
  const r = timeRange(items.value.values(), now.value)
  const tz = baseTz.value
  const a = wallParts(tz, r.t0)
  const b = wallParts(tz, r.t1)
  return { t0: wall(tz, a.y, a.m, a.d), t1: wall(tz, b.y, b.m, b.d + 1) }
})

const ppd = ref<number>(MOBILE_ZOOMS[0].ppd)
const trackW = computed(() => Math.ceil(xOf(range.value.t1, range.value.t0, ppd.value)))
const x = (t: number) => xOf(t, range.value.t0, ppd.value)

const dayTicks = computed(() => days(baseTz.value, range.value.t0, range.value.t1))

/** 土日祝の塗り（平日は描かない） */
const fills = computed(() =>
  dayTicks.value.flatMap((d) => {
    const kind = dayKind(d)
    return kind === '' ? [] : [{ key: d.t, kind, left: x(d.t), width: Math.max(1, x(d.tn) - x(d.t)) }]
  }),
)

/**
 * 目盛り。下の段は `日`（1日の幅 20px 以上）なら日付、`週` なら週の頭（月曜）の `月/日`、`月` なら月の頭の
 * `◯月`。上の段は年月（`月` では年）。PC の 5.14「拡大縮小」の目盛りを2段に縮めたもの。
 */
const ticks = computed(() => {
  const low: { key: number; left: number; text: string; we: boolean }[] = []
  const high: { key: number; left: number; text: string }[] = []
  for (const d of dayTicks.value) {
    const left = x(d.t)
    if (ppd.value >= 20) low.push({ key: d.t, left, text: String(d.d), we: d.wd === 0 || d.wd === 6 })
    else if (ppd.value >= 7) {
      if (d.wd === 1) low.push({ key: d.t, left, text: `${d.m}/${d.d}`, we: false })
    } else if (d.d === 1) low.push({ key: d.t, left, text: uiText('{value0}月', { value0: d.m }), we: false })
    if (ppd.value >= 7 ? d.d === 1 : d.d === 1 && d.m === 1) high.push({ key: d.t, left, text: ppd.value >= 7 ? `${d.y}-${String(d.m).padStart(2, '0')}` : String(d.y) })
  }
  return { low, high }
})

interface BarView {
  kind: 'bar' | 'start' | 'end' | 'roll'
  left: number
  width: number
  labelLeft: number
}

/** いま描く予定（ドラッグ中・応答待ちは override） */
function planOf(it: GItem): GItem {
  const o = override.value.get(it.seq)
  return o ? { ...it, s: o.s, e: o.e, allDay: o.allDay } : it
}

function barOf(it0: GItem): BarView | null {
  const it = planOf(it0)
  const sp = spanOf(it)
  if (sp === null) return null
  if (sp.roll) {
    const left = x(sp.s!)
    const width = Math.max(3, x(sp.e!) - left)
    return { kind: 'roll', left, width, labelLeft: left + width + 6 }
  }
  if (sp.s !== null && sp.e !== null) {
    const left = x(sp.s)
    const width = Math.max(3, x(sp.e) - left)
    return { kind: 'bar', left, width, labelLeft: left + width + 8 }
  }
  if (sp.s !== null) return { kind: 'start', left: x(sp.s), width: TAIL, labelLeft: x(sp.s) + TAIL + 6 }
  return { kind: 'end', left: x(sp.e!) - TAIL, width: TAIL, labelLeft: x(sp.e!) + 6 }
}

function labelOf(it0: GItem): string {
  const it = planOf(it0)
  const sp = spanOf(it)
  if (sp === null) return ''
  if (sp.roll) return `${uiText('配下')} ${md(baseTz.value, sp.s!)}–${md(baseTz.value, sp.e! - 1)}`
  return rangeLabel(it, baseTz.value, viewTz.value)
}

// ── スクロール・拡大縮小 ─────────────────────────────────────────

const scroller = useTemplateRef<HTMLElement>('scroller')

/** 時間軸として見えている幅（チケット名の列を除く） */
function trackViewW(): number {
  return Math.max(1, (scroller.value?.clientWidth ?? 0) - NAMEW)
}

/** 「今」を、時間軸の見えている幅の 30% の位置へ送る（PC の `[今日]` と同じ） */
function scrollToToday(): void {
  const el = scroller.value
  if (!el) return
  el.scrollLeft = Math.max(0, x(now.value) - trackViewW() * 0.3)
}

/** 1日の幅を変え、`center`（時間軸の見えている部分の左端から）の下の時刻を保つ */
async function setPpd(next: number, center = trackViewW() / 2): Promise<void> {
  const el = scroller.value
  const r = pinch({ ppd: ppd.value, dist: 1, scrollLeft: el?.scrollLeft ?? 0 }, next / ppd.value, center)
  ppd.value = r.ppd
  await nextTick()
  if (el) el.scrollLeft = r.scrollLeft
}

const zoomOptions = computed(() => [
  { value: 'day', label: uiText('日') },
  { value: 'week', label: uiText('週') },
  { value: 'month', label: uiText('月') },
])

const zoomModel = computed({
  get: () => zoomOf(ppd.value) ?? '',
  set: (v: string) => {
    const z = MOBILE_ZOOMS.find((m) => m.key === (v as MobileZoom))
    if (!z) return
    // 「今」が見えていれば「今」を、見えていなければ中央を中心にする（PC の段階のボタンと同じ）
    const el = scroller.value
    const nowX = x(now.value) - (el?.scrollLeft ?? 0)
    void setPpd(z.ppd, nowX >= 0 && nowX <= trackViewW() ? nowX : trackViewW() / 2)
  },
})

// 2本指のピンチ。ブラウザの拡大は止め（`touch-action: pan-x pan-y`）、指の中点の下の時刻を保つ
let pinchStart: { ppd: number; dist: number; scrollLeft: number } | null = null

function touchDist(e: TouchEvent): number {
  const [a, b] = [e.touches[0]!, e.touches[1]!]
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

function onTouchStart(e: TouchEvent): void {
  if (e.touches.length !== 2 || drag.value) return
  pinchStart = { ppd: ppd.value, dist: touchDist(e), scrollLeft: scroller.value?.scrollLeft ?? 0 }
}

function onTouchMove(e: TouchEvent): void {
  if (!pinchStart || e.touches.length !== 2) return
  e.preventDefault()
  const el = scroller.value
  if (!el) return
  const mid = (e.touches[0]!.clientX + e.touches[1]!.clientX) / 2
  const center = mid - el.getBoundingClientRect().left - NAMEW
  const r = pinch(pinchStart, touchDist(e), center)
  ppd.value = r.ppd
  void nextTick(() => {
    el.scrollLeft = r.scrollLeft
  })
}

function onTouchEnd(e: TouchEvent): void {
  if (e.touches.length < 2) pinchStart = null
}

// ── 絞り込みのチップ（PC のガントと同じクエリ）──────────────────────

const category = computed(() => queryValue('status_category') as StatusCategory | '')

const chips = computed(() => [
  { id: 'staged', label: uiText('オンステージ'), pressed: queryValue('staged') === 'true' },
  { id: 'sprint', label: uiText('スプリント中'), pressed: queryValue('sprint') === 'active' },
  ...statusCategoryOrder.map((c) => ({ id: `cat:${c}`, label: `${statusMarks[c]} ${statusCategoryLabels[c]}`, pressed: category.value === c })),
])

function onChip(id: string): void {
  if (id === 'staged') setQuery({ staged: queryValue('staged') === 'true' ? '' : 'true' })
  else if (id === 'sprint') setQuery({ sprint: queryValue('sprint') === 'active' ? '' : 'active' })
  else if (id.startsWith('cat:')) {
    const c = id.slice(4)
    // 状態は排他。PC の「状態」の箱と同じく、他の状態の条件（status・open）は外す
    setQuery({ status_category: category.value === c ? '' : c, status: '', open: '' })
  }
}

// ── 詳細 ─────────────────────────────────────────────────────

let savedScroll = { left: 0, top: 0 }

function openTicket(seq: number): void {
  if (edit.editing.value) return
  const to = { path: `/p/${projectKey.value}/tickets/${seq}`, query: { ...ganttQuery.value, from: 'gantt' } }
  if (sideBySide.value) {
    void router.replace(to)
    return
  }
  savedScroll = { left: scroller.value?.scrollLeft ?? 0, top: scroller.value?.scrollTop ?? 0 }
  void router.push(to)
}

/** 詳細から戻ったら、控えたスクロール位置へ戻す（ガントを隠している間に枠が 0 へ戻る） */
watch(detailSeq, async (nowSeq, before) => {
  if (sideBySide.value || nowSeq !== null || before === null) return
  await nextTick()
  const el = scroller.value
  if (el) {
    el.scrollLeft = savedScroll.left
    el.scrollTop = savedScroll.top
  }
})

function replaceTicket(next: Ticket | TicketDetail): void {
  tickets.value = tickets.value.map((t) => (t.seq === next.seq ? { ...t, ...next } : t))
}

// ── 帯を押す：開始と期日を1日ずつ動かすシート ───────────────────────

const sheetSeq = ref<number | null>(null)
const sheetSpan = ref<Span>({ s: null, e: null })
const sheetBusy = ref(false)
const sheetError = ref<string | null>(null)
const sheetItem = computed(() => (sheetSeq.value === null ? null : (items.value.get(sheetSeq.value) ?? null)))

function openSheet(it: GItem): void {
  if (edit.editing.value) return
  sheetSeq.value = it.seq
  sheetSpan.value = { s: it.s, e: it.e }
  sheetError.value = null
}

function step(end: 's' | 'e', n: number): void {
  const next = stepSpan(sheetSpan.value, end, n, baseTz.value, fns)
  if (next) sheetSpan.value = next
}

/** 端の表示。終日の期日は1日戻して出す（7.5）。時刻付きは見る人の時刻 */
function endText(end: 's' | 'e'): string {
  const it = sheetItem.value
  const v = sheetSpan.value[end]
  if (!it || v === null) return '—'
  if (!it.allDay) return `${md(viewTz.value, v)} ${hm(viewTz.value, v)}`
  return ymd(baseTz.value, end === 'e' ? v - 1 : v)
}

const sheetChanged = computed(() => {
  const it = sheetItem.value
  return it !== null && (it.s !== sheetSpan.value.s || it.e !== sheetSpan.value.e)
})

async function saveSheet(): Promise<void> {
  const it = sheetItem.value
  if (!it || !sheetChanged.value || sheetBusy.value) return
  sheetBusy.value = true
  sheetError.value = null
  try {
    const patch: { start_at?: number | null; due_at?: number | null } = {}
    if (it.s !== sheetSpan.value.s) patch.start_at = sheetSpan.value.s
    if (it.e !== sheetSpan.value.e) patch.due_at = sheetSpan.value.e
    replaceTicket(await ticketsApi.updateTicket(projectKey.value, it.seq, it.ticket.version, patch))
    sheetSeq.value = null
  } catch (e) {
    sheetError.value = messageOf(e)
  } finally {
    sheetBusy.value = false
  }
}

function openFromSheet(): void {
  const seq = sheetSeq.value
  sheetSeq.value = null
  if (seq !== null) openTicket(seq)
}

// ── 編集モード：掴みしろとドラッグ（5.14「編集」の規則のまま）──────────────

/** 本体の上の通知の行（409 と失敗。トーストにしない。6.4）。次の編集を始めたら消す */
const notice = ref<string | null>(null)

interface Drag {
  seq: number
  op: EditOp
  pointerId: number
  x0: number
  moved: boolean
}
const drag = ref<Drag | null>(null)
/** 動かさずに離したら動かさない（3px 未満はクリック。5.14） */
const MOVE_PX = 3

function timeAt(clientX: number): number {
  const el = scroller.value!
  return tOf(clientX - el.getBoundingClientRect().left - NAMEW + el.scrollLeft, range.value.t0, ppd.value)
}

function onGrab(e: PointerEvent, it: GItem, kind: EditKind): void {
  if (!edit.editing.value || !canEdit.value || pending.value.has(it.seq)) return
  e.preventDefault()
  e.stopPropagation()
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  notice.value = null
  const p = planOf(it)
  drag.value = { seq: it.seq, op: { kind, s0: p.s, e0: p.e, allDay0: p.allDay, t0: timeAt(e.clientX) }, pointerId: e.pointerId, x0: e.clientX, moved: false }
}

function onDragMove(e: PointerEvent): void {
  const d = drag.value
  if (!d || e.pointerId !== d.pointerId) return
  if (!d.moved && Math.abs(e.clientX - d.x0) < MOVE_PX) return
  d.moved = true
  // 枠の左右の端 32px に寄せたら横へ送る（離れた日付へ運ぶため）
  const el = scroller.value!
  const rect = el.getBoundingClientRect()
  const stepX = edgeStep(e.clientX, rect.left + NAMEW, rect.right)
  if (stepX !== 0) el.scrollLeft += stepX
  const plan = planAt(d.op, timeAt(e.clientX), baseTz.value, snapUnit.value)
  override.value = new Map(override.value).set(d.seq, plan)
}

async function onDragEnd(e: PointerEvent): Promise<void> {
  const d = drag.value
  if (!d || e.pointerId !== d.pointerId) return
  drag.value = null
  const plan = override.value.get(d.seq)
  const it = items.value.get(d.seq)
  if (!d.moved || !plan || !it || (plan.s === it.s && plan.e === it.e && plan.allDay === it.allDay)) {
    clearOverride(d.seq)
    return
  }
  pending.value = new Set(pending.value).add(d.seq)
  try {
    replaceTicket(
      await ticketsApi.updateTicket(projectKey.value, d.seq, it.ticket.version, { start_at: plan.s, due_at: plan.e, all_day: plan.allDay }),
    )
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      // 上書きしない。取り直して最新の位置に戻し、通知の行で知らせる（5.14「送り方と見え方」）
      try {
        replaceTicket(await ticketsApi.getTicket(projectKey.value, d.seq))
      } catch {
        /* 取り直せなくても、元の位置に戻すだけにする */
      }
      notice.value = uiText('{value0}-{value1} は他の人が先に更新していました。最新の予定を表示しています', { value0: projectKey.value, value1: d.seq })
    } else {
      notice.value = messageOf(err)
    }
  } finally {
    const p = new Set(pending.value)
    p.delete(d.seq)
    pending.value = p
    clearOverride(d.seq)
  }
}

function clearOverride(seq: number): void {
  const m = new Map(override.value)
  m.delete(seq)
  override.value = m
}

function onDragCancel(e: PointerEvent): void {
  const d = drag.value
  if (!d || e.pointerId !== d.pointerId) return
  drag.value = null
  clearOverride(d.seq)
}
</script>

<template>
  <div class="mg" :class="{ side: sideBySide, editing: edit.editing.value }" :data-cal="calStyle" data-testid="mobile-gantt">
    <EditModeButton v-if="canEdit && ganttShown" v-model="edit.editing.value" kind="edit" />

    <section v-show="ganttShown" class="gantt-pane">
      <div class="toolbar">
        <ChipRow :chips="chips" :label="$ui('絞り込み')" data-testid="gantt-chips" @toggle="onChip" />
        <div class="zoom-row">
          <SegmentedControl v-model="zoomModel" :options="zoomOptions" :label="$ui('拡大縮小')" data-testid="gantt-zoom" />
          <button type="button" class="today-btn" data-testid="gantt-today" @click="scrollToToday">{{ $ui('今日') }}</button>
        </div>
      </div>
      <p v-if="error" class="error" role="alert" data-testid="gantt-error">{{ error }}</p>
      <p v-if="notice" class="notice" role="status" data-testid="gantt-notice">
        <span>{{ notice }}</span>
        <button type="button" class="x" :aria-label="$ui('閉じる')" @click="notice = null">✕</button>
      </p>
      <p v-if="edit.editing.value" class="hint">{{ $ui('帯の両端の掴みしろか帯の中をドラッグで動かします。終わったら「完了」') }}</p>
      <p v-else-if="loaded && rows.length > 0" class="hint">{{ $ui('チケット名を押すと詳細、帯を押すと日付を直せます') }}</p>

      <div
        ref="scroller"
        class="gscroll"
        data-testid="gantt-scroll"
        @touchstart="onTouchStart"
        @touchmove="onTouchMove"
        @touchend="onTouchEnd"
        @touchcancel="onTouchEnd"
      >
        <div class="gin" :style="{ width: `${NAMEW + trackW}px`, '--namew': `${NAMEW}px`, '--rowh': `${ROWH}px`, '--headh': `${HEADH}px` }">
          <div class="fills" aria-hidden="true">
            <div v-for="f in fills" :key="f.key" class="fill" :class="f.kind" :style="{ left: `${f.left}px`, width: `${f.width}px` }"></div>
          </div>

          <div class="ghead">
            <div class="gname-h">{{ $ui('チケット') }}</div>
            <div class="gtrack-h" :style="{ width: `${trackW}px` }">
              <span v-for="h in ticks.high" :key="`h${h.key}`" class="hi" :style="{ left: `${h.left}px` }">{{ h.text }}</span>
              <span v-for="l in ticks.low" :key="`l${l.key}`" class="lo" :class="{ we: l.we }" :style="{ left: `${l.left}px` }">{{ l.text }}</span>
            </div>
          </div>

          <div
            v-for="r in rows"
            :key="r.item.seq"
            class="grow"
            :class="{ done: r.item.done }"
            data-testid="gantt-row"
            :data-seq="r.item.seq"
          >
            <button
              type="button"
              class="gname"
              :style="{ paddingLeft: `${10 + r.depth * 8}px` }"
              :aria-label="$ui('{value0}-{value1} の詳細を開く', { value0: projectKey, value1: r.item.seq })"
              data-testid="gantt-name"
              @click="openTicket(r.item.seq)"
            >
              <code>{{ statusMarks[r.item.cat] }} {{ projectKey }}-{{ r.item.seq }}</code>
              <span class="nm">{{ r.item.title }}</span>
            </button>
            <div class="gtrack" :style="{ width: `${trackW}px` }">
              <template v-if="barOf(r.item)">
                <div
                  :class="[
                    'band',
                    `k-${barOf(r.item)!.kind}`,
                    `st-${r.item.cat}`,
                    { over: r.item.overdue, pending: pending.has(r.item.seq), dragging: drag?.seq === r.item.seq },
                  ]"
                  :style="{ left: `${barOf(r.item)!.left}px`, width: `${barOf(r.item)!.width}px` }"
                  :role="barOf(r.item)!.kind === 'roll' ? undefined : 'button'"
                  :tabindex="barOf(r.item)!.kind === 'roll' ? undefined : 0"
                  :aria-label="barOf(r.item)!.kind === 'roll' ? undefined : $ui('{value0}-{value1} の日付を直す', { value0: projectKey, value1: r.item.seq })"
                  data-testid="gantt-bar"
                  @click="barOf(r.item)!.kind !== 'roll' && openSheet(r.item)"
                  @pointerdown="barOf(r.item)!.kind !== 'roll' && onGrab($event, r.item, 'move')"
                  @pointermove="onDragMove"
                  @pointerup="onDragEnd"
                  @pointercancel="onDragCancel"
                >
                  <template v-if="barOf(r.item)!.kind === 'bar' && !r.item.done">
                    <span class="cn tl"></span><span class="cn tr"></span><span class="cn bl"></span><span class="cn br"></span>
                  </template>
                  <template v-if="edit.editing.value && canEdit && barOf(r.item)!.kind === 'bar'">
                    <span
                      class="hd l"
                      data-testid="gantt-handle-start"
                      @pointerdown="onGrab($event, r.item, 'start')"
                      @pointermove="onDragMove"
                      @pointerup="onDragEnd"
                      @pointercancel="onDragCancel"
                    ></span>
                    <span
                      class="hd r"
                      data-testid="gantt-handle-end"
                      @pointerdown="onGrab($event, r.item, 'end')"
                      @pointermove="onDragMove"
                      @pointerup="onDragEnd"
                      @pointercancel="onDragCancel"
                    ></span>
                  </template>
                </div>
                <span class="blab" :style="{ left: `${barOf(r.item)!.labelLeft}px` }" data-testid="gantt-label">
                  <b>{{ projectKey }}-{{ r.item.seq }}</b> {{ labelOf(r.item) }}<span v-if="r.item.overdue" class="warn"> ⚠</span>
                </span>
              </template>
            </div>
          </div>

          <div class="today" aria-hidden="true" :style="{ left: `${NAMEW + x(now)}px` }"></div>
        </div>
        <p v-if="loaded && rows.length === 0" class="empty" data-testid="gantt-empty">{{ $ui('表示するチケットがありません') }}</p>
      </div>
    </section>

    <section v-if="sideBySide && detailSeq !== null" class="detail-pane">
      <MobileTicketDetail
        :key="detailSeq"
        :project-key="projectKey"
        :seq="detailSeq"
        :members="members"
        :tags="tags"
        :epics="epics"
        @updated="replaceTicket"
      />
    </section>
    <section v-else-if="!sideBySide && detailSeq !== null" class="detail-full">
      <MobileTicketDetail
        :key="detailSeq"
        :project-key="projectKey"
        :seq="detailSeq"
        :members="members"
        :tags="tags"
        :epics="epics"
        @updated="replaceTicket"
      />
    </section>

    <BottomSheet
      v-if="sheetItem"
      :title="$ui('{value0}-{value1} の日付', { value0: projectKey, value1: sheetItem.seq })"
      @close="sheetSeq = null"
    >
      <div class="form" data-testid="gantt-sheet">
        <p class="sheet-title">{{ sheetItem.title }}</p>
        <div v-for="end in (['s', 'e'] as const)" :key="end" class="stepper-row">
          <span class="flab">{{ end === 's' ? $ui('開始') : $ui('期日') }}</span>
          <div class="stepper">
            <button
              type="button"
              :aria-label="end === 's' ? $ui('開始を1日前へ') : $ui('期日を1日前へ')"
              :disabled="sheetSpan[end] === null || !canEdit"
              :data-testid="`step-${end}-minus`"
              @click="step(end, -1)"
            >−</button>
            <output :data-testid="`step-${end}-value`">{{ endText(end) }}</output>
            <button
              type="button"
              :aria-label="end === 's' ? $ui('開始を1日後へ') : $ui('期日を1日後へ')"
              :disabled="sheetSpan[end] === null || !canEdit"
              :data-testid="`step-${end}-plus`"
              @click="step(end, 1)"
            >＋</button>
          </div>
        </div>
        <p v-if="sheetError" class="error" role="alert">{{ sheetError }}</p>
        <button v-if="canEdit" type="button" class="big" :disabled="!sheetChanged || sheetBusy" data-testid="gantt-sheet-save" @click="saveSheet">
          {{ $ui('保存') }}
        </button>
        <button type="button" class="big sub" data-testid="gantt-sheet-open" @click="openFromSheet">{{ $ui('チケットを開く') }}</button>
      </div>
    </BottomSheet>
  </div>
</template>

<style scoped>
.mg {
  display: flex;
  height: 100%;
  min-height: 0;
}

.gantt-pane {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.toolbar {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  padding: 0 16px 6px;
}

.zoom-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.zoom-row > :first-child {
  flex: 1;
}

.today-btn {
  flex: none;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--pb-border);
  border-radius: 12px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
}

.hint,
.error,
.notice {
  flex: none;
  margin: 0 16px 6px;
  font-size: 12.5px;
}

.hint {
  color: var(--pb-text-muted);
}

.error {
  color: var(--pb-danger-text);
}

.notice {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--pb-line);
  border-radius: 10px;
  background: var(--pb-surface);
}

.notice span {
  flex: 1;
}

.notice .x {
  min-width: 32px;
  min-height: 32px;
  border: 0;
  background: none;
  color: var(--pb-text-muted);
}

/*
 * 縦横どちらにもスクロールする枠。**ブラウザの拡大は止め**、2本指はピンチとして画面が受ける
 * （`pan-x pan-y` は1本指の送りだけをブラウザに任せる）
 */
.gscroll {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  border-top: 1px solid var(--pb-line);
  touch-action: pan-x pan-y;
}

/* 絶対配置の基準（6.7） */
.gin {
  position: relative;
  min-height: 100%;
  font-variant-numeric: tabular-nums;
}

/* 土日祝の塗り（5.14。色は 5.14「ガントだけが使う色」） */
.fills {
  position: absolute;
  inset: 0 0 0 var(--namew);
  pointer-events: none;
}

.fill {
  position: absolute;
  top: 0;
  bottom: 0;
}

.fill.sat {
  background: var(--g-sat);
}

.fill.sun {
  background: var(--g-sun);
}

.fill.hol {
  background:
    repeating-linear-gradient(-45deg, var(--g-hol-line) 0 1px, transparent 1px 8px),
    var(--g-sun);
}

.mg[data-cal='other'] .fill.sat,
.mg[data-cal='other'] .fill.sun {
  background: var(--g-wkend);
}

.ghead {
  position: sticky;
  z-index: 3;
  top: 0;
  display: flex;
  height: var(--headh);
  border-bottom: 1px solid var(--pb-line);
  background: var(--pb-bg);
}

.gname-h {
  position: sticky;
  z-index: 4;
  left: 0;
  display: grid;
  flex: 0 0 var(--namew);
  place-items: center;
  border-right: 1px solid var(--pb-line);
  background: var(--pb-bg);
  color: var(--pb-text-muted);
  font-size: 11.5px;
}

.gtrack-h {
  position: relative;
  flex: none;
  color: var(--pb-text-muted);
  font-size: 11.5px;
}

.gtrack-h .hi,
.gtrack-h .lo {
  position: absolute;
  padding-left: 3px;
  border-left: 1px solid color-mix(in srgb, var(--pb-6) 45%, transparent);
  white-space: nowrap;
}

.gtrack-h .hi {
  top: 1px;
  color: var(--pb-text);
  font-weight: 650;
}

.gtrack-h .lo {
  bottom: 2px;
}

.gtrack-h .lo.we {
  opacity: 0.6;
}

.grow {
  position: relative;
  display: flex;
  height: var(--rowh);
  border-bottom: 1px solid color-mix(in srgb, var(--pb-6) 30%, transparent);
}

.gname {
  position: sticky;
  z-index: 2;
  left: 0;
  display: flex;
  flex: 0 0 var(--namew);
  flex-direction: column;
  justify-content: center;
  min-width: 0;
  padding: 4px 8px 4px 10px;
  border: 0;
  border-right: 1px solid var(--pb-line);
  background: var(--pb-bg);
  color: var(--pb-text);
  font: inherit;
  line-height: 1.25;
  text-align: left;
}

.gname code {
  color: var(--pb-text-muted);
  font-size: 10.5px;
}

.gname .nm {
  overflow: hidden;
  font-size: 12.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.grow.done .gname .nm {
  color: var(--pb-text-muted);
}

.gtrack {
  position: relative;
  flex: none;
}

/*
 * 帯（5.14「帯」の描き分けを縮めたもの）。**角を立てる**（2.7.8。角丸 1px）。押せる当たりは行の高さ
 * いっぱいにとり、見た目の帯（12px）は ::before で中央に描く
 */
.band {
  position: absolute;
  top: 0;
  bottom: 0;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.band.k-bar::before {
  position: absolute;
  top: calc(50% - 6px);
  left: 0;
  right: 0;
  height: 12px;
  border: 1px solid var(--g-bar-line);
  border-radius: 1px;
  background: var(--g-bar-fill);
  box-sizing: border-box;
  content: '';
  filter: var(--g-bar-glow);
}

/* 未着手：半透明の地に 45° の斜線 */
.band.k-bar.st-todo::before {
  background:
    repeating-linear-gradient(45deg, color-mix(in srgb, var(--g-bar) calc(var(--g-hatch-op) * 100%), transparent) 0 1px, transparent 1px 5px),
    var(--g-todo-fill);
}

/* レビュー中：枠を破線にする */
.band.k-bar.st-review::before {
  border-style: dashed;
}

/* 完了：沈める。鉤括弧なし */
.band.k-bar.st-done::before {
  border-color: var(--g-done-line);
  background: var(--g-done-fill);
  filter: none;
}

/* 四隅の外側 2px に 4px の鉤括弧（完了以外） */
.cn {
  position: absolute;
  width: 4px;
  height: 4px;
  border-color: var(--g-bar-line);
  border-style: solid;
  border-width: 0;
  pointer-events: none;
}

.cn.tl {
  top: calc(50% - 9px);
  left: -3px;
  border-top-width: 1px;
  border-left-width: 1px;
}

.cn.tr {
  top: calc(50% - 9px);
  right: -3px;
  border-top-width: 1px;
  border-right-width: 1px;
}

.cn.bl {
  bottom: calc(50% - 9px);
  left: -3px;
  border-bottom-width: 1px;
  border-left-width: 1px;
}

.cn.br {
  right: -3px;
  bottom: calc(50% - 9px);
  border-right-width: 1px;
  border-bottom-width: 1px;
}

/* マイルストーン：`[┄`（開始だけ）と `┄]`（期日だけ） */
.band.k-start::before,
.band.k-end::before {
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  border-top: 1px dashed var(--g-bar-line);
  content: '';
}

.band.k-start::after,
.band.k-end::after {
  position: absolute;
  top: calc(50% - 6px);
  width: 4px;
  height: 12px;
  border: 1px solid var(--g-bar-line);
  content: '';
}

.band.k-start::after {
  left: 0;
  border-right: 0;
}

.band.k-end::after {
  right: 0;
  border-left: 0;
}

/* 配下の期間（寸法線）。掴めない */
.band.k-roll {
  cursor: default;
}

.band.k-roll::before {
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  height: 7px;
  margin-top: -3px;
  border: 1px solid var(--pb-7);
  border-top: 0;
  border-bottom: 0;
  background: linear-gradient(var(--pb-7), var(--pb-7)) center / 100% 1px no-repeat;
  content: '';
}

/* 期限超過：終わりの右に ⚠（danger。8.7 の例外） */
.warn {
  color: var(--pb-danger-text);
}

/* 応答を待つ間は破線で「まだ確定していない」を示す（5.14） */
.band.pending::before {
  border-style: dashed;
  opacity: 0.7;
}

.blab {
  position: absolute;
  top: 50%;
  color: var(--pb-text-muted);
  font-family: var(--pb-font-mono, ui-monospace, monospace);
  font-size: 11px;
  white-space: nowrap;
  transform: translateY(-50%);
  pointer-events: none;
}

.blab b {
  color: var(--pb-text);
}

/* 編集中だけ：帯の中と掴みしろが指を取る（2.7.4「編集モード」） */
.mg.editing .band:not(.k-roll) {
  cursor: grab;
  touch-action: none;
}

.band.dragging {
  cursor: grabbing;
  z-index: 1;
}

.hd {
  position: absolute;
  top: 50%;
  width: 22px;
  height: 38px;
  margin-top: -19px;
  border-radius: 2px;
  background: var(--pb-accent);
  opacity: 0.9;
  touch-action: none;
}

.hd::after {
  position: absolute;
  top: 11px;
  bottom: 11px;
  left: 8px;
  width: 4px;
  border-right: 1.5px solid var(--pb-on-accent);
  border-left: 1.5px solid var(--pb-on-accent);
  content: '';
}

.hd.l {
  left: -12px;
}

.hd.r {
  right: -12px;
}

/* 「今」の線 */
.today {
  position: absolute;
  z-index: 1;
  top: var(--headh);
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--pb-danger);
  opacity: 0.7;
  pointer-events: none;
}

.empty {
  position: sticky;
  left: 0;
  margin: 24px 16px;
  color: var(--pb-text-muted);
}

/* iPad 横は、ガントの右に詳細を並べる */
.mg.side .detail-pane {
  flex: 0 0 420px;
  min-height: 0;
  overflow: hidden;
  border-left: 1px solid var(--pb-line);
}

.detail-full {
  flex: 1;
  min-width: 0;
  height: 100%;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sheet-title {
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 14px;
}

.stepper-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.flab {
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.stepper {
  display: flex;
  align-items: center;
  gap: 10px;
}

.stepper button {
  width: 48px;
  height: 44px;
  border: 1px solid var(--pb-border);
  border-radius: 12px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font-size: 20px;
  font-weight: 600;
}

.stepper button:disabled {
  opacity: 0.4;
}

.stepper output {
  min-width: 104px;
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  text-align: center;
}

.big {
  width: 100%;
  min-height: 48px;
  border: 0;
  border-radius: 12px;
  background: var(--pb-accent);
  color: var(--pb-on-accent);
  font: inherit;
  font-weight: 700;
}

.big:disabled {
  opacity: 0.5;
}

.big.sub {
  background: var(--pb-elevated);
  color: var(--pb-text);
}
</style>
