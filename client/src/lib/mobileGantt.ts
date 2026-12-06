/**
 * モバイル表示のガントの判定（`GuiDesign.md` 2.7.6）。画面（`MobileGanttPage`）から計算だけを抜き出し、
 * 単体テストで確かめる。時間の扱い（壁時計・吸着）は PC の `lib/gantt` をそのまま使う。
 *
 * **このファイルは他のモジュールを実行時に読み込まない**（単体テストは Node の `node --test` で、
 * `lib/gantt/time.ts` は文言の読み込みを伴う）。壁時計の関数は画面から渡す。
 */

/** 1日（ms）と、1日の幅の上限・下限。`lib/gantt/time.ts` の `DAY` / `PPD_MIN` / `PPD_MAX` と同じ値 */
const DAY = 86_400_000
const PPD_MIN = 1.2
const PPD_MAX = 5760

/** 壁時計の関数（`lib/gantt/time.ts` の `wall` / `wallParts`） */
export interface WallFns {
  wall: (tz: string, y: number, m: number, d: number, h?: number, mi?: number) => number
  wallParts: (tz: string, ms: number) => { y: number; m: number; d: number; h: number; mi: number }
}

/** 拡大縮小の切替（`日` / `週` / `月`）。1日の幅は PC の段階（5.14「拡大縮小」）と同じ */
export const MOBILE_ZOOMS = [
  { key: 'day', ppd: 44 },
  { key: 'week', ppd: 16 },
  { key: 'month', ppd: 5 },
] as const
export type MobileZoom = (typeof MOBILE_ZOOMS)[number]['key']

/** いまの幅に最も近い切替。どれからも離れていれば `null`（ピンチの途中など、どれも押された形にしない） */
export function zoomOf(ppd: number): MobileZoom | null {
  let best: MobileZoom | null = null
  let bd = Infinity
  for (const z of MOBILE_ZOOMS) {
    const d = Math.abs(Math.log(z.ppd / ppd))
    if (d < bd) {
      bd = d
      best = z.key
    }
  }
  return bd < 0.25 ? best : null
}

/** 時刻から時間軸の上の位置（px）。PC と同じく線形に置く */
export function xOf(t: number, t0: number, ppd: number): number {
  return ((t - t0) / DAY) * ppd
}

/** 位置（px）から時刻 */
export function tOf(x: number, t0: number, ppd: number): number {
  return t0 + (x / ppd) * DAY
}

/**
 * 2本指のピンチ（2.7.6「拡大縮小」）。指の間隔の比で1日の幅を変え、**指の中点の下の時刻を動かさない**
 * ように横のスクロール量を求め直す。`center` はスクロールの枠の左端から測った中点（時間軸の部分）。
 */
export function pinch(
  start: { ppd: number; dist: number; scrollLeft: number },
  dist: number,
  center: number,
): { ppd: number; scrollLeft: number } {
  const ratio = start.dist > 0 ? dist / start.dist : 1
  const ppd = Math.min(PPD_MAX, Math.max(PPD_MIN, start.ppd * ratio))
  // 中点の下にある時間軸の位置（px）は、幅の比で伸び縮みする
  const under = start.scrollLeft + center
  const scrollLeft = Math.max(0, (under * ppd) / start.ppd - center)
  return { ppd, scrollLeft }
}

/**
 * 予定の端を1日ずらす（帯のシートの `−` `＋`）。**基準タイムゾーンの壁時計で日を足す**——夏時間の日も
 * 時刻を保つ（終日なら0時のまま）。
 */
export function shiftDays(t: number, tz: string, n: number, fns: WallFns): number {
  const p = fns.wallParts(tz, t)
  return fns.wall(tz, p.y, p.m, p.d + n, p.h, p.mi) + (t - fns.wall(tz, p.y, p.m, p.d, p.h, p.mi))
}

export interface Span {
  s: number | null
  e: number | null
}

/**
 * シートで端を1日ずらした結果。**開始は期日を越えない・期日は開始より前にならない**（どちらも
 * 少なくとも1日空ける。終日の帯の最短は1日）。越えるなら動かさない（`null`）。
 */
export function stepSpan(span: Span, end: 's' | 'e', n: number, tz: string, fns: WallFns): Span | null {
  const v = span[end]
  if (v === null) return null
  const next = shiftDays(v, tz, n, fns)
  if (end === 's' && span.e !== null && next >= span.e) return null
  if (end === 'e' && span.s !== null && next <= span.s) return null
  return { ...span, [end]: next }
}

/** 編集中、指が枠の左右の端 32px に入ったら横へ送る量（5.14「本体の左右の端 32px に寄せると横へ送る」） */
export const EDGE_PX = 32
export const EDGE_MAX_STEP = 18

export function edgeStep(x: number, left: number, right: number): number {
  if (x < left + EDGE_PX) return -Math.ceil(EDGE_MAX_STEP * Math.min(1, (left + EDGE_PX - x) / EDGE_PX))
  if (x > right - EDGE_PX) return Math.ceil(EDGE_MAX_STEP * Math.min(1, (x - (right - EDGE_PX)) / EDGE_PX))
  return 0
}

/** 土日祝の塗りの慣習（5.14「土日祝」）。見る人のタイムゾーンで選ぶ */
export function calendarStyle(viewTz: string): 'east' | 'other' {
  return viewTz === 'Asia/Tokyo' || viewTz === 'Asia/Seoul' ? 'east' : 'other'
}
