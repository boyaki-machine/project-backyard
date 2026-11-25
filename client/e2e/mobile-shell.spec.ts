import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * モバイル表示の土台（GuiDesign.md 2.7.1・2.7.3。pb-394）。
 *
 * 端末の判定（`pointer: coarse` と短辺）・表示モードの保存・シェルの構成（下部タブ／レール）・
 * 戻る操作を確かめる。**画面の中身は見ない**（各画面のモバイル表示は別の spec）。
 *
 * **API はすべてモックする。** 走らせ方：`make dev-client`（:5173）に `PB_E2E_BASE_URL` を向ける。
 * タッチの端末は `hasTouch` / `isMobile` で作る（Chromium は `pointer: coarse` を返す）。
 */

const IPHONE = { width: 393, height: 852 }
const PIXEL = { width: 412, height: 915 }
const IPAD_PORTRAIT = { width: 820, height: 1180 }
const IPAD_LANDSCAPE = { width: 1180, height: 820 }

const PROJECT_PERMS = ['project.view', 'ticket.view', 'plan.view', 'doc.view', 'analytics.view']

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

/** 管理者でない利用者（管理の項目は出ない）か、管理者か */
async function mockApi(page: Page, opts: { admin?: boolean } = {}) {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: {
          id: '01K00000000000000000000000', kind: 'user', display_name: '検証 花子', email: 'e2e@example.com',
          system_role: opts.admin ? 'pb_administrator' : 'operator', locale: 'ja', timezone: 'Asia/Tokyo',
          theme: 'light', hue: 'blue', must_change_password: false,
        },
        permissions: opts.admin ? ['user.manage', 'auditlog.view', 'system.settings'] : [],
        projects: [
          { key: 'demo', name: 'デモの計画', roles: ['project_member'], permissions: PROJECT_PERMS },
          { key: 'beta', name: '別の計画', roles: ['project_member'], permissions: PROJECT_PERMS },
        ],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: 120 })
    const project = /^\/api\/v1\/projects\/([^/]+)$/.exec(path)
    if (project) {
      return reply(route, { key: project[1], name: project[1], timezone: 'Asia/Tokyo', members: [], workflow: { statuses: [] }, settings: {}, version: 1 })
    }
    // シェルを確かめる spec なので、画面の中身の取得は空で返す
    return reply(route, { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 })
  })
}

const shell = (page: Page) => page.getByTestId('mobile-shell')
const tabbar = (page: Page) => page.getByTestId('mobile-tabbar')
const rail = (page: Page) => page.getByTestId('mobile-rail')

