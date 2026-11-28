<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import MobileTicketDetail from '../../components/mobile/MobileTicketDetail.vue'
import { ApiError } from '../../api/client'
import * as tagsApi from '../../api/tags'
import type { Tag } from '../../api/tags'
import * as ticketsApi from '../../api/tickets'
import type { Ticket, TicketDetail } from '../../api/tickets'
import { currentTimezone } from '../../lib/datetime'
import { uiText } from '../../locales/ui'
import { useAuthStore } from '../../stores/auth'
import { useProjectStore } from '../../stores/project'
import { useUiStore } from '../../stores/ui'
import * as tlApi from './api'
import { fmtDur, stateLabel } from './format'
import { barBox, barSpan, fitClass, H_AXIS_H, H_LABEL_W, isVertical, laneColumn, ppsOf, rowColumnWidth, subBand, V_HEAD_H, V_TIME_W } from './mobile'
import { barOf, keyOf, layoutRows, mergeNewer, readTimelineEpics } from './model'
import type { Bar, RowLayout, TlEpic, TlList, TlTicket } from './model'
import { clock, isWallMultiple, MIN, monthDay, needsRewindow, SEC, tickScale, wallTicks, windowRange } from './time'

/**
 * タイムラインのモバイル表示（`GuiDesign.md` 2.7.7）。PC の `TimelinePage`（5.15）と URL・API・権限を共有し、
 * 出し方だけを変える。登録表（`registry.ts`）の `mobilePage` として、モバイル表示のときに `TicketViewsPage` が出す。
 *
 * - **スマホは画面の長い方向に時間を流す**（縦持ちは時刻が縦・エピックが列、横に倒すと 5.15 と同じ横向き）。
 *   切り替えのボタンは置かない。タブレットは向きによらず横
 * - 重なりは 5.15「行とレーン」のメインとサブのまま。横向きはサブを行として下に、縦向きは列として右に足す
 * - **バーを押すと詳細を開く**（終わりを延ばす・縮める操作は詳細の予定から）
 * - 状態の色は「さくら」の配色（2.7.7 の表）。この部品の中でだけ定義し、PC の配色は変えない
 * - 時間軸は 5.15「時間軸の範囲」のまま——見えている長さの前後3画面を描き、端へ近づいたら描き直す
 *
 * **見るだけである。** 当初計画の重ね合わせ・依存線・FS の ◆・衝突・端のドラッグ・作成・絞り込みのパネルは
 * 出さず、PC の画面で扱う。URL にある条件（`parent`・`assignee`・`tag`・状態）は PC と同じく効く。
 */
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const projectStore = useProjectStore()
const ui = useUiStore()

const POLL_MS = 5000

const projectKey = computed(() => String(route.params.key ?? ''))
const viewTz = computed(() => currentTimezone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
const timelineEpics = computed(() => readTimelineEpics(projectStore.current?.settings))
const settingsLoaded = computed(() => projectStore.current?.key === projectKey.value)
const canProjectEdit = computed(() => auth.canInProject(projectKey.value, 'project.edit'))
const members = computed(() => projectStore.current?.members ?? [])

const vertical = computed(() => isVertical(ui.mobileLayout, ui.landscape))
const pps = computed(() => ppsOf(ui.mobileLayout, vertical.value))
const sideBySide = computed(() => ui.mobileLayout === 'tablet-landscape')
/** スマホの横持ち。高さが無いので説明の行を畳む */
const phoneLand = computed(() => ui.mobileLayout === 'phone' && ui.landscape)

const detailSeq = computed<number | null>(() => {
  const s = Number(route.params.seq)
  return Number.isInteger(s) && s > 0 ? s : null
})
const shown = computed(() => sideBySide.value || detailSeq.value === null)

// ── URL クエリ（PC の 5.15 と同じ名前）──────────────────────────

function queryValue(name: string): string {
  const v = route.query[name]
  return typeof v === 'string' ? v : ''
}

const tlQuery = computed<Record<string, string>>(() => {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    if (k !== 'from' && typeof v === 'string' && v !== '') q[k] = v
  }
  return q
})

const fetchQuery = computed<tlApi.TimelineQuery>(() => ({
  parent: queryValue('parent'),
  assignee: queryValue('assignee'),
  status: queryValue('status'),
  status_category: queryValue('status_category'),
  open: queryValue('open'),
  tag: queryValue('tag'),
}))
const fetchKey = computed(() => `${projectKey.value}?${JSON.stringify(fetchQuery.value)}`)

// ── 取得と定期取得（5.15「定期取得」。他の人の変更を光らせる表示は持たない）────────

const tickets = shallowRef<TlTicket[]>([])
const epics = shallowRef<TlEpic[]>([])
const total = ref(0)
const loaded = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)
let etag: string | null = null
let fetchSeq = 0

