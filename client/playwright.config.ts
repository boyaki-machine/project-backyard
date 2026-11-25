import { defineConfig, devices } from '@playwright/test'

/**
 * e2e の端末（Testing.md 6.1）。
 *
 * - `desktop`：PC の画面。`e2e/*.spec.ts`（`e2e/mobile/` を除く）
 * - 端末の6つ：モバイル表示（GuiDesign.md 2.7）。`e2e/mobile/*.spec.ts` だけを走らせる。
 *   iPhone・iPad は WebKit、Pixel は Chromium（手元の Chrome）。`isMobile`・`hasTouch` は端末の定義が有効にする
 *
 * **WebKit は Safari の実機ではない**——セーフエリア・ホーム画面から開いた全画面・入力欄の拡大などは
 * 実機で人が確かめる（Testing.md 6.1 の表）。
 */
const MOBILE_SPECS = /mobile\/.*\.spec\.ts$/

const chrome = { channel: 'chrome' } as const

export default defineConfig({
  testDir: './e2e',
  // 実サーバに繋ぐ spec はワーカーごとに別の admin を使う（e2e/fixtures/session.ts、
  // Development.md 8.8）。人数（E2E_ADMIN_COUNT）より増やすと、同じ admin を2ワーカーで分け合う
  workers: 4,
  outputDir: 'test-results',
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: process.env.PB_E2E_BASE_URL ?? 'http://127.0.0.1:8080',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: MOBILE_SPECS,
      use: { ...devices['Desktop Chrome'], ...chrome },
    },
    { name: 'iphone', testMatch: MOBILE_SPECS, use: { ...devices['iPhone 17'] } },
    { name: 'iphone-landscape', testMatch: MOBILE_SPECS, use: { ...devices['iPhone 17 landscape'] } },
    { name: 'pixel', testMatch: MOBILE_SPECS, use: { ...devices['Pixel 10'], ...chrome } },
    { name: 'pixel-landscape', testMatch: MOBILE_SPECS, use: { ...devices['Pixel 10 landscape'], ...chrome } },
    { name: 'ipad', testMatch: MOBILE_SPECS, use: { ...devices['iPad Pro 11'] } },
    { name: 'ipad-landscape', testMatch: MOBILE_SPECS, use: { ...devices['iPad Pro 11 landscape'] } },
  ],
})