test.describe('スマホ（iPhone）', () => {
  test.use({ viewport: IPHONE, hasTouch: true, isMobile: true })

  test('タッチの端末ではモバイルのシェルと下部タブ5つが出る', async ({ page }) => {
    await mockApi(page)
    await page.goto('/notifications')
    await expect(shell(page)).toBeVisible()
    await expect(shell(page)).toHaveAttribute('data-layout', 'phone')
    await expect(rail(page)).toHaveCount(0)
    await expect(tabbar(page).locator('.tab')).toHaveText(['ホーム', 'バックログ', '検索', '99+通知', 'その他'])
    await expect(tabbar(page).locator('[data-tab="notifications"]')).toHaveAttribute('aria-current', 'page')
    // PC のメインメニューは出ない
    await expect(page.locator('nav.menu')).toHaveCount(0)
    // タブの先頭の画面：大見出しを出し、上部バーの左はプロジェクトの切替
    await expect(page.getByTestId('mobile-large-title')).toHaveText('通知')
    await expect(page.getByTestId('mobile-back')).toHaveCount(0)
    await expect(page.getByTestId('mobile-topbar').getByTestId('mobile-project-chip')).toBeVisible()
    // 下部タブは画面の下端に付く
    const box = await tabbar(page).boundingBox()
    expect(Math.round(box!.y + box!.height)).toBe(IPHONE.height)
  })

  test('タブの先はいま開いているプロジェクトになる', async ({ page }) => {
    await mockApi(page)
    await page.goto('/p/beta')
    await expect(tabbar(page).locator('[data-tab="home"]')).toHaveAttribute('aria-current', 'page')
    await tabbar(page).locator('[data-tab="notifications"]').click()
    await expect(page).toHaveURL(/\/notifications$/)
    // プロジェクトの外へ出ても、最後に開いたプロジェクトを覚えている
    await expect(tabbar(page).locator('[data-tab="backlog"]')).toHaveAttribute('href', '/p/beta/backlog')
  })

  test('その他から進んだ画面には前の画面の名前つきの戻るが出る', async ({ page }) => {
    await mockApi(page)
    await page.goto('/notifications')
    await tabbar(page).locator('[data-tab="more"]').click()
    await expect(page).toHaveURL(/\/more$/)
    await expect(page.getByTestId('mobile-large-title')).toHaveText('その他')
    await page.getByTestId('mobile-more').locator('[data-item="me"]').click()
    await expect(page).toHaveURL(/\/me$/)
    // タブの先頭でない画面には大見出しを出さず、画面名は上部バーの中央に出す
    await expect(page.getByTestId('mobile-large-title')).toHaveCount(0)
    await expect(page.getByTestId('mobile-topbar').locator('.title')).toHaveText('自分の設定')
    await expect(page.getByTestId('mobile-back')).toHaveText('その他')
    await page.getByTestId('mobile-back').click()
    await expect(page).toHaveURL(/\/more$/)
  })

  test('履歴が無いときは、親の画面へ戻る（共有された URL を直接開いた）', async ({ page }) => {
    await mockApi(page)
    await page.goto('/p/demo/tickets/12')
    // チケット詳細では下部タブを隠す（コメント欄を下に固定するため）
    await expect(shell(page)).toBeVisible()
    await expect(tabbar(page)).toHaveCount(0)
    await expect(page.getByTestId('mobile-back')).toHaveText('バックログ')
    await page.getByTestId('mobile-back').click()
    await expect(page).toHaveURL(/\/p\/demo\/backlog$/)
    await expect(tabbar(page)).toBeVisible()
  })

  test('「その他」は権限の無い項目を出さない', async ({ page }) => {
    await mockApi(page)
    await page.goto('/p/demo')
    await page.goto('/more')
    const more = page.getByTestId('mobile-more')
    await expect(more.locator('[data-item="gantt"]')).toBeVisible()
    await expect(more.locator('[data-item="docs"]')).toBeVisible()
    // project.edit などを持たない・管理の権限を持たない
    await expect(more.locator('[data-item="settings"]')).toHaveCount(0)
    await expect(more.locator('[data-item="agents"]')).toHaveCount(0)
    await expect(more.getByRole('heading', { name: '管理' })).toHaveCount(0)
  })

  test('管理者には「その他」に管理の項目が出る', async ({ page }) => {
    await mockApi(page, { admin: true })
    await page.goto('/more')
    const more = page.getByTestId('mobile-more')
    await expect(more.getByRole('heading', { name: '管理' })).toBeVisible()
    await expect(more.locator('[data-item="accounts"]')).toBeVisible()
    await expect(more.locator('[data-item="audit"]')).toBeVisible()
    await expect(more.locator('[data-item="app-settings"]')).toBeVisible()
  })

  test('プロジェクトを切り替えると同じ画面のまま移る', async ({ page }) => {
    await mockApi(page)
    await page.goto('/p/demo')
    await page.getByTestId('mobile-topbar').getByLabel('プロジェクトを切り替える').selectOption('beta')
    await expect(page).toHaveURL(/\/p\/beta$/)
    await expect(page.getByTestId('mobile-project-chip')).toContainText('別の計画')
  })

  test('「PC版で表示」で PC のシェルに切り替わり、端末に保存される', async ({ page }) => {
    await mockApi(page)
    await page.goto('/more')
    await page.getByTestId('mobile-more').locator('[data-item="pc"]').click()
    // iPhone の幅は 768px 未満なので、PC のシェルはメニューを畳んだ形（☰ の浮遊ボタン）で出る（2.4）
    await expect(page.locator('.shell')).toBeVisible()
    await expect(shell(page)).toHaveCount(0)
    // その他は PC 表示に無い画面なので、プロジェクト一覧へ送る
    await expect(page).toHaveURL(/\/projects$/)
    expect(await page.evaluate(() => localStorage.getItem('pb.view_mode'))).toBe('pc')
    await page.reload()
    await expect(page.locator('.shell')).toBeVisible()
    await expect(shell(page)).toHaveCount(0)
  })

  test('横に倒したガントでは下部タブを隠す', async ({ page }) => {
    await mockApi(page)
    await page.goto('/p/demo/gantt')
    await expect(tabbar(page)).toBeVisible()
    await page.setViewportSize({ width: IPHONE.height, height: IPHONE.width })
    await expect(tabbar(page)).toHaveCount(0)
    // 向きを戻すと出る（向きの変化で判定し直す）
    await page.setViewportSize(IPHONE)
    await expect(tabbar(page)).toBeVisible()
  })
})