function messageOf(e: unknown): string {
  return e instanceof ApiError ? (e.details[0]?.message ?? e.message) : uiText('予期しないエラーが発生しました')
}

async function load(initial: boolean): Promise<void> {
  const key = projectKey.value
  if (key === '') return
  const mine = ++fetchSeq
  if (initial) {
    loading.value = true
    error.value = null
    etag = null
  }
  try {
    const res = await tlApi.getTimeline(key, fetchQuery.value, etag)
    if (mine !== fetchSeq || res.status === 304) return
    etag = res.etag
    apply(res.data)
  } catch (e) {
    if (mine !== fetchSeq) return
    // 定期取得の失敗は次の回に任せる。最初の取得だけ知らせる
    if (initial) error.value = messageOf(e)
  } finally {
    if (mine === fetchSeq && initial) loading.value = false
  }
}

function apply(data: TlList): void {
  tickets.value = mergeNewer(tickets.value, data.items)
  epics.value = data.epics ?? []
  total.value = data.total
  loaded.value = true
}

let pollTimer: ReturnType<typeof setInterval> | undefined
function poll(): void {
  if (document.hidden || loading.value || !loaded.value) return
  void load(false)
}
function onVisibility(): void {
  if (!document.hidden) poll()
}

// 詳細のシートが選ぶ候補
const tags = ref<Tag[]>([])
const epicTickets = ref<Ticket[]>([])
async function loadVocabulary(): Promise<void> {
  const key = projectKey.value
  const [t, e] = await Promise.allSettled([tagsApi.listTags(key), ticketsApi.listTickets(key, { type: 'epic' })])
  tags.value = t.status === 'fulfilled' ? t.value.items : []
  epicTickets.value = e.status === 'fulfilled' ? e.value.items : []
}

watch(fetchKey, () => {
  tickets.value = []
  void load(true)
}, { immediate: true })
watch(projectKey, (key) => {
  void projectStore.fetchCurrent(key)
  void loadVocabulary()
}, { immediate: true })

/** 詳細で変えたら、その行だけ差し替える（状態の色が変わる） */
function replaceTicket(next: TicketDetail): void {
  tickets.value = tickets.value.map((t) => (t.seq === next.seq ? { ...t, ...next } : t))
}

// ── 時間軸（5.15「時間軸の範囲」）──────────────────────────────

const now = ref(Date.now())
let clockTimer: ReturnType<typeof setInterval> | undefined

const scroller = useTemplateRef<HTMLDivElement>('scroller')
/** 時間の向きに見えている長さ（px）。横は幅から行の見出し、縦は高さからエピックの見出しを除く */
const axisLen = ref(300)
/** 時間の向きのスクロール位置 */
const scrollPos = ref(0)
/** 描く範囲の真ん中の1画面の始まり（見えている先頭の時刻） */
const winStart = ref(Date.now())
const viewMs = computed(() => (axisLen.value / pps.value) * SEC)
const range = computed(() => windowRange(winStart.value, viewMs.value))
const trackLen = computed(() => pos(range.value.t1))

function pos(t: number): number {
  return (t - range.value.t0) * (pps.value / SEC)
}
function timeAt(px: number): number {
  return range.value.t0 + (px / pps.value) * SEC
}

function measure(): void {
  const el = scroller.value
  if (!el) return
  axisLen.value = Math.max(100, vertical.value ? el.clientHeight - V_HEAD_H : el.clientWidth - H_LABEL_W)
}

function readScroll(): number {
  const el = scroller.value
  if (!el) return 0
  return vertical.value ? el.scrollTop : el.scrollLeft
}

let placed = false
let rewindowing = false
/** 見えている先頭の時刻。描き直し・向きの変化・詳細から戻るときに保つ */
let lastStart = winStart.value

/** 見えている先頭を `t` にして描き直す（見ている時刻を動かさない） */
async function placeStart(t: number): Promise<void> {
  lastStart = t
  winStart.value = t
  await nextTick()
  const el = scroller.value
  if (!el) return
  if (vertical.value) {
    el.scrollLeft = 0
    el.scrollTop = pos(t)
  } else {
    el.scrollTop = 0
    el.scrollLeft = pos(t)
  }
  scrollPos.value = readScroll()
}

function onScroll(): void {
  // 詳細を全画面で開いている間は枠が隠れて 0 へ戻る。それを「先頭へ送った」と読まない
  if (!shown.value) return
  scrollPos.value = readScroll()
  if (rewindowing || !placed) return
  const start = timeAt(scrollPos.value)
  lastStart = start
  if (!needsRewindow(range.value, start, viewMs.value)) return
  rewindowing = true
  void placeStart(start).finally(() => (rewindowing = false))
}

