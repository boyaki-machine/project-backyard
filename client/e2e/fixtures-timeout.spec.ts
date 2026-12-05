import { expect, test } from '@playwright/test'
import { extendTimeout } from './fixtures/api'

/**
 * 持ち時間を延ばす口（`fixtures/api.ts` の `extendTimeout`）。サーバに繋がない。
 *
 * hook の中では `test.info().timeout` が hook の持ち時間を返さない（`test.setTimeout` の後も既定の値）。
 * 「`timeout`＋待ち」で上書きすると、spec が hook に入れた持ち時間が**縮む**。429 を待った beforeAll が
 * それで時間切れになっていた。ここでは既定を短くして、縮めば落ちる形で確かめる。
 */

test.describe.configure({ timeout: 1_000 })

test.beforeAll(async () => {
  test.setTimeout(5_000)
  // 縮めば 1_000＋500 で切れ、下の待ちより短い
  extendTimeout(500)
  await new Promise((done) => setTimeout(done, 2_000))
})

test('hook で延ばしても、spec が hook に入れた持ち時間より縮まない', () => {
  expect(test.info().timeout).toBe(1_000)
})

test('同じ試験の中で延ばした分は積む', () => {
  extendTimeout(100)
  const first = test.info().timeout
  extendTimeout(100)
  expect(test.info().timeout).toBe(first + 100)
  expect(first).toBeGreaterThan(1_000)
})
