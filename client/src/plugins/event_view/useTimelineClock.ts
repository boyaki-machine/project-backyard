import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import type { Ref } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

import { useMiddleDragPan } from '../../composables/useMiddleDragPan'
import { uiText } from '../../locales/ui'
import {
  MIN,
  PPS_MAX,
  PPS_MIN,
  SEC,
  ZOOMS,
  atOf,
  clock,
  fromLocalInput,
  isWallMultiple,
  monthDay,
  needsRewindow,
  ppsForSpan,
  spanOf,
  tickScale,
  wallTicks,
  windowRange,
  zoomAt,
  zoomOf,
} from './time'
import type { SpanKey, ZoomKey } from './time'

/** 時刻と見る範囲が画面から借りるもの */
export interface TimelineClockDeps {
  route: RouteLocationNormalizedLoaded
  setQuery: (patch: Record<string, string>) => void
  /** 見る人のタイムゾーン・計画の基準のタイムゾーン */
  viewTz: Readonly<Ref<string>>
  baseTz: Readonly<Ref<string>>
  /** タイムライン変更推移を見ている版の位置（見ていなければ null）。「いま」の札を避けるかを決める */
  step: Readonly<Ref<number | null>>
  /** 最初の取得が済んだか。済んだら「いま」を `[いま]` と同じ位置に置く */
  loaded: Readonly<Ref<boolean>>
  /** 行の見出しの幅 */
  labelW: number
}

/** 表示期間の選択肢の文言 */
export const spanLabelSources: Record<SpanKey, string> = { '1h': '1時間', '3h': '3時間', '6h': '6時間', '12h': '12時間', '1d': '1日' }

const NOW_TAG_W = 64

/**
 * タイムラインの時刻・拡大縮小・スクロール・表示期間・時間軸の目盛り（`GuiDesign.md` 5.15
 * 「拡大縮小」「表示期間」「時間軸の範囲」）。`TimelinePage` から切り出した（pb-431）。
 *
 * **描く範囲は、見えている左端 `winLeft` から1画面を真ん中に、前後3画面ずつ**で、端へ近づいたら
 * `placeLeft` で描き直す。1秒の幅（`pps`）と表示期間は URL のクエリ（`zoom`・`span`・`at`）から当てる。
 * 「いま」は毎秒（秒の段階）か毎分だけ進め、画面は自動で流さない。
 */
