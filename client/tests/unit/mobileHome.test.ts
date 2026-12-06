/**
 * モバイル表示のホーム・一覧・検索の判定（src/lib/mobileHome.ts）の単体テスト。
 * 走らせ方：`cd client && npm run test:unit`（Testing.md 6.2）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { listOf, moreCount, openCount, openSeries, sparkPoints, toggled } from '../../src/lib/mobileHome.ts'

describe('openSeries', () => {
  it('未完了は未着手＋着手中（完了は数えない）', () => {
    const d = (todo: number, in_progress: number, done: number) => ({ date: '2026-11-01', todo, in_progress, done })
    assert.deepEqual(openSeries([d(3, 2, 9), d(1, 1, 12)]), [5, 2])
  })
})

describe('sparkPoints', () => {
  it('左端から右端へ並べ、最大でも上に張り付かない', () => {
    const pts = sparkPoints([0, 10], 100, 50).split(' ').map((p) => p.split(',').map(Number))
    assert.deepEqual(pts[0], [0, 50])
    assert.equal(pts[1]![0], 100)
    assert.ok(pts[1]![1]! > 0, '最大値の点に余白がある')
  })

  it('1日だけでも描ける。0日なら空', () => {
    assert.equal(sparkPoints([4], 100, 50).split(' ').length, 1)
    assert.equal(sparkPoints([], 100, 50), '')
  })

  it('全部 0 でも 0 で割らない', () => {
    assert.equal(sparkPoints([0, 0], 100, 50), '0,50 100,50')
  })
})

describe('openCount', () => {
  it('全体から完了を引く。負にしない', () => {
    assert.equal(openCount({ ticket_count: 12, closed_count: 5 }), 7)
    assert.equal(openCount({ ticket_count: 0, closed_count: 1 }), 0)
  })
})

describe('listOf / toggled', () => {
  it('カンマ区切りを一覧にし、空を落とす', () => {
    assert.deepEqual(listOf('todo, review,,'), ['todo', 'review'])
    assert.deepEqual(listOf(undefined), [])
    assert.deepEqual(listOf(['a']), [])
  })

  it('足す・外す', () => {
    assert.deepEqual(toggled(['a'], 'b'), ['a', 'b'])
    assert.deepEqual(toggled(['a', 'b'], 'a'), ['b'])
  })
})

describe('moreCount', () => {
  it('番号の範囲と期間のうち、値のあるものを数える', () => {
    assert.equal(moreCount({ seq_from: '10', closed_since: '2026-11-01T00:00:00Z', q: 'x', status: 'todo' }), 2)
    assert.equal(moreCount({ seq_to: '' }), 0)
  })
})
