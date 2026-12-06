/**
 * タッチの操作の判定（`GuiDesign.md` 2.7.4）。行のスワイプ・ボトムシート・編集モードの部品が使う。
 *
 * **DOM に触れない純粋な関数にしてある**——`node --test`（`client/tests/unit/`）で境界を確かめるため。
 * 部品はポインタのイベントから距離と速さを測り、ここへ渡して結果だけを使う。
 */

/** 動き始めとみなす距離（px）。これを超えるまでは軸を決めない */
export const SLOP_PX = 10

export type Axis = 'x' | 'y' | null

/**
 * 指がどちらの軸へ動き出したか。**決まるまでは null**（まだ取り合わない）。
 *
 * 縦の動きが横と同じか大きければ `y`——**迷ったら縦のスクロールに譲る**。一覧の中では
 * 縦のスクロールが主で、行のスワイプは従だから。
 */
export function decideAxis(dx: number, dy: number, slop = SLOP_PX): Axis {
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  if (Math.max(ax, ay) < slop) return null
  return ax > ay ? 'x' : 'y'
}

/**
 * 行をスワイプしている間の、行の横のずれ（px。左が負）。
 *
 * - `base` はスワイプを始めたときのずれ（閉じていれば 0、開いていれば `-actionsWidth`）
 * - 右へは 0 より先へ動かない（右のスワイプに操作は無い）
 * - 左は操作の幅を超えたら、超えた分を 1/3 に縮める（引っ張っている手応え）
 */
export function swipeOffset(base: number, dx: number, actionsWidth: number): number {
  const raw = base + dx
  if (raw >= 0) return 0
  const max = -actionsWidth
  if (raw >= max) return raw
  return max + (raw - max) / 3
}

/** 速いとみなす速さ（px/ms）。短く弾いたときは距離が足りなくても向きに従う */
export const FLICK_PX_PER_MS = 0.5

/**
 * 指を離したとき、行を開いたままにするか。
 *
 * 弾いた（速い）ときは向きで決め、ゆっくりのときは操作の幅の半分を越えたかで決める。
 * `velocity` は横の速さ（px/ms。左が負）。
 */
export function settleSwipe(offset: number, velocity: number, actionsWidth: number): boolean {
  if (velocity <= -FLICK_PX_PER_MS) return true
  if (velocity >= FLICK_PX_PER_MS) return false
  return -offset > actionsWidth / 2
}

/**
 * ボトムシートを下へ引いて離したとき、閉じるか。
 *
 * 弾いて下ろした（速い）か、シートの高さの 1/3 より下まで引いたら閉じる。上へは閉じない。
 * `dy` は下が正、`velocity` も下が正（px/ms）。
 */
export function shouldCloseSheet(dy: number, velocity: number, sheetHeight: number): boolean {
  if (dy <= 0) return false
  if (velocity >= FLICK_PX_PER_MS) return true
  return dy > sheetHeight / 3
}

/** 速さ（px/ms）。2点の位置と時刻から求める。時刻が同じなら 0 */
export function velocityOf(fromPos: number, fromTime: number, toPos: number, toTime: number): number {
  const dt = toTime - fromTime
  if (dt <= 0) return 0
  return (toPos - fromPos) / dt
}