/** `いま`：「いま」を見えている長さの 30% の位置へ送る（5.15 の `[いま]` と同じ） */
function toNow(): void {
  void placeStart(now.value - viewMs.value * 0.3)
}

// 最初に取れたら「いま」を `いま` と同じ位置に置く
watch(loaded, async (v) => {
  if (!v || placed) return
  await nextTick()
  measure()
  await placeStart(now.value - viewMs.value * 0.3)
  placed = true
})

// 向き・寸法が変わったら、見ていた先頭の時刻を保って描き直す
watch([vertical, pps], async () => {
  if (!placed) return
  await nextTick()
  measure()
  await placeStart(lastStart)
})
watch(axisLen, (v, old) => {
  if (placed && v !== old) void placeStart(lastStart)
})

// 詳細から戻ったら、見ていた位置へ戻す（全画面の詳細を開いている間は枠が隠れている）
watch(shown, async (v) => {
  if (!v || !placed) return
  await nextTick()
  measure()
  await placeStart(lastStart)
})

// ── 目盛り ───────────────────────────────────────────────────

const scale = computed(() => tickScale(pps.value))

/** 見えている所（前後に少し足す）の時刻。目盛りと格子はここだけ描く */
const visible = computed(() => {
  const a = Math.max(0, scrollPos.value - 120)
  const b = Math.min(trackLen.value, scrollPos.value + axisLen.value + 120)
  return { t0: timeAt(a), t1: timeAt(b) }
})

const ticks = computed(() => {
  const { t0, t1 } = visible.value
  const sc = scale.value
  const out: { key: number; at: number; major: boolean; text: string }[] = []
  for (const t of wallTicks(viewTz.value, t0, t1, sc.minor)) {
    const major = isWallMultiple(viewTz.value, t, sc.major)
    // 日の変わり目（0時）は時刻の代わりに日付（5.15「拡大縮小」）
    const text = isWallMultiple(viewTz.value, t, 86400) ? monthDay(viewTz.value, t) : clock(viewTz.value, t)
    out.push({ key: t, at: pos(t), major, text })
  }
  return out
})

const nowInRange = computed(() => now.value >= range.value.t0 && now.value <= range.value.t1)
const nowAt = computed(() => pos(now.value))

// ── 行とバー ─────────────────────────────────────────────────

const bars = computed<Bar[]>(() => tickets.value.map((t) => barOf(t, now.value)).filter((b): b is Bar => b !== null))
const rows = computed<RowLayout[]>(() => layoutRows(epics.value, bars.value))

interface BarView {
  key: string
  seq: number
  lane: number
  style: Record<string, string>
  cls: string[]
  title: string
  label: string
  rest: string
  restDanger: boolean
  tip: string
  /** 押している：終了から「いま」までの破線（5.15「状態の色」） */
  tail: Record<string, string> | null
}

function timeRange(s: number | null, e: number | null): string {
  const f = (t: number) => clock(viewTz.value, t)
  if (s !== null && e !== null) return `${f(s)}–${f(e)}`
  return s !== null ? `${f(s)}–` : e !== null ? `–${f(e)}` : ''
}

function restOf(b: Bar): { rest: string; danger: boolean } {
  switch (b.state) {
    case 'wait':
    case 'late':
      return { rest: `+${fmtDur(b.over)}`, danger: true }
    case 'prog':
      return { rest: b.e !== null ? uiText('残り {value0}', { value0: fmtDur(b.e - now.value) }) : '', danger: false }
    case 'done':
      return { rest: uiText('{value0} 終了', { value0: clock(viewTz.value, b.closedAt ?? b.e ?? b.s ?? 0) }), danger: false }
    default:
      return { rest: timeRange(b.s, b.e), danger: false }
  }
}

function px(n: number): string {
  return `${Math.round(n * 10) / 10}px`
}

function barView(b: Bar, r: RowLayout): BarView | null {
  const lane = r.lane.get(keyOf(b)) ?? 0
  const raw = barSpan(b, pos)
  // 描く範囲で切る（範囲の外のものはスクロールの長さを広げない）
  const at = Math.max(0, raw.at)
  const end = Math.min(trackLen.value, raw.at + raw.len)
  if (end <= at) return null
  const box = barBox(vertical.value, { at, len: end - at }, lane, 0)
  const len = end - at
  const { rest, danger } = restOf(b)
  const label = stateLabel(b.state)
  const half = b.s === null ? 'half-e' : b.e === null ? 'half-s' : ''
  let tail: BarView['tail'] = null
  if (b.state === 'late' && b.e !== null) {
    const a = Math.max(0, pos(b.e))
    const z = Math.min(trackLen.value, nowAt.value)
    if (z > a) {
      tail = vertical.value
        ? { left: px(box.left + box.width / 2), top: px(a), height: px(z - a) }
        : { left: px(a), top: px(box.top + box.height + 2), width: px(z - a) }
    }
  }
  return {
    key: keyOf(b),
    seq: b.seq,
    lane,
    style: { left: px(box.left), top: px(box.top), width: px(box.width), height: px(box.height) },
    cls: [`st-${b.state}`, b.chk ? 'main' : 'free', half, fitClass(vertical.value, len)].filter((c) => c !== ''),
    title: b.title,
    label,
    rest,
    restDanger: danger,
    tip: [b.title, `${timeRange(b.s, b.e)} ${label}`, b.chk ? '' : uiText('時間重複チェック無し')].filter((x) => x !== '').join('\n'),
    tail,
  }
}

