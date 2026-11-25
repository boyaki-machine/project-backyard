import { expect, test, type Page } from '@playwright/test'

import { mockSession } from './mobile/fixtures'

/**
 * 表示モード（GuiDesign.md 2.7.1。pb-394）の PC 側。**タッチでない端末**（`desktop` のプロジェクト）で走らせる。
 *
 * タッチの端末でのシェルの構成・戻る・「その他」は `e2e/mobile/shell.spec.ts`（6つの端末で走らせる）。
 * API はすべてモックする。
 */

const shell = (page: Page) => page.getByTestId('mobile-shell')

test.describe('PC（タッチでない）', () => {
  test('既定は PC のシェル。表示モードで「モバイル」を選ぶと切り替わり、再読み込みしても残る', async ({ page }) => {
    await mockSession(page)
    await page.goto('/me')
    await expect(page.locator('nav.menu')).toBeVisible()
    await expect(shell(page)).toHaveCount(0)

    const mode = page.getByTestId('view-mode')
    await expect(mode.getByLabel('自動')).toBeChecked()
    await mode.getByLabel('モバイル').check()
    await expect(shell(page)).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('pb.view_mode'))).toBe('mobile')

    await page.reload()
    await expect(shell(page)).toBeVisible()
    // 戻す：自分の設定の表示モード
    await page.getByTestId('view-mode').getByLabel('自動').check()
    await expect(page.locator('nav.menu')).toBeVisible()
    await expect(shell(page)).toHaveCount(0)
  })

  test('開いた後でタッチになっても、シェルを差し替えない（開いている画面を作り直さない）', async ({ page }) => {
    await mockSession(page)
    await page.goto('/me')
    await expect(page.locator('nav.menu')).toBeVisible()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    await page.waitForTimeout(300)
    await expect(page.locator('nav.menu')).toBeVisible()
    await expect(shell(page)).toHaveCount(0)
  })

  test('PC 表示で /more を開いたらプロジェクト一覧へ送る', async ({ page }) => {
    await mockSession(page)
    await page.goto('/more')
    await expect(page).toHaveURL(/\/projects$/)
  })
})
