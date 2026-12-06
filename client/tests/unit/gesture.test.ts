/**
 * タッチの操作の判定（src/lib/gesture.ts）の単体テスト。
 * 走らせ方：`cd client && npm run test:unit`（Node の `node --test`。依存を足さない。Testing.md 6.2）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  decideAxis,
  FLICK_PX_PER_MS,
  settleSwipe,
  shouldCloseSheet,
  SLOP_PX,
  swipeOffset,
  velocityOf,
} from '../../src/lib/gesture.ts'

describe('decideAxis（どちらの軸へ動き出したか）', () => {
  it('動き始めの距離に届くまでは決めない', () => {
    assert.equal(decideAxis(0, 0), null)
    assert.equal(decideAxis(SLOP_PX - 1, 0), null)
    assert.equal(decideAxis(-(SLOP_PX - 1), SLOP_PX - 1), null)
  })

  it('届いたら、大きく動いた軸に決める', () => {
    assert.equal(decideAxis(-SLOP_PX, 2), 'x')
    assert.equal(decideAxis(3, SLOP_PX), 'y')
    assert.equal(decideAxis(-30, -12), 'x')
  })

  it('斜め45度は縦のスクロールに譲る', () => {
    assert.equal(decideAxis(SLOP_PX, SLOP_PX), 'y')
    assert.equal(decideAxis(-20, 20), 'y')
  })
})

describe('swipeOffset（スワイプ中の行のずれ）', () => {
  const W = 120

  it('右へは閉じた位置より先へ動かない', () => {
    assert.equal(swipeOffset(0, 40, W), 0)
    assert.equal(swipeOffset(-W, W + 30, W), 0)
  })

  it('操作の幅までは指に付いていく', () => {
    assert.equal(swipeOffset(0, -50, W), -50)
    assert.equal(swipeOffset(0, -W, W), -W)
    assert.equal(swipeOffset(-W, 30, W), -W + 30)
  })

  it('操作の幅を超えた分は 1/3 に縮める', () => {
    assert.equal(swipeOffset(0, -W - 30, W), -W - 10)
    assert.equal(swipeOffset(-W, -60, W), -W - 20)
  })
})

describe('settleSwipe（離したとき開いたままにするか）', () => {
  const W = 120

  it('ゆっくりなら、操作の幅の半分を越えたかで決める', () => {
    assert.equal(settleSwipe(-W / 2, 0, W), false)
    assert.equal(settleSwipe(-W / 2 - 1, 0, W), true)
    assert.equal(settleSwipe(-W, 0.1, W), true)
  })

  it('左へ弾いたら、短くても開く', () => {
    assert.equal(settleSwipe(-10, -FLICK_PX_PER_MS, W), true)
  })

  it('右へ弾いたら、深く開いていても閉じる', () => {
    assert.equal(settleSwipe(-W, FLICK_PX_PER_MS, W), false)
  })
})

describe('shouldCloseSheet（下へ引いて閉じるか）', () => {
  const H = 300

  it('上へ引いても閉じない', () => {
    assert.equal(shouldCloseSheet(-50, 2, H), false)
    assert.equal(shouldCloseSheet(0, 2, H), false)
  })

  it('高さの 1/3 を越えたら閉じる', () => {
    assert.equal(shouldCloseSheet(H / 3, 0, H), false)
    assert.equal(shouldCloseSheet(H / 3 + 1, 0, H), true)
  })

  it('下へ弾いたら、短くても閉じる', () => {
    assert.equal(shouldCloseSheet(5, FLICK_PX_PER_MS, H), true)
    assert.equal(shouldCloseSheet(5, FLICK_PX_PER_MS - 0.01, H), false)
  })
})

describe('velocityOf（速さ）', () => {
  it('距離を時間で割る。時間が進んでいなければ 0', () => {
    assert.equal(velocityOf(100, 1000, 40, 1100), -0.6)
    assert.equal(velocityOf(0, 5, 30, 5), 0)
    assert.equal(velocityOf(0, 5, 30, 4), 0)
  })
})