interface RowView {
  epic: TlEpic
  lanes: number
  /** 横向き：行の高さ。縦向き：行の幅 */
  size: number
  bars: BarView[]
}

const rowViews = computed<RowView[]>(() =>
  rows.value.map((r) => ({
    epic: r.epic,
    lanes: r.lanes,
    size: vertical.value ? rowColumnWidth(r.lanes) : r.height,
    bars: [...r.bars].map((b) => barView(b, r)).filter((v): v is BarView => v !== null),
  })),
)

/** 横向きで、時間軸と行が占める高さ（格子と「いま」の線をここまでに収める。行の下の空白に引かない） */
const bodyH = computed(() => H_AXIS_H + rowViews.value.reduce((s, r) => s + r.size, 0))

const subLanes = (n: number) => Array.from({ length: Math.max(0, n - 1) }, (_, i) => i + 1)

const innerStyle = computed(() => {
  const cross = rowViews.value.reduce((s, r) => s + r.size, 0)
  return vertical.value
    ? { width: px(V_TIME_W + cross), height: px(V_HEAD_H + trackLen.value), '--tw': px(V_TIME_W), '--hh': px(V_HEAD_H) }
    : { width: px(H_LABEL_W + trackLen.value), '--lw': px(H_LABEL_W), '--ah': px(H_AXIS_H) }
})

/** 空状態（5.15「何も選んでいないとき」）。版の行は出さないので、対象が空なら本体を空状態にする */
const emptyKind = computed<'select' | 'rows' | null>(() => {
  if (!loaded.value) return null
  if (settingsLoaded.value && timelineEpics.value.length === 0) return 'select'
  return rows.value.length === 0 ? 'rows' : null
})

const legend = computed(() =>
  (['prog', 'late', 'done', 'todo', 'wait'] as const).map((s) => ({ state: s, label: stateLabel(s) })),
)

// ── 詳細 ─────────────────────────────────────────────────────

function openTicket(seq: number): void {
  const to = { path: `/p/${projectKey.value}/tickets/${seq}`, query: { ...tlQuery.value, from: 'timeline' } }
  if (sideBySide.value) {
    void router.replace(to)
    return
  }
  lastStart = timeAt(readScroll())
  void router.push(to)
}

// ── 起動と後始末 ─────────────────────────────────────────────

let resizeObserver: ResizeObserver | null = null

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility)
  pollTimer = setInterval(poll, POLL_MS)
  // 「いま」の線と補足（残り○分）は毎分だけ描き直す
  clockTimer = setInterval(() => {
    const t = Date.now()
    if (Math.floor(t / MIN) !== Math.floor(now.value / MIN)) now.value = t
  }, SEC)
  resizeObserver = new ResizeObserver(() => measure())
  if (scroller.value) resizeObserver.observe(scroller.value)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  clearInterval(pollTimer)
  clearInterval(clockTimer)
  resizeObserver?.disconnect()
  projectStore.clearCurrent()
})
</script>

