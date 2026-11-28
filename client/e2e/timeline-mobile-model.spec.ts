import { expect, test } from '@playwright/test'

import {
  barBox,
  barSpan,
  fitClass,
  HALF_LEN,
  isVertical,
  laneColumn,
  MAIN_COL_W,
  ppsOf,
  rowColumnWidth,
  SUB_COL_W,
  subBand,
  V_HOUR_PX,
} from '../src/plugins/event_view/mobile'
import { BAR_H, LANE_H, ROW_PAD, assignLanes, laneTop } from '../src/plugins/event_view/model'

/**
 * タイムラインのモバイル表示の寸法と向き（`src/plugins/event_view/mobile.ts`、GuiDesign.md 2.7.7）。
 * プラグインの部品は拡張子なしで import し合うので、`timeline-model.spec.ts` と同じく Playwright で走らせる。
 */

const MIN = 60_000
const HOUR = 60 * MIN

test.describe('向き', () => {
  test('スマホの縦持ちだけ時間を縦に流す。横に倒すと横、タブレットは向きによらず横', () => {
    expect(isVertical('phone', false)).toBe(true)
    expect(isVertical('phone', true)).toBe(false)
    expect(isVertical('tablet-portrait', false)).toBe(false)
    expect(isVertical('tablet-landscape', true)).toBe(false)
  })

  test('縦向きの1時間は 84px。横向きはスマホ 110px・タブレット 150px', () => {
    expect(ppsOf('phone', true) * 3600).toBeCloseTo(V_HOUR_PX)
    expect(ppsOf('phone', false) * 3600).toBeCloseTo(110)
    expect(ppsOf('tablet-portrait', false) * 3600).toBeCloseTo(150)
    expect(ppsOf('tablet-landscape', false) * 3600).toBeCloseTo(150)
  })
})

test.describe('縦向きの列（メイン 104px・サブ 76px）', () => {
  test('メインが先頭、サブはその右に 76px ずつ', () => {
    expect(laneColumn(0)).toEqual({ left: 0, width: 104 })
    expect(laneColumn(1)).toEqual({ left: 104, width: 76 })
    expect(laneColumn(2)).toEqual({ left: 180, width: 76 })
  })

  test('行の幅はレーンの数で決まる', () => {
    expect(rowColumnWidth(1)).toBe(MAIN_COL_W)
    expect(rowColumnWidth(3)).toBe(MAIN_COL_W + 2 * SUB_COL_W)
    // レーンが0（数え違い）でもメインの幅は残す
    expect(rowColumnWidth(0)).toBe(MAIN_COL_W)
  })

  test('assignLanes の結果をそのまま列にする（5.15 のメインとサブの規則）', () => {
    const t0 = Date.UTC(2026, 9, 25, 1)
    const bars = [
      { seq: 1, s: t0, e: t0 + HOUR, chk: true },
      { seq: 2, s: t0, e: t0 + HOUR, chk: false },
      { seq: 3, s: t0 + 30 * MIN, e: t0 + 2 * HOUR, chk: false },
      { seq: 4, s: t0 + HOUR, e: t0 + 2 * HOUR, chk: false },
    ]
    const { lane, lanes } = assignLanes(bars)
    expect(lanes).toBe(3)
    expect([1, 2, 3, 4].map((s) => lane.get(`t${s}`))).toEqual([0, 1, 2, 1])
    expect(rowColumnWidth(lanes)).toBe(104 + 76 * 2)
  })
})

test.describe('バーの箱', () => {
  const pos = (t: number) => t / 1000

  test('両端があれば区間、片方だけなら 40px', () => {
    expect(barSpan({ s: 10_000, e: 70_000 }, pos)).toEqual({ at: 10, len: 60 })
    expect(barSpan({ s: 10_000, e: null }, pos)).toEqual({ at: 10, len: HALF_LEN })
    expect(barSpan({ s: null, e: 70_000 }, pos)).toEqual({ at: 70 - HALF_LEN, len: HALF_LEN })
    // 短すぎても押せる長さは残さないが、見えなくはしない（3px）
    expect(barSpan({ s: 10_000, e: 10_500 }, pos).len).toBe(3)
  })

  test('横向き：レーンを行の中で下に積む（5.15 の寸法）', () => {
    expect(barBox(false, { at: 30, len: 120 }, 0, 0)).toEqual({ left: 30, top: laneTop(0), width: 120, height: BAR_H })
    expect(barBox(false, { at: 30, len: 120 }, 2, 0).top).toBe(ROW_PAD + 2 * LANE_H + (LANE_H - BAR_H) / 2)
    expect(subBand(1)).toEqual({ top: ROW_PAD + LANE_H, height: LANE_H })
  })

  test('縦向き：レーンを列にして右に並べ、長さは高さになる', () => {
    expect(barBox(true, { at: 84, len: 42 }, 0, 0)).toEqual({ left: 2, top: 84, width: 100, height: 42 })
    expect(barBox(true, { at: 84, len: 42 }, 2, 0)).toEqual({ left: 182, top: 84, width: 72, height: 42 })
  })
})

test.describe('縮め方', () => {
  test('横向きは幅で 96・34・12px を境に縮める（5.15）', () => {
    expect(fitClass(false, 120)).toBe('')
    expect(fitClass(false, 95)).toBe('w-s')
    expect(fitClass(false, 33)).toBe('w-xs')
    expect(fitClass(false, 11)).toBe('w-0')
  })

  test('縦向きは高さで 34・12px を境に縮める（幅は列で決まっているので w-s を使わない）', () => {
    expect(fitClass(true, 60)).toBe('')
    expect(fitClass(true, 33)).toBe('w-xs')
    expect(fitClass(true, 11)).toBe('w-0')
  })
})
