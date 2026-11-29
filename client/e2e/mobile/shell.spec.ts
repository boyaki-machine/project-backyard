import { expect, test, type Page } from '@playwright/test'

import { hasTabbar, isLandscape, layoutOf, mockSession, rotate, shot } from './fixtures'

/**
 * モバイル表示の土台（GuiDesign.md 2.7.1・2.7.3。pb-394）。
 *
 * 端末の判定・シェルの構成（下部タブ／レール）・戻る操作・「その他」・表示モードの切替を、
 * **6つの端末（playwright.config.ts の projects）で同じ spec のまま**確かめる。期待値は端末の
 * 大きさから求める（`layoutOf`）。**画面の中身は見ない**（各画面の spec が持つ）。
 *
 * API はすべてモックする。PC 側（タッチでない端末）の表示モードは `e2e/view-mode.spec.ts`。
 */

const shell = (page: Page) => page.getByTestId('mobile-shell')
const tabbar = (page: Page) => page.getByTestId('mobile-tabbar')
const rail = (page: Page) => page.getByTestId('mobile-rail')
const back = (page: Page) => page.getByTestId('mobile-back')

test('タッチの端末では、端末に合った構成でモバイルのシェルが出る', async ({ page }, testInfo) => {
  await mockSession(page, { unread: 120 })
  await page.goto('/notifications')
  await expect(shell(page)).toHaveAttribute('data-layout', layoutOf(page))
  // PC のメインメニューは出ない
  await expect(page.locator('nav.menu')).toHaveCount(0)

  if (hasTabbar(page)) {
    await expect(rail(page)).toHaveCount(0)
    await expect(tabbar(page).locator('.tab')).toHaveText(['ホーム', 'バックログ', '検索', '99+通知', 'その他'])
    await expect(tabbar(page).locator('[data-tab="notifications"]')).toHaveAttribute('aria-current', 'page')
    // 下部タブは画面の下端に付く
    const box = await tabbar(page).boundingBox()
    expect(Math.round(box!.y + box!.height)).toBe(page.viewportSize()!.height)
  } else {
    await expect(tabbar(page)).toHaveCount(0)
    const box = await rail(page).boundingBox()
    expect(Math.round(box!.width)).toBe(236)
    await expect(rail(page).locator('[aria-current="page"]')).toContainText('通知')
  }
  await shot(page, testInfo, 'notifications')
})

test('タブの先頭の画面には大見出しを出し、戻るは出さない', async ({ page }) => {
  await mockSession(page)
  await page.goto('/p/demo')
  await expect(back(page)).toHaveCount(0)
  // スマホの横持ちは高さが無いので大見出しを出さず、画面名を上部バーに出す
  if (layoutOf(page) === 'phone' && isLandscape(page)) {
    await expect(page.getByTestId('mobile-large-title')).toHaveCount(0)
    await expect(page.getByTestId('mobile-topbar').locator('.title')).toHaveText('ダッシュボード')
  } else {
    await expect(page.getByTestId('mobile-large-title')).toHaveText('ダッシュボード')
  }
  // プロジェクトの切替：iPad 横はレール、それ以外は上部バーの左
  const chipHost = hasTabbar(page) ? page.getByTestId('mobile-topbar') : rail(page)
  await expect(chipHost.getByTestId('mobile-project-chip')).toContainText('デモの計画')
})

test('進んだ画面には前の画面の名前つきの戻るが出て、押すと戻る', async ({ page }, testInfo) => {
  await mockSession(page)
  await page.goto('/more')
  await page.getByTestId('mobile-more').locator('[data-item="me"]').click()
  await expect(page).toHaveURL(/\/me$/)
  await expect(page.getByTestId('mobile-large-title')).toHaveCount(0)
  await expect(page.getByTestId('mobile-topbar').locator('.title')).toHaveText('自分の設定')
  await expect(back(page)).toHaveText('その他')
  await shot(page, testInfo, 'me')
  await back(page).click()
  await expect(page).toHaveURL(/\/more$/)
})

test('履歴が無いときは親の画面へ戻る。チケット詳細では下部タブを隠す', async ({ page }) => {
  await mockSession(page)
  await page.goto('/p/demo/tickets/12')
  await expect(shell(page)).toBeVisible()
  await expect(tabbar(page)).toHaveCount(0)
  await expect(back(page)).toHaveText('バックログ')
  await back(page).click()
  await expect(page).toHaveURL(/\/p\/demo\/backlog$/)
  if (hasTabbar(page)) await expect(tabbar(page)).toBeVisible()
  else await expect(rail(page).locator('[aria-current="page"]')).toHaveText('バックログ')
})

test('端末の戻る（ブラウザの履歴）はルーターの履歴を1つ戻す', async ({ page }) => {
  await mockSession(page)
  await page.goto('/notifications')
  // タブかレールの「自分」から「その他」へ進む
  if (hasTabbar(page)) await tabbar(page).locator('[data-tab="more"]').click()
  else await rail(page).locator('a[href="/more"]').click()
  await expect(page).toHaveURL(/\/more$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/notifications$/)
  await expect(shell(page)).toBeVisible()
})