<template>
  <div
    class="tl-mpage"
    :class="{ side: sideBySide, vert: vertical, horz: !vertical, 'phone-land': phoneLand }"
    data-testid="mobile-timeline"
    :data-orient="vertical ? 'vertical' : 'horizontal'"
  >
    <section v-show="shown" class="tl-pane">
      <div class="toolbar">
        <p class="hint">
          {{ vertical ? $ui('時刻は縦に流れます。横に倒すと横に流れます。') : '' }}{{ $ui('バーを押すと詳細が開きます') }}
        </p>
        <button type="button" class="now-btn" data-testid="tl-now" @click="toNow">{{ $ui('いま') }}</button>
      </div>
      <ul class="legend" data-testid="tl-legend" :aria-label="$ui('状態の色')">
        <li v-for="l in legend" :key="l.state" :class="`st-${l.state}`"><i aria-hidden="true"></i>{{ l.label }}</li>
      </ul>
      <p v-if="error" class="error" role="alert" data-testid="tl-error">{{ error }}</p>
      <p v-if="loaded && total > tickets.length" class="notice" role="status">
        {{ $ui('5,000件を超えています。行を絞り込むと残りを表示できます') }}
      </p>

      <div v-if="emptyKind === 'select'" class="empty" data-testid="tl-empty">
        <p>{{ $ui('タイムライン対象エピックを選んでください') }}</p>
        <p class="sub">
          {{ canProjectEdit ? $ui('PC の画面のメニュー「タイムライン対象エピック…」で選べます') : $ui('プロジェクト管理者に依頼してください') }}
        </p>
      </div>

      <div v-show="emptyKind !== 'select'" ref="scroller" class="tl-scroll" data-testid="tl-scroll" @scroll.passive="onScroll">
        <!-- 横向き（5.15 と同じ向き）：行がエピック、サブは行の中で下に積む -->
        <div v-if="!vertical" class="tl-in" :style="innerStyle">
          <div class="grid" aria-hidden="true" :style="{ height: `${bodyH}px` }">
            <span v-for="t in ticks" :key="t.key" class="gl" :class="{ M: t.major }" :style="{ left: `${H_LABEL_W + t.at}px` }"></span>
          </div>
          <div class="axis">
            <div class="corner">{{ monthDay(viewTz, timeAt(scrollPos)) }}</div>
            <div class="axis-track" :style="{ width: `${trackLen}px` }">
              <span v-for="t in ticks" :key="t.key" class="tk" :class="{ M: t.major }" :style="{ left: `${t.at}px` }">{{ t.text }}</span>
              <span v-if="nowInRange" class="now-tag" :style="{ left: `${nowAt}px` }">{{ clock(viewTz, now) }}</span>
            </div>
          </div>
          <div v-for="r in rowViews" :key="r.epic.seq" class="row" :style="{ height: `${r.size}px` }" :data-testid="`tl-row-${r.epic.seq}`">
            <button type="button" class="rlabel" :data-testid="`tl-epic-${r.epic.seq}`" @click="openTicket(r.epic.seq)">
              <b>{{ r.epic.title }}</b>
              <span class="lt-row">
                <span class="lt">{{ $ui('メイン') }}</span>
                <span v-if="r.lanes > 1" class="lt">{{ $ui('サブ×{value0}', { value0: r.lanes - 1 }) }}</span>
              </span>
            </button>
            <div class="rtrack" :style="{ width: `${trackLen}px` }">
              <div v-for="k in subLanes(r.lanes)" :key="k" class="sub-band" :style="{ top: `${subBand(k).top}px`, height: `${subBand(k).height}px` }"></div>
              <template v-for="v in r.bars" :key="v.key">
                <span v-if="v.tail" class="tail" :style="v.tail" aria-hidden="true"></span>
                <button
                  type="button"
                  class="bar"
                  :class="v.cls"
                  :style="v.style"
                  :title="v.tip"
                  :aria-label="$ui('{value0} の詳細を開く', { value0: v.title })"
                  :data-testid="`tl-bar-${v.seq}`"
                  :data-lane="v.lane"
                  @click="openTicket(v.seq)"
                >
                  <span class="in">
                    <span class="l1">{{ v.title }}</span>
                    <span class="l2"><span class="sl">{{ v.label }}</span><span class="rest" :class="{ dz: v.restDanger }">{{ v.rest }}</span></span>
                  </span>
                </button>
              </template>
            </div>
          </div>
          <div v-if="nowInRange" class="now-v" aria-hidden="true" :style="{ left: `${H_LABEL_W + nowAt}px`, height: `${bodyH}px` }" data-testid="tl-now-line"></div>
        </div>

        <!-- 縦向き（スマホの縦持ち）：時刻が縦、エピックが列。サブは列として右に足す -->
        <div v-else class="tl-in" :style="innerStyle">
          <div class="vhead">
            <div class="vcorner">{{ monthDay(viewTz, timeAt(scrollPos)) }}</div>
            <button
              v-for="r in rowViews"
              :key="r.epic.seq"
              type="button"
              class="vlh"
              :style="{ width: `${r.size}px` }"
              :data-testid="`tl-epic-${r.epic.seq}`"
              @click="openTicket(r.epic.seq)"
            >
              <b>{{ r.epic.title }}</b>
              <span class="lt-row">
                <span class="lt">{{ $ui('メイン') }}</span>
                <span v-if="r.lanes > 1" class="lt">{{ $ui('サブ×{value0}', { value0: r.lanes - 1 }) }}</span>
              </span>
            </button>
          </div>
          <div class="vbody" :style="{ height: `${trackLen}px` }">
            <div class="grid" aria-hidden="true">
              <span v-for="t in ticks" :key="t.key" class="gl" :class="{ M: t.major }" :style="{ top: `${t.at}px` }"></span>
            </div>
            <div class="vtimes">
              <span v-for="t in ticks" :key="t.key" class="tk" :class="{ M: t.major }" :style="{ top: `${t.at}px` }">{{ t.text }}</span>
              <span v-if="nowInRange" class="now-tag" :style="{ top: `${nowAt}px` }">{{ clock(viewTz, now) }}</span>
            </div>
            <div
              v-for="r in rowViews"
              :key="r.epic.seq"
              class="vrow"
              :style="{ width: `${r.size}px` }"
              :data-testid="`tl-row-${r.epic.seq}`"
            >
              <div
                v-for="k in subLanes(r.lanes)"
                :key="k"
                class="sub-col"
                :style="{ left: `${laneColumn(k).left}px`, width: `${laneColumn(k).width}px` }"
              ></div>
              <template v-for="v in r.bars" :key="v.key">
                <span v-if="v.tail" class="tail" :style="v.tail" aria-hidden="true"></span>
                <button
                  type="button"
                  class="bar"
                  :class="v.cls"
                  :style="v.style"
                  :title="v.tip"
                  :aria-label="$ui('{value0} の詳細を開く', { value0: v.title })"
                  :data-testid="`tl-bar-${v.seq}`"
                  :data-lane="v.lane"
                  @click="openTicket(v.seq)"
                >
                  <span class="in">
                    <span class="l1">{{ v.title }}</span>
                    <span class="l2"><span class="sl">{{ v.label }}</span><span class="rest" :class="{ dz: v.restDanger }">{{ v.rest }}</span></span>
                  </span>
                </button>
              </template>
            </div>
            <div v-if="nowInRange" class="now-h" aria-hidden="true" :style="{ top: `${nowAt}px` }" data-testid="tl-now-line"></div>
          </div>
        </div>
        <p v-if="emptyKind === 'rows'" class="empty" data-testid="tl-empty">{{ $ui('表示する行がありません') }}</p>
      </div>
    </section>

    <section v-if="detailSeq !== null" :class="sideBySide ? 'detail-pane' : 'detail-full'">
      <MobileTicketDetail
        :key="detailSeq"
        :project-key="projectKey"
        :seq="detailSeq"
        :members="members"
        :tags="tags"
        :epics="epicTickets"
        @updated="replaceTicket"
      />
    </section>
  </div>
