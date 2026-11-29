import { expect, test, type Browser, type Page } from '@playwright/test'
import { hasPassword, login, type Account } from './fixtures/session'

// pb-386：プロジェクトロールの再編（Design.md 6.4.3、GuiDesign.md 5.9.2）。実サーバの demo に繋ぐ。
// manager（project_manager）・pm（project_owner）・viewer（project_viewer）を使う。

async function pageAs(browser: Browser, account: Account, width: number): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await page.setViewportSize({ width, height: 900 })
  await login(page, account)
  return page
}

for (const width of [1440, 820]) {
  test(`PM はプロジェクト設定に入れ、一般タブは読むだけ、メンバーは管理できる（${width}px）`, async ({ browser }, info) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const pm = await pageAs(browser, 'manager', width)
    await pm.goto('/p/demo/settings')
    await expect(pm).toHaveURL(/\/p\/demo\/settings$/)
    // 一般タブ：基本情報は変えられない（project.edit はオーナーだけ）
    await expect(pm.locator('input').first()).toBeDisabled()
    await pm.screenshot({ path: info.outputPath(`settings-general-pm-${width}.png`), fullPage: true })

    await pm.getByRole('tab', { name: 'メンバー', exact: true }).click()
    await expect(pm.getByRole('button', { name: '+ メンバーを追加', exact: true })).toBeVisible()
    // オーナーの行は外せない（付与の上限）
    await expect(pm.getByRole('button', { name: '開発PM をメンバーから削除', exact: true })).toBeDisabled()
    await pm.getByRole('button', { name: '開発メンバー のロールを変更', exact: true }).click()
    const dialog = pm.getByRole('dialog')
    await expect(dialog.getByRole('checkbox', { name: /^プロジェクトオーナー/ })).toBeDisabled()
    await expect(dialog.getByRole('checkbox', { name: /^評価者/ })).toBeDisabled()
    await expect(dialog.getByRole('checkbox', { name: /^メンバー/ })).toBeChecked()
    await pm.screenshot({ path: info.outputPath(`settings-members-pm-${width}.png`), fullPage: true })
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click()
  })

  test(`オーナーは評価者を付けられる（${width}px）`, async ({ browser }, info) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const owner = await pageAs(browser, 'pm', width)
    await owner.goto('/p/demo/settings')
    await owner.getByRole('tab', { name: 'メンバー', exact: true }).click()
    await owner.getByRole('button', { name: '開発メンバー のロールを変更', exact: true }).click()
    const dialog = owner.getByRole('dialog')
    await expect(dialog.getByRole('checkbox', { name: /^評価者/ })).toBeEnabled()
    await expect(dialog.getByRole('checkbox', { name: /^プロジェクトオーナー/ })).toBeEnabled()
    await owner.screenshot({ path: info.outputPath(`settings-members-owner-${width}.png`), fullPage: true })
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click()
  })

  test(`閲覧者にはプロジェクト設定が出ず、直接開くと 403（${width}px）`, async ({ browser }) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const viewer = await pageAs(browser, 'viewer', width)
    await viewer.goto('/p/demo')
    await expect(viewer.locator(`a[href="/p/demo/settings"]`)).toHaveCount(0)
    await viewer.goto('/p/demo/settings')
    await expect(viewer).toHaveURL(/\/403$/)
  })
}