test('タブの先は、いま開いているか最後に開いたプロジェクトになる（再読み込みしても残る）', async ({ page }) => {
  await mockSession(page)
  await page.goto('/p/beta')
  await page.goto('/notifications')
  const backlogLink = hasTabbar(page)
    ? tabbar(page).locator('[data-tab="backlog"]')
    : rail(page).getByRole('link', { name: 'バックログ' })
  await expect(backlogLink).toHaveAttribute('href', '/p/beta/backlog')
})

test('プロジェクトを切り替えると同じ画面のまま移る', async ({ page }) => {
  await mockSession(page)
  await page.goto('/p/demo')
  await page.getByLabel('プロジェクトを切り替える').first().selectOption('beta')
  await expect(page).toHaveURL(/\/p\/beta$/)
  await expect(page.getByTestId('mobile-project-chip').first()).toContainText('別の計画')
})

test('「その他」は権限の無い項目を出さない', async ({ page }, testInfo) => {
  await mockSession(page)
  await page.goto('/p/demo')
  await page.goto('/more')
  const more = page.getByTestId('mobile-more')
  await expect(more.locator('[data-item="gantt"]')).toBeVisible()
  await expect(more.locator('[data-item="docs"]')).toBeVisible()
  await expect(more.locator('[data-item="settings"]')).toHaveCount(0)
  // エージェント連携は「自分」のまとまりで自分のエージェントを開く（2.7.5）。権限を要らない。
  // リポジトリの初回接続（5.11。`agent.setup`）はモバイルのメニューから開かない
  await expect(more.locator('[data-item="agents"]')).toHaveAttribute('href', '/me/agents')
  await expect(more.locator('a[href$="/settings/agents"]')).toHaveCount(0)
  await expect(more.getByRole('heading', { name: '管理' })).toHaveCount(0)
  // 「その他」は画面の先頭に切替を持つので、上部バーには出さない
  await expect(page.getByTestId('mobile-topbar').getByTestId('mobile-project-chip')).toHaveCount(0)
  await shot(page, testInfo, 'more')
})

test('管理者には「その他」に管理の項目が出る', async ({ page }) => {
  await mockSession(page, { admin: true })
  await page.goto('/more')
  const more = page.getByTestId('mobile-more')
  await expect(more.getByRole('heading', { name: '管理' })).toBeVisible()
  await expect(more.locator('[data-item="accounts"]')).toBeVisible()
  await expect(more.locator('[data-item="audit"]')).toBeVisible()
  await expect(more.locator('[data-item="app-settings"]')).toBeVisible()
})

test('「PC版で表示」で PC のシェルに切り替わり、端末に保存される', async ({ page }) => {
  await mockSession(page)
  await page.goto('/more')
  await page.getByTestId('mobile-more').locator('[data-item="pc"]').click()
  // PC のシェル（768px 未満ではメニューを畳んだ形。GuiDesign.md 2.4）
  await expect(page.locator('.shell')).toBeVisible()
  await expect(shell(page)).toHaveCount(0)
  // 「その他」は PC 表示に無い画面なので、プロジェクト一覧へ送る
  await expect(page).toHaveURL(/\/projects$/)
  expect(await page.evaluate(() => localStorage.getItem('pb.view_mode'))).toBe('pc')
  await page.reload()
  await expect(page.locator('.shell')).toBeVisible()
  await expect(shell(page)).toHaveCount(0)
})

test('向きを変えると構成を判定し直す', async ({ page }, testInfo) => {
  await mockSession(page)
  await page.goto('/p/demo/gantt')
  await expect(shell(page)).toHaveAttribute('data-layout', layoutOf(page))
  await rotate(page)
  await expect(shell(page)).toHaveAttribute('data-layout', layoutOf(page))
  // スマホを横にしたガントでは下部タブを隠す（2.7.3）
  if (layoutOf(page) === 'phone' && isLandscape(page)) await expect(tabbar(page)).toHaveCount(0)
  else if (hasTabbar(page)) await expect(tabbar(page)).toBeVisible()
  else await expect(rail(page)).toBeVisible()
  await shot(page, testInfo, 'gantt-rotated')
})

test('iOS Safari の文字の自動拡大を止めている', async ({ page }) => {
  // 自動拡大は横に長い塊（折り返さない表など）の文字を勝手に大きくし、Docs の表で列ごとに
  // 文字の大きさがばらついた。WebKit のエミュレーションは拡大そのものを再現しないので、指定を見る
  await mockSession(page)
  await page.goto('/more')
  await expect(shell(page)).toBeVisible()
  const adjust = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement) as CSSStyleDeclaration & { webkitTextSizeAdjust?: string }
    return cs.webkitTextSizeAdjust || cs.getPropertyValue('text-size-adjust')
  })
  // Playwright の WebKit（デスクトップ版）はこの指定を持たず、空で返す。Chromium（Pixel）で見る
  test.skip(adjust === '', 'この WebKit は text-size-adjust を持たない（iOS の実機の WebKit だけが持つ）')
  expect(adjust).toBe('100%')
})