</template>

<style scoped>
.tl-mpage {
  display: flex;
  height: 100%;
  min-height: 0;
}

.tl-pane {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.toolbar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  padding: 0 16px 6px;
}

.hint {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.now-btn {
  flex: none;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--pb-border);
  border-radius: 12px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
}

/* 状態の色の凡例（2.7.7）。ツールバーの下に1行。入りきらなければ横に送る */
.legend {
  display: flex;
  flex: none;
  gap: 12px;
  margin: 0;
  padding: 0 16px 8px;
  overflow-x: auto;
  color: var(--pb-text-muted);
  font-size: 12px;
  white-space: nowrap;
  list-style: none;
  scrollbar-width: none;
}

.legend li {
  display: flex;
  flex: none;
  align-items: center;
}

.legend i {
  display: inline-block;
  width: 18px;
  height: 11px;
  margin-right: 5px;
  border-left: 3px solid var(--tl-todo-line);
  background: var(--tl-todo-bg);
  box-shadow: inset 0 0 0 1px var(--pb-line);
}

.legend .st-prog i {
  border-left-color: var(--tl-prog-line);
  background: var(--tl-prog-bg);
}

.legend .st-late i {
  border-left-color: var(--tl-late-line);
  background: var(--tl-late-bg);
}

.legend .st-done i {
  border-left-color: var(--tl-done-line);
  background: var(--tl-done-bg);
}

.legend .st-wait i {
  border-left-color: var(--tl-wait-line);
}

/* スマホの横持ちは高さが無いので、説明の行を畳む（凡例は残す） */
.phone-land .hint {
  display: none;
}

.phone-land .toolbar {
  justify-content: flex-end;
}

.error,
.notice {
  flex: none;
  margin: 0 16px 6px;
  font-size: 12.5px;
}

.error {
  color: var(--pb-danger-text);
}

.notice {
  padding: 6px 10px;
  border: 1px solid var(--pb-line);
  border-radius: 10px;
  background: var(--pb-surface);
}

.empty {
  position: sticky;
  left: 0;
  margin: 24px 16px;
  color: var(--pb-text-muted);
}

.empty p {
  margin: 0 0 6px;
}

.empty .sub {
  font-size: 13px;
}

/* 縦横どちらにもスクロールする枠 */
.tl-scroll {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  border-top: 1px solid var(--pb-line);
}

