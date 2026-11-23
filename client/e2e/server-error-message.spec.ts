import { expect, test, type Page } from '@playwright/test'

/**
 * サーバのエラー文面を、共通のエラー処理が決まり文句へ差し替えない（GuiDesign.md「表示言語」。pb-356）。
 *
 * - 日本語表示：サーバの文面をそのまま出す
 * - 英語表示：既定文言と一致したときだけ訳し、具体的な理由（環境変数名など）は原文のまま出す
 *
 * API はすべてモックする。設定画面の保存が 409 を返す場面で確かめる。
 */

const pinned = 'ログレベルは環境変数 PB_LOG_LEVEL で固定されているため、画面からは変更できません'
const defaultConflict = '他の変更と競合しました。最新の状態を読み込んでからやり直してください'

function me(locale: 'ja' | 'en') {
  return {
    actor: { id: 'user', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: 'pb_administrator', locale, timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
    permissions: ['system.settings'],
    projects: [],
    features: { delegation: false }, expires_at: 4070908800000,
  }
}

const setting = {
  key: 'delegation_enabled', value: 'false', default_value: 'false', source: 'default', layer: 2, value_type: 'bool', allowed: null,
  editable: true, restart_required: false, secret: false, env_key: 'PB_DELEGATION_ENABLED',
  config_file_key: 'delegation_enabled', display_name: '自律実行',
  description: 'エージェントに計画から完成までを任せる機能',
  updated_at: null, updated_by: null,
}

async function mockApi(page: Page, locale: 'ja' | 'en', message: string) {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    let body: unknown = { items: [] }
    let code = 200
    if (path === '/api/v1/me') body = me(locale)
    if (path === '/api/v1/admin/settings/pending') body = { pending_confirmation: null }
    if (path === '/api/v1/me/notifications/unread-count') body = { count: 0 }
    if (path === '/api/v1/admin/settings') {
      if (req.method() === 'PUT') {
        code = 409
        body = { error: { code: 'conflict', message, request_id: '01M00000000000000000000000' } }
      } else {
        body = { items: [setting], config_file_path: null, pending_confirmation: null }
      }
    }
    await route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(body) })
  })
}

async function saveAndReadAlert(page: Page, saveLabel: string) {
  await page.goto('/admin/settings')
  // 設定は1件だけ。英語表示では表示名が訳されるので、名前で当てない
  await page.getByRole('switch').click()
  await page.getByRole('button', { name: saveLabel }).click()
  return page.getByRole('alert')
}

for (const width of [1366, 390]) {
  test(`日本語表示では、環境変数名の入った 409 をそのまま出す ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await mockApi(page, 'ja', pinned)
    const alert = await saveAndReadAlert(page, '変更を保存')
    await expect(alert).toHaveText(pinned)
    await page.screenshot({ path: info.outputPath(`ja-pinned-${width}.png`), fullPage: true })
  })

  test(`英語表示では、具体的な理由は原文のまま出す ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await mockApi(page, 'en', pinned)
    const alert = await saveAndReadAlert(page, 'Save changes')
    await expect(alert).toHaveText(pinned)
    await page.screenshot({ path: info.outputPath(`en-pinned-${width}.png`), fullPage: true })
  })
}

test('英語表示では、既定文言の 409 だけを英語へ訳す', async ({ page }) => {
  await mockApi(page, 'en', defaultConflict)
  const alert = await saveAndReadAlert(page, 'Save changes')
  await expect(alert).toHaveText('Conflicted with another change. Load the latest state and try again')
})

test('日本語表示では、既定文言の 409 もサーバの文面のまま出す', async ({ page }) => {
  await mockApi(page, 'ja', defaultConflict)
  const alert = await saveAndReadAlert(page, '変更を保存')
  await expect(alert).toHaveText(defaultConflict)
})