test.describe('スマホ（Pixel）', () => {
  test.use({ viewport: PIXEL, hasTouch: true, isMobile: true })

  test('端末の戻るはルーターの履歴を1つ戻す', async ({ page }) => {
    await mockApi(page)
    await page.goto('/notifications')
    await tabbar(page).locator('[data-tab="more"]').click()
    await expect(page).toHaveURL(/\/more$/)
    await page.goBack()
    await expect(page).toHaveURL(/\/notifications$/)
    await expect(shell(page)).toBeVisible()
  })
})

test.describe('iPad 縦', () => {
  test.use({ viewport: IPAD_PORTRAIT, hasTouch: true, isMobile: true })

  test('下部タブで出し、レールは出さない。横にするとレールに替わる', async ({ page }) => {
    await mockApi(page)
    await page.goto('/notifications')
    await expect(shell(page)).toHaveAttribute('data-layout', 'tablet-portrait')
    await expect(tabbar(page)).toBeVisible()
    await expect(rail(page)).toHaveCount(0)

    await page.setViewportSize({ width: IPAD_PORTRAIT.height, height: IPAD_PORTRAIT.width })
    await expect(shell(page)).toHaveAttribute('data-layout', 'tablet-landscape')
    await expect(rail(page)).toBeVisible()
    await expect(tabbar(page)).toHaveCount(0)
  })
})

test.describe('iPad 横', () => {
  test.use({ viewport: IPAD_LANDSCAPE, hasTouch: true, isMobile: true })

  test('左のレール（236px）で出し、下部タブは出さない', async ({ page }) => {
    await mockApi(page, { admin: true })
    await page.goto('/p/demo/backlog')
    await expect(shell(page)).toHaveAttribute('data-layout', 'tablet-landscape')
    await expect(tabbar(page)).toHaveCount(0)
    const box = await rail(page).boundingBox()
    expect(Math.round(box!.width)).toBe(236)
    await expect(rail(page).locator('[aria-current="page"]')).toHaveText('バックログ')
    // 4.1 と同じ並び。管理の見出しも出る
    await expect(rail(page).getByText('管理', { exact: true })).toBeVisible()
    // チケット詳細でも、開いた一覧の項目が選ばれたまま
    await page.goto('/p/demo/tickets/3')
    await expect(rail(page).locator('[aria-current="page"]')).toHaveText('バックログ')
  })
})

test.describe('PC（タッチでない）', () => {
  test('既定は PC のシェル。表示モードで「モバイル」を選ぶと切り替わり、再読み込みしても残る', async ({ page }) => {
    await mockApi(page)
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
    await mockApi(page)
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
    await mockApi(page)
    await page.goto('/more')
    await expect(page).toHaveURL(/\/projects$/)
  })
})