/* 絶対配置の基準（6.7） */
.tl-in {
  position: relative;
  min-height: 100%;
  font-variant-numeric: tabular-nums;
}

.grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.gl {
  position: absolute;
  background: color-mix(in srgb, var(--pb-6) 28%, transparent);
}

.gl.M {
  background: color-mix(in srgb, var(--pb-6) 55%, transparent);
}

.horz .grid {
  bottom: auto;
}

.horz .gl {
  top: 0;
  bottom: 0;
  width: 1px;
}

.vert .gl {
  left: 0;
  right: 0;
  height: 1px;
}

/* ── 横向き ── */

.axis {
  position: sticky;
  z-index: 4;
  top: 0;
  display: flex;
  height: var(--ah);
  border-bottom: 1px solid var(--pb-line);
  background: var(--pb-bg);
}

.corner,
.vcorner {
  position: sticky;
  z-index: 5;
  left: 0;
  display: grid;
  flex: none;
  place-items: center;
  background: var(--pb-bg);
  color: var(--pb-text-muted);
  font-size: 11.5px;
}

.corner {
  width: var(--lw);
  border-right: 1px solid var(--pb-line);
}

.axis-track {
  position: relative;
  flex: none;
  color: var(--pb-text-muted);
  font-size: 11px;
}

.axis-track .tk {
  position: absolute;
  bottom: 6px;
  padding-left: 3px;
  white-space: nowrap;
}

.tk.M {
  color: var(--pb-text);
  font-weight: 650;
}

.row {
  position: relative;
  display: flex;
  border-bottom: 1px solid var(--pb-line);
}