export function useTimelineClock(deps: TimelineClockDeps) {
  const { route, setQuery, viewTz, baseTz, step, loaded, labelW: LW } = deps

  // ── 時刻・拡大縮小・スクロール ─────────────────────────────────

  const now = ref(Date.now())
  const tickNow = ref(Date.now())
  const pps = ref(ZOOMS[zoomOf(route.query.zoom)])
  const withSec = computed(() => pps.value >= 1)
  const scroller = useTemplateRef<HTMLDivElement>('scroller')
  // 中ボタンのドラッグで横へ送る（5.15。ガントの 5.14「拡大縮小」に揃える）。描き直しは onScroll が受け持つ
  useMiddleDragPan(scroller)
  const scrollLeft = ref(0)
  const bodyW = ref(800)

  /**
   * 描く範囲（5.15「時間軸の範囲」。pb-320）。**見えている左端 `winLeft` から1画面を真ん中に、前後3画面ずつ。**
   * チケットの有無で切れない。端へ近づいたら `placeLeft` で描き直す
   */
  const winLeft = ref(Date.now())
  /** 1画面ぶんの時間（ms） */
  const viewMs = computed(() => (bodyW.value / pps.value) * SEC)
  const range = computed(() => windowRange(winLeft.value, viewMs.value))

  /** スクロールの位置の時刻 */
  function timeAtScroll(px = 0): number {
    return range.value.t0 + ((scrollLeft.value + px) / pps.value) * SEC
  }

  /** 見えている左端の時刻。スクロールと描き直しのたびに覚える（幅が変わったときに保つため） */
  let lastLeft = winLeft.value
  /** 最初の位置に置き終えたか。置く前のスクロール・幅の変化・表示期間の変化では描き直さない */
  let placed = false

  /** 見えている左端を `left` にして描き直す（見ている時刻を動かさない） */
  async function placeLeft(left: number): Promise<void> {
    lastLeft = left
    winLeft.value = left
    await nextTick()
    const el = scroller.value
    if (!el) return
    el.scrollLeft = X(left)
    scrollLeft.value = el.scrollLeft
  }

  function X(t: number): number {
    return (t - range.value.t0) * (pps.value / SEC)
  }
  const trackW = computed(() => Math.max(0, X(range.value.t1)))

  let rewindowing = false
  function onScroll(): void {
    scrollLeft.value = scroller.value?.scrollLeft ?? 0
    // 端へ近づいたら描き直す（チケットの無い過去・未来へも行ける）
    if (rewindowing || !placed) return
    const left = timeAtScroll()
    lastLeft = left
    if (!needsRewindow(range.value, left, viewMs.value)) return
    rewindowing = true
    void placeLeft(left).finally(() => (rewindowing = false))
  }

  /** 1秒の幅を変える。**`anchorPx`（本体の左端からの位置）の下の時刻を動かさない** */
  async function setPps(next: number, anchorPx: number): Promise<void> {
    const el = scroller.value
    const clamped = Math.min(PPS_MAX, Math.max(PPS_MIN, next))
    if (!el) {
      pps.value = clamped
      return
    }
    const t = range.value.t0 + ((el.scrollLeft + anchorPx) / pps.value) * SEC
    pps.value = clamped
    await placeLeft(t - (anchorPx / clamped) * SEC)
  }

  /** 段階のボタンの中心：「いま」が見えていれば「いま」、そうでなければ本体の中央 */
  function levelAnchor(): number {
    const x = X(now.value) - scrollLeft.value
    return x >= 0 && x <= bodyW.value ? x : bodyW.value / 2
  }

  function pickZoom(k: ZoomKey): void {
    // 倍率を変えたら表示期間は外す（5.15「表示期間」）
    setQuery({ zoom: k === 'min' ? '' : k, span: '', at: '' })
  }

  watch(
    () => route.query.zoom,
    (z) => {
      if (spanOf(route.query.span) === null) void setPps(ZOOMS[zoomOf(z)], levelAnchor())
    },
  )

  // ── 表示期間（5.15「表示期間」。pb-320）──────────────────────────

  const spanKey = computed<SpanKey | null>(() => spanOf(route.query.span))
  const atMs = computed<number | null>(() => atOf(route.query.at))
  /** ヘッダの札：選んだ期間と開始（`1日・10/25 06:00`）。どちらも無ければ「表示期間」 */
  const spanChip = computed(() => {
    const parts: string[] = []
    if (spanKey.value !== null) parts.push(uiText(spanLabelSources[spanKey.value]))
    if (atMs.value !== null) parts.push(`${monthDay(viewTz.value, atMs.value)} ${clock(viewTz.value, atMs.value)}`)
    return parts.length > 0 ? parts.join('・') : uiText('表示期間')
  })

  /** URL の表示期間を当てる。期間があればその幅に収め、開始日時（無ければ「いま」を 30%）を左に置く */
  async function applySpan(): Promise<void> {
    const k = spanKey.value
    const at = atMs.value
    if (k === null) {
      if (at !== null) await placeLeft(at)
      return
    }
    pps.value = ppsForSpan(k, bodyW.value, PPS_MIN, PPS_MAX)
    await placeLeft(at ?? now.value - viewMs.value * 0.3)
  }

  function pickSpan(raw: string): void {
    setQuery({ span: spanOf(raw) ?? '' })
  }

  function pickAt(raw: string): void {
    const t = raw === '' ? null : fromLocalInput(viewTz.value, raw)
    setQuery({ at: t === null ? '' : String(t) })
  }

  watch([() => route.query.span, () => route.query.at], () => {
    if (placed) void applySpan()
  })

  const currentZoom = computed(() => zoomAt(pps.value))

  function onWheel(e: WheelEvent): void {
    if (!(e.ctrlKey || e.metaKey)) return
    e.preventDefault()
    const el = scroller.value
    if (!el) return
    const px = e.clientX - el.getBoundingClientRect().left - LW
    if (spanKey.value !== null || atMs.value !== null) setQuery({ span: '', at: '' })
    void setPps(pps.value * Math.exp(-e.deltaY * 0.002), Math.max(0, px))
  }

  /** `[いま]`：「いま」を本体の幅の 30% の位置へ送る */
  function toNow(): void {
    scrollToTime(now.value)
  }

  function scrollToTime(t: number): void {
    void placeLeft(t - viewMs.value * 0.3)
  }

  const zoomText = computed(() => {
    const p = pps.value
    if (p >= 1) return uiText('1秒＝{value0}px', { value0: +p.toFixed(2) })
    if (p * 60 >= 6) return uiText('1分＝{value0}px', { value0: +(p * 60).toFixed(1) })
    return uiText('1時間＝{value0}px', { value0: Math.round(p * 3600) })
  })

  // ── 時間軸の目盛り ───────────────────────────────────────────

  const visible = computed(() => {
    const x0 = Math.max(0, scrollLeft.value - 80)
    const x1 = Math.min(trackW.value, scrollLeft.value + bodyW.value + 80)
    const toT = (x: number) => range.value.t0 + (x / pps.value) * SEC
    return { x0, x1, t0: toT(x0), t1: toT(x1) }
  })

  const scale = computed(() => tickScale(pps.value))

  const axisTicks = computed(() => {
    const { t0, t1 } = visible.value
    const sc = scale.value
    const nx = X(now.value)
    const near = (x: number, w: number) => step.value === null && x + w > nx - NOW_TAG_W / 2 - 4 && x < nx + NOW_TAG_W / 2 + 4
    const ticks: { x: number; major: boolean }[] = []
    const minors: { x: number; text: string }[] = []
    const majors: { x: number; text: string; left: boolean }[] = []
    for (const t of wallTicks(viewTz.value, t0, t1, sc.minor)) {
      const x = X(t)
      const major = isWallMultiple(viewTz.value, t, sc.major)
      ticks.push({ x, major })
      // 日の変わり目（0時）は時刻の代わりに日付（5.15「拡大縮小」。pb-320）
      const midnight = isWallMultiple(viewTz.value, t, 86400)
      if (major) {
        const text = midnight ? monthDay(viewTz.value, t) : clock(viewTz.value, t, sc.major < 60)
        const w = text.length * 7 + 8
        if (!near(x, w)) majors.push({ x, text, left: false })
        else if (!near(x - w - 8, w)) majors.push({ x, text, left: true })
      } else {
        const text = midnight ? monthDay(viewTz.value, t) : clock(viewTz.value, t, sc.minor < 60)
        if (!near(x, text.length * 6.5 + 6)) minors.push({ x, text })
      }
    }
    return { ticks, minors, majors }
  })

  const gridLines = computed(() => {
    const { t0, t1 } = visible.value
    const sc = scale.value
    return wallTicks(viewTz.value, t0, t1, sc.fine).map((t) => ({
      x: X(t) - visible.value.x0,
      cls: isWallMultiple(viewTz.value, t, sc.major) ? 'M' : isWallMultiple(viewTz.value, t, sc.minor) ? 'm' : 'f',
    }))
  })

  /** 「いま」が描く範囲にあるか（外なら線と札を描かない。スクロールの幅を広げない） */
  const nowInRange = computed(() => now.value >= range.value.t0 && now.value <= range.value.t1)

  /** 角の日付は、見えている左端の日（日をまたいで送ったとき、どの日を見ているかが分かる） */
  const cornerDate = computed(() => monthDay(viewTz.value, timeAtScroll()))
  const cornerZone = computed(() =>
    baseTz.value === viewTz.value
      ? uiText('基準 {value0}', { value0: baseTz.value })
      : uiText('表示 {value0}（基準 {value1}）', { value0: viewTz.value, value1: baseTz.value }),
  )

  // ── 起動と追随 ───────────────────────────────────────────────

  /** プロジェクトを開き直したとき。次に取れたら「いま」の位置へ置き直す */
  function unplace(): void {
    placed = false
  }

  function measure(): void {
    bodyW.value = Math.max(100, (scroller.value?.clientWidth ?? 900) - LW)
  }

  let clockTimer: ReturnType<typeof setInterval> | undefined
  let resizeObserver: ResizeObserver | null = null

  onMounted(() => {
    clockTimer = setInterval(() => {
      const t = Date.now()
      tickNow.value = t
      // 「いま」の線は、秒の段階では毎秒、それ以外は毎分だけ描き直す
      if (withSec.value || Math.floor(t / MIN) !== Math.floor(now.value / MIN)) now.value = t
    }, SEC)
    resizeObserver = new ResizeObserver(measure)
    if (scroller.value) resizeObserver.observe(scroller.value)
  })

  onUnmounted(() => {
    clearInterval(clockTimer)
    resizeObserver?.disconnect()
  })

  // 最初に取れたら「いま」を `[いま]` と同じ位置に置く
  watch(loaded, async (v) => {
    if (!v || placed) return
    await nextTick()
    measure()
    if (spanKey.value !== null || atMs.value !== null) await applySpan()
    else await placeLeft(now.value - viewMs.value * 0.3)
    placed = true
  })

  // 幅が変わったら、見ている左端を保って描き直す。表示期間が付いていれば同じ期間が収まるように合わせ直す
  watch(bodyW, (w, old) => {
    if (!placed || w === old) return
    if (spanKey.value !== null) pps.value = ppsForSpan(spanKey.value, w, PPS_MIN, PPS_MAX)
    void placeLeft(lastLeft)
  })

  return {
    now, tickNow, pps, withSec, scroller, scrollLeft, bodyW, range, X, trackW,
    onScroll, pickZoom, currentZoom, onWheel, toNow, scrollToTime, zoomText,
    spanKey, atMs, spanChip, pickSpan, pickAt,
    visible, axisTicks, gridLines, nowInRange, cornerDate, cornerZone,
    unplace,
  }
}
