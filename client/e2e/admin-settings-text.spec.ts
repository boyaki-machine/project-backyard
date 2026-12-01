import { expect, test, type Page } from '@playwright/test'

/**
 * アプリケーション設定の文字列の値（`/admin/settings`、`GuiDesign.md` 5.12、`ApiDesign.md` 11.1〜11.2。モック）。
 *
 * **モックにしたのは、画面から自由な文字列を入れられる設定が待受アドレス（`bind`）だけだからである。**
 * 実サーバで変えると試験中のサーバ自身の待受が張り替わり、確認しないと期限で戻る（`Design.md` 10.3）。
 * `Testing.md` 6.3 の「表示の崩れと無害化はモックでよい」に当たる部分だけを見る：
 *
 * - サーバの値（特殊文字・絵文字・全角空白・長い1語）が入力欄に文字のまま入り、打ち替えた値が加工されずに送られる
 * - 拒否の理由に値が入っていても、文字のまま出る
 * - 固定された文字列の値と、変更した人の表示名が文字のまま出て、頁が横に溢れない
 */

const tricky = `<b>太字</b>&"' 👨‍👩‍👧‍👦　${'x'.repeat(120)}`
const reason = `${tricky} は host:port の形で指定してください`

const session = {
  actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '設定担当', email: 'settings@example.com', system_role: 'pb_administrator', locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
  permissions: ['system.settings'], projects: [], features: { delegation: false }, expires_at: 4070908800000,
}

function setting(over: Record<string, unknown>) {
  return {
    key: 'bind', value: '127.0.0.1:8080', default_value: '127.0.0.1:8080', source: 'database', layer: 2, value_type: 'string', allowed: null,
    editable: true, restart_required: false, secret: false, env_key: 'PB_BIND', config_file_key: 'bind',
    display_name: '待受アドレス', description: 'HTTP を待ち受けるアドレスとポート',
    updated_at: Date.UTC(2026, 10, 1), updated_by: { id: '01K00000000000000000000001', kind: 'user', display_name: `<b>太字</b>&"' 👨‍👩‍👧‍👦` },
    ...over,
  }
}

/** PUT の応答を差し替えられるモック。送られた本文を返す */
async function mockSettings(page: Page, items: unknown[], put: { status: number; body?: unknown } = { status: 200 }): Promise<{ sent: unknown[] }> {
  const log = { sent: [] as unknown[] }
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    let code = 200
    let body: unknown = { items: [] }
    if (path === '/api/v1/me') body = session
    else if (path === '/api/v1/me/notifications/unread-count') body = { count: 0 }
    else if (path === '/api/v1/admin/settings/pending') body = { pending_confirmation: null }
    else if (path === '/api/v1/admin/settings' && req.method() === 'PUT') {
      const sent = req.postDataJSON() as { items: { key: string; value: string | null }[] } | { key: string; value: string | null }[]
      log.sent.push(sent)
      code = put.status
      if (put.body) body = put.body
      else {
        const list = Array.isArray(sent) ? sent : sent.items
        body = { items: items.map((s) => { const hit = list.find((x) => x.key === (s as { key: string }).key); return hit ? { ...(s as object), value: hit.value } : s }), config_file_path: null, pending_confirmation: null }
      }
    } else if (path === '/api/v1/admin/settings') body = { items, config_file_path: null, pending_confirmation: null }
    await route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(body) })
  })
  return log
}

async function noBold(page: Page): Promise<void> {
  expect(await page.evaluate(() => [...document.querySelectorAll('b')].filter((b) => b.textContent === '太字').length)).toBe(0)
}

async function noOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
}

const row = (page: Page) => page.locator('.row').filter({ hasText: '待受アドレス' })

for (const width of [1440, 390]) {
  test(`サーバの値が入力欄に文字のまま入り、打ち替えた値は加工されずに送られる ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const log = await mockSettings(page, [setting({ value: tricky })])
    await page.goto('/admin/settings')
    const input = row(page).locator('input[type="text"]')
    await expect(input).toHaveValue(tricky)
    // 変更した人の表示名も文字のまま
    await expect(row(page).locator('.foot')).toContainText(`<b>太字</b>&"' 👨‍👩‍👧‍👦 が変更`)
    await noBold(page)
    await noOverflow(page)
    await page.screenshot({ path: info.outputPath(`settings-text-${width}.png`), fullPage: true })

    const next = `  ${tricky}\t改 `
    await input.fill(next)
    await expect(row(page).getByText('変更あり')).toBeVisible()
    await page.getByRole('button', { name: '変更を保存' }).click()
    await expect(page.getByRole('status')).toHaveText('1件の設定を保存しました。')
    expect(JSON.stringify(log.sent[0])).toContain(JSON.stringify(next).slice(1, -1))
    await expect(input).toHaveValue(next)
    await noBold(page)
  })
}

test('拒否の理由に値が入っていても、文字のまま出て、入力した値は残る', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockSettings(page, [setting({})], { status: 422, body: { error: { code: 'validation_failed', message: reason, request_id: '01M00000000000000000000000' } } })
  await page.goto('/admin/settings')
  const input = row(page).locator('input[type="text"]')
  await input.fill(tricky)
  await page.getByRole('button', { name: '変更を保存' }).click()
  await expect(page.getByRole('alert')).toHaveText(reason)
  await expect(input).toHaveValue(tricky)
  await noBold(page)
  await noOverflow(page)
})

test('固定された文字列の値は、編集欄でなく文字のまま出て、変える場所を添える', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await mockSettings(page, [setting({ value: tricky, source: 'env', editable: false })])
  await page.goto('/admin/settings')
  await expect(row(page).locator('input[type="text"]')).toHaveCount(0)
  await expect(row(page).locator('p.value')).toHaveText(tricky)
  await expect(row(page).locator('.reason')).toHaveText('PB_BIND で固定されています')
  await noBold(page)
  await noOverflow(page)
})
