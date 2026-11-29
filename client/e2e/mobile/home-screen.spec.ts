import { expect, test, type Page } from '@playwright/test'

import { mockSession, shot } from './fixtures'

/**
 * ホーム画面に追加して全画面で開く（GuiDesign.md 2.7.2）。
 *
 * **ホーム画面から開いた全画面は、Playwright では作れない。** 全画面かどうかの判定（`display-mode: standalone`
 * と iOS の `navigator.standalone`）を起動前に差し替えて、案内が出ないことだけを確かめる。
 * 実際に追加して全画面で開けるか・iOS でもう一度ログインが要るかは、実機で人が確かめる（Testing.md 6.1）。
 */

const hint = (page: Page) => page.getByTestId('install-hint')

/** iOS の Safari がホーム画面から開いたときに立てる `navigator.standalone` */
async function asIosStandalone(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true })
  })
}

/** Android の Chrome がホーム画面から開いたときに一致する `display-mode: standalone` */
async function asDisplayModeStandalone(page: Page) {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window)
    window.matchMedia = (query: string) => {
      const mql = original(query)
      if (!query.includes('display-mode: standalone')) return mql
      // matches は prototype の getter で上書きできないので、同じ形の素のオブジェクトを返す
      return {
        matches: true,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList
    }
  })
}

test('宣言ファイルとアイコンが配られ、全画面で開く指定になっている', async ({ page, request }) => {
  const res = await request.get('/manifest.webmanifest')
  expect(res.status()).toBe(200)
  const manifest = await res.json()
  expect(manifest.display).toBe('standalone')
  expect(manifest.start_url).toBe('/')
  const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes)
  expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']))
  for (const icon of manifest.icons as { src: string }[]) {
    const r = await request.get(icon.src)
    expect(r.status(), icon.src).toBe(200)
    expect(r.headers()['content-type']).toContain('image/png')
  }

  // 画面からも参照している（宣言・iOS のアイコン・全画面の指定）
  await mockSession(page)
  await page.goto('/more')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  const touchIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
  expect((await request.get(touchIcon!)).status()).toBe(200)
})

test('ブラウザで開くと「その他」の先頭に追加の案内が出て、iOS だけ再ログインの注意を添える', async ({ page }, testInfo) => {
  await mockSession(page)
  await page.goto('/more')
  const more = page.getByTestId('mobile-more')
  await expect(hint(page)).toBeVisible()
  // 先頭（プロジェクトの切替より前）
  await expect(more.locator(':scope > *').first()).toHaveAttribute('data-testid', 'install-hint')
  // 操作の場所（共有ボタン・⋮）は書かない。ブラウザと版で変わる（iOS 26 の Safari は共有を「…」へ移した）
  await expect(page.getByTestId('install-hint-body')).toContainText('メニューまたは共有メニューから「ホーム画面に追加」')
  await expect(hint(page)).not.toContainText('□↑')
  await expect(hint(page)).not.toContainText('⋮')
  // iPhone・iPad（WebKit）は iOS。iOS は全画面と Safari でログインの状態が別なので、再ログインの注意を添える
  const ios = !testInfo.project.name.startsWith('pixel')
  await expect(hint(page)).toHaveAttribute('data-platform', ios ? 'ios' : 'android')
  await expect(page.getByTestId('install-hint-ios-note')).toHaveCount(ios ? 1 : 0)
  await shot(page, testInfo, 'install-hint')
})

test('閉じると、再読み込みしても出ない', async ({ page }) => {
  await mockSession(page)
  await page.goto('/more')
  await page.getByTestId('install-hint-close').click()
  await expect(hint(page)).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('mobile-more')).toBeVisible()
  await expect(hint(page)).toHaveCount(0)
})

test('閉じるボタンは押せる大きさ（44px）がある', async ({ page }) => {
  await mockSession(page)
  await page.goto('/more')
  const box = (await page.getByTestId('install-hint-close').boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
})

test('iOS のホーム画面から開いた全画面では出さない', async ({ page }) => {
  await asIosStandalone(page)
  await mockSession(page)
  await page.goto('/more')
  await expect(page.getByTestId('mobile-more')).toBeVisible()
  await expect(hint(page)).toHaveCount(0)
})

test('display-mode が standalone のときは出さない', async ({ page }) => {
  await asDisplayModeStandalone(page)
  await mockSession(page)
  await page.goto('/more')
  await expect(page.getByTestId('mobile-more')).toBeVisible()
  await expect(hint(page)).toHaveCount(0)
})

test('全画面でも、履歴の無い画面から左上の戻るで親の画面へ移れる', async ({ page }) => {
  await asIosStandalone(page)
  await mockSession(page)
  // ホーム画面から開くと履歴が無い。自分の設定を直接開いた状態から戻る
  await page.goto('/me')
  const back = page.getByTestId('mobile-back')
  await expect(back).toBeVisible()
  await back.click()
  await expect(page).toHaveURL(/\/more$/)
})

for (const theme of ['light', 'dark'] as const) {
  test(`theme-color は画面の背景（${theme}）にそろい、1本にまとまる`, async ({ page }) => {
    await mockSession(page, { theme })
    await page.goto('/more')
    await expect(page.getByTestId('mobile-more')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const metas = page.locator('meta[name="theme-color"]')
    await expect(metas).toHaveCount(1)
    await expect(metas).not.toHaveAttribute('media', /.*/)
    const bg = await page.evaluate(() => {
      const c = document.createElement('canvas').getContext('2d')!
      c.fillStyle = getComputedStyle(document.body).backgroundColor
      c.fillRect(0, 0, 1, 1)
      const [r, g, b] = c.getImageData(0, 0, 1, 1).data
      return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
    })
    await expect(metas).toHaveAttribute('content', bg)
  })
}
