import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  // 実サーバに繋ぐ spec はワーカーごとに別の admin を使う（e2e/fixtures/session.ts、
  // Development.md 8.8）。人数（E2E_ADMIN_COUNT）より増やすと、同じ admin を2ワーカーで分け合う
  workers: 4,
  outputDir: 'test-results',
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: process.env.PB_E2E_BASE_URL ?? 'http://127.0.0.1:8080',
    ...devices['Desktop Chrome'],
    channel: 'chrome',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