.rlabel {
  position: sticky;
  z-index: 3;
  left: 0;
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 3px;
  width: var(--lw);
  min-width: 0;
  padding: 4px 8px 4px 10px;
  border: 0;
  border-right: 1px solid var(--pb-line);
  background: var(--pb-bg);
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.rlabel b,
.vlh b {
  display: block;
  max-width: 100%;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lt-row {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.lt {
  padding: 0 4px;
  border: 1px dashed var(--pb-border);
  color: var(--pb-text-muted);
  font-size: 10px;
  font-weight: 500;
  line-height: 14px;
}

.rtrack {
  position: relative;
  flex: none;
}

.sub-band,
.sub-col {
  position: absolute;
  background: var(--tl-sub-bg);
}

.sub-band {
  left: 0;
  right: 0;
}

.now-v {
  position: absolute;
  z-index: 1;
  top: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--pb-accent);
  pointer-events: none;
}

/* 「いま」の時刻の札は時間軸の上に置く（線はバーの下を通し、文字に掛けない） */
.now-tag {
  position: absolute;
  z-index: 1;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--pb-accent);
  color: var(--pb-on-accent);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 15px;
  white-space: nowrap;
}

.axis-track .now-tag {
  bottom: 6px;
  transform: translateX(-50%);
}

.vtimes .now-tag {
  right: 3px;
  transform: translateY(-50%);
}

/* ── 縦向き ── */

.vhead {
  position: sticky;
  z-index: 4;
  top: 0;
  display: flex;
  height: var(--hh);
  border-bottom: 1px solid var(--pb-line);
  background: var(--pb-bg);
}

.vcorner {
  width: var(--tw);
}

.vlh {
  display: flex;
  flex: none;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  padding: 4px 6px;
  border: 0;
  border-left: 1px solid var(--pb-line);
  background: none;
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.vbody {
  position: relative;
  display: flex;
}

.vtimes {
  position: sticky;
  z-index: 3;
  left: 0;
  flex: none;
  width: var(--tw);
  background: var(--pb-bg);
}

.vtimes .tk {
  position: absolute;
  right: 5px;
  color: var(--pb-text-muted);
  font-size: 10.5px;
  transform: translateY(-50%);
  white-space: nowrap;
}

.vrow {
  position: relative;
  flex: none;
  border-left: 1px solid var(--pb-line);
}

.sub-col {
  top: 0;
  bottom: 0;
  border-left: 1px dashed color-mix(in srgb, var(--pb-6) 40%, transparent);
}

.now-h {
  position: absolute;
  z-index: 1;
  left: 0;
  right: 0;
  height: 2px;
  margin-top: -1px;
  background: var(--pb-accent);
  pointer-events: none;
}


/* ── バー（5.15「バー（2行固定）」。角を立てる 2.7.8）── */

.bar {
  --line: var(--tl-todo-line);
  position: absolute;
  z-index: 2;
  box-sizing: border-box;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  border-left: 4px solid var(--line);
  border-radius: 1px;
  background: var(--tl-todo-bg);
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.bar.st-prog {
  --line: var(--tl-prog-line);
  background: var(--tl-prog-bg);
}

.bar.st-late {
  --line: var(--tl-late-line);
  background: var(--tl-late-bg);
}

.bar.st-wait {
  --line: var(--tl-wait-line);
}

.bar.st-done {
  --line: var(--tl-done-line);
  background: var(--tl-done-bg);
  color: var(--pb-text-muted);
}

/* 時間重複チェックの無いバーは沈める：細い左罫・細字・斜線の地 */
.bar.free {
  border-left-width: 2px;
  background-image: repeating-linear-gradient(-45deg, color-mix(in srgb, var(--line) 16%, transparent) 0 1px, transparent 1px 6px);
}

.bar.free .l1 {
  font-weight: 500;
}

.bar.half-s {
  border-right-style: dashed;
}

.bar.half-e {
  border-top-style: dashed;
  border-bottom-style: dashed;
}

.vert .bar.half-s {
  border-right-style: solid;
  border-bottom-style: dashed;
}

.vert .bar.half-e {
  border-bottom-style: solid;
  border-top-style: dashed;
}

.bar .in {
  display: block;
  height: 100%;
  overflow: hidden;
  padding: 2px 7px;
  box-sizing: border-box;
}

.bar .l1,
.bar .l2 {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  line-height: 15px;
}

.bar .l1 {
  font-size: 12.5px;
  font-weight: 600;
}

.bar .l2 {
  font-size: 11px;
}

/* 縦向きは幅が狭いので、2行目は札と補足を語の単位で折り返して積む */
.vert .bar .in {
  padding: 3px 5px;
}

.vert .bar .l2 {
  display: flex;
  flex-wrap: wrap;
  column-gap: 0;
  white-space: nowrap;
}

.bar.w-s .in {
  padding: 2px 4px;
}

.bar.w-s .rest {
  display: none;
}

.bar.w-xs .in {
  padding-top: 9px;
  text-align: center;
}

.vert .bar.w-xs .in {
  padding: 1px 4px;
  text-align: left;
}

.bar.w-xs .l2 {
  display: none;
}

.bar.w-0 .in {
  display: none;
}

.bar .sl {
  display: inline-block;
  margin-right: 6px;
  padding: 0 5px;
  border-radius: 7px;
  background: var(--line);
  color: var(--tl-on);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 13px;
}

.bar.st-todo .sl,
.bar.st-wait .sl {
  padding: 0 4px;
  border: 1px solid var(--pb-7);
  background: none;
  color: var(--pb-text-muted);
}

.bar .rest {
  color: var(--pb-text-muted);
}

.bar .rest.dz {
  color: var(--pb-danger-text);
  font-weight: 600;
}

/* 押している：終了から「いま」まで、橙の破線 */
.tail {
  position: absolute;
  pointer-events: none;
}

.horz .tail {
  border-top: 2px dashed var(--tl-late-line);
}

.vert .tail {
  border-left: 2px dashed var(--tl-late-line);
}

/* iPad 横は、タイムラインの右に詳細を並べる（2.7.6 のガントと同じ 420px） */
.side .detail-pane {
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
</style>

<style>
/*
 * モバイル表示のタイムラインの色（2.7.7「さくら」）。**PC（`TimelinePage` の `.tl-page`）の値を、
 * この画面の根 `.tl-mpage` の上で差し替える。** `:root` にも本体のトークンにも置かない（5.15「状態の色」）。
 * scoped にしない理由は PC と同じ（ダークの指定がライトの値に負けないように）。
 */
.tl-mpage {
  --tl-todo-bg: var(--pb-1);
  --tl-todo-line: var(--pb-8);
  --tl-wait-line: var(--pb-danger);
  --tl-prog-bg: oklch(0.925 0.045 250);
  --tl-prog-line: oklch(0.68 0.11 252);
  --tl-late-bg: oklch(0.935 0.05 40);
  --tl-late-line: oklch(0.75 0.12 42);
  --tl-done-bg: oklch(0.945 0.035 155);
  --tl-done-line: oklch(0.76 0.08 155);
  --tl-on: oklch(0.22 0.03 250);
  --tl-sub-bg: color-mix(in srgb, var(--pb-11) 7%, transparent);
}

[data-theme='dark'] .tl-mpage {
  --tl-todo-bg: var(--pb-2);
  --tl-prog-bg: oklch(0.35 0.06 252);
  --tl-prog-line: oklch(0.77 0.10 252);
  --tl-late-bg: oklch(0.37 0.06 40);
  --tl-late-line: oklch(0.80 0.10 42);
  --tl-done-bg: oklch(0.33 0.04 155);
  --tl-done-line: oklch(0.72 0.07 155);
  --tl-on: oklch(0.18 0.02 250);
  --tl-sub-bg: color-mix(in srgb, var(--pb-11) 9%, transparent);
}
</style>
