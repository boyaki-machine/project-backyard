/**
 * ホーム画面に追加する案内の、端末の見分け（src/lib/homeScreen.ts）の単体テスト。
 * 走らせ方：`cd client && npm run test:unit`（Node の `node --test`。依存を足さない。Testing.md 6.2）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { installPlatform } from '../../src/lib/homeScreen.ts'

// 各端末の Safari / Chrome が名乗る UA（版の数字は見分けに使わない）
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'
const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15'
const PIXEL = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

describe('installPlatform（追加の手順をどの端末の形で出すか）', () => {
  it('iPhone は iOS の手順', () => {
    assert.equal(installPlatform(IPHONE, 5), 'ios')
  })

  it('Mac を名乗る iPad は、タッチ点の数で iOS と見分ける', () => {
    assert.equal(installPlatform(IPAD_DESKTOP_UA, 5), 'ios')
  })

  it('タッチの無い Mac は iOS にしない', () => {
    assert.equal(installPlatform(IPAD_DESKTOP_UA, 0), 'other')
  })

  it('Pixel は Android の手順', () => {
    assert.equal(installPlatform(PIXEL, 5), 'android')
  })

  it('それ以外は端末を問わない手順', () => {
    assert.equal(installPlatform(WINDOWS, 0), 'other')
  })
})
