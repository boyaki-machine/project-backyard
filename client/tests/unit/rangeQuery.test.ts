/**
 * 検索の URL の範囲の値を、問い合わせに載せられる形へ倒す（`src/lib/rangeQuery.ts`）。
 * 走らせ方：`cd client && npm run test:unit`（`make test` も走らせる）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { instantParam, seqBoundParam } from '../../src/lib/rangeQuery.ts'

describe('seqBoundParam', () => {
  it('1以上の整数はそのまま', () => {
    assert.equal(seqBoundParam('1'), '1')
    assert.equal(seqBoundParam('472'), '472')
    assert.equal(seqBoundParam('2147483647'), '2147483647')
  })
  it('数でない・1未満・小数・32bit を超えるものは空', () => {
    for (const raw of ['', 'abc', '-', '-1', '0', '2.5', 'NaN', ' 3', '1e3', '2147483648']) {
      assert.equal(seqBoundParam(raw), '', raw)
    }
  })
})

describe('instantParam', () => {
  it('エポックミリ秒の整数はそのまま', () => {
    assert.equal(instantParam('1788188400000'), '1788188400000')
    assert.equal(instantParam('0'), '0')
  })
  it('数でない・小数・安全な整数を超えるものは空', () => {
    for (const raw of ['', 'yesterday', 'NaN', '2026-09-01', '1.5', '9007199254740993']) {
      assert.equal(instantParam(raw), '', raw)
    }
  })
})
