/**
 * タイムラインのモバイル表示の寸法と向き（`GuiDesign.md` 2.7.7）。画面の部品から切り離し、単体テストで確かめる。
 *
 * - **スマホは画面の長い方向に時間を流す**（縦持ちは縦、横に倒すと横）。タブレットは向きによらず横
 * - 重なりは 5.15「行とレーン」のメインとサブのまま（`model.ts` の `assignLanes`）。横向きはサブを行として
 *   下に足し、縦向きは列として右に足す
 */
import type { Bar } from './model'
import { BAR_H, LANE_H, ROW_PAD, laneTop } from './model'
import { HOUR, SEC } from './time'

export type MobileLayoutKind = 'phone' | 'tablet-portrait' | 'tablet-landscape'

/** 時間を縦に流すか。スマホの縦持ちだけ */
export function isVertical(layout: MobileLayoutKind, landscape: boolean): boolean {
  return layout === 'phone' && !landscape
}

/** 縦向きの列の幅（メイン 104px・サブ 76px）と、1時間の高さ（84px） */
export const MAIN_COL_W = 104
export const SUB_COL_W = 76
export const V_HOUR_PX = 84
/** 縦向きの時刻の列の幅・エピックの見出しの高さ */
export const V_TIME_W = 44
export const V_HEAD_H = 46

/** 横向きの1時間の幅（スマホの横持ち 110px・タブレット 150px）。行の見出しの幅・時間軸の高さ */
export const H_HOUR_PX_PHONE = 110
export const H_HOUR_PX_TABLET = 150
export const H_LABEL_W = 104
export const H_AXIS_H = 32

/** 片方だけの予定（`[┄` / `┄]`）の、時間の向きの長さ */
export const HALF_LEN = 40

/** 1秒の長さ（px）。拡大縮小は持たない */
export function ppsOf(layout: MobileLayoutKind, vertical: boolean): number {
  const perHour = vertical ? V_HOUR_PX : layout === 'phone' ? H_HOUR_PX_PHONE : H_HOUR_PX_TABLET
  return perHour / (HOUR / SEC)
}

/** 縦向きで、行（エピック）の中のレーンの左端と幅。メインが先頭、サブはその右に 76px ずつ */
export function laneColumn(lane: number): { left: number; width: number } {
  if (lane === 0) return { left: 0, width: MAIN_COL_W }
  return { left: MAIN_COL_W + (lane - 1) * SUB_COL_W, width: SUB_COL_W }
}

/** 縦向きの行（エピック）の幅 */
export function rowColumnWidth(lanes: number): number {
  return MAIN_COL_W + Math.max(0, lanes - 1) * SUB_COL_W
}

/** 時間の向きのバーの区間（px）。`pos(t)` は描く範囲の始まりからの長さ */
export function barSpan(b: Pick<Bar, 's' | 'e'>, pos: (t: number) => number): { at: number; len: number } {
  if (b.s !== null && b.e !== null) {
    const at = pos(b.s)
    return { at, len: Math.max(3, pos(b.e) - at) }
  }
  if (b.s !== null) return { at: pos(b.s), len: HALF_LEN }
  return { at: pos(b.e ?? 0) - HALF_LEN, len: HALF_LEN }
}

/**
 * バーの箱（本体の中の絶対位置）。横向きは 5.15 と同じくレーンを行の中で下に積み、
 * 縦向きはレーンを列にして右に並べる。`rowStart` は横向きなら行の上端、縦向きなら行の左端
 */
export function barBox(
  vertical: boolean,
  span: { at: number; len: number },
  lane: number,
  rowStart: number,
): { left: number; top: number; width: number; height: number } {
  if (vertical) {
    const c = laneColumn(lane)
    return { left: rowStart + c.left + 2, top: span.at, width: c.width - 4, height: span.len }
  }
  return { left: span.at, top: rowStart + laneTop(lane), width: span.len, height: BAR_H }
}

/** 横向きのサブのレーンの地（行の中の上端と高さ） */
export function subBand(lane: number): { top: number; height: number } {
  return { top: ROW_PAD + lane * LANE_H, height: LANE_H }
}

/**
 * 縮め方（5.15「バー（2行固定）」）。横向きは幅、縦向きは高さで決める——縦向きは幅が列で決まっているので、
 * 短いバーは2行目を消し（34px 未満）、さらに短ければ文字を消す（12px 未満）
 */
export type FitClass = 'w-0' | 'w-xs' | 'w-s' | ''

export function fitClass(vertical: boolean, len: number): FitClass {
  if (len < 12) return 'w-0'
  if (len < 34) return 'w-xs'
  if (!vertical && len < 96) return 'w-s'
  return ''
}
