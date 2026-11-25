import { expect, test, type CDPSession, type Page } from '@playwright/test'

import { isLandscape, layoutOf, shot } from './fixtures'

/**
 * モバイル表示の共通部品（GuiDesign.md 2.7.4。pb-396）。試験用の頁 `client/mobile-parts.html` で確かめる。
 *
 * **Vite の開発サーバ（:5173）でだけ走る**——試験用の頁は製品のビルドに入らない（Testing.md 6.2）。
 * :8080 に向けた全件の実行では、理由を出して飛ばす。
 *
 * **指の動き（スワイプ・縦のスクロール・掴みしろ）は Chromium（Pixel）でだけ確かめる。**
 * 本物のタッチを送れるのは CDP の `Input.dispatchTouchEvent` だけで、WebKit には無い。合成した
 * PointerEvent では、ブラウザが縦のスクロールを始めて `pointercancel` を送る経路を通らない（Testing.md 6）。
 */

const status = (page: Page) => page.locator('#status')

async function openHarness(page: Page) {
  const res = await page.request.get('/mobile-parts.html')
  const served = (await res.text()).includes('/harness/mobileParts.ts')
  test.skip(!served, '試験用の頁は Vite の開発サーバ（make dev-client の :5173）でだけ配る')
  await page.goto('/mobile-parts.html')
  await expect(page.getByTestId('list')).toBeVisible()
}

// ── 本物のタッチ（Chromium の CDP）────────────────────────────

async function touch(page: Page): Promise<CDPSession> {
  return page.context().newCDPSession(page)
}

/** 指を置いて、(dx, dy) へ steps 回に分けて動かし、離す */
async function drag(cdp: CDPSession, x: number, y: number, dx: number, dy: number, steps = 12) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + (dx * i) / steps, y: y + (dy * i) / steps }],
    })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** 慣性のスクロールが止まるまで待つ（2回続けて同じ位置） */
async function settled(page: Page, selector: string): Promise<number> {
  let prev = -1
  for (let i = 0; i < 40; i++) {
    const now = await page.locator(selector).evaluate((el) => el.scrollTop)
    if (now === prev) return now
    prev = now
    await page.waitForTimeout(100)
  }
  return prev
}

/** 一覧の中で、上下の端から 12px 内側を指で上へなぞる（画面の外に指を置かない） */
async function flickUpInList(page: Page, cdp: CDPSession, x: number) {
  const box = (await page.getByTestId('list').boundingBox())!
  const vpH = page.viewportSize()!.height
  const bottom = Math.min(box.y + box.height, vpH) - 12
  await drag(cdp, x, bottom, 0, -(bottom - box.y - 12))
}

async function centerOf(page: Page, selector: string) {
  const box = (await page.locator(selector).first().boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

const row = (page: Page, seq: number) => page.locator(`[data-testid="swipe-row"][data-seq="${seq}"]`)

// ── どの端末でも ─────────────────────────────────────────────

test('ボトムシート：スマホは下端から、タブレットは中央に出す。外側と Esc で閉じる', async ({ page }, testInfo) => {
  await openHarness(page)
  await page.getByTestId('open-sheet').click()
  const panel = page.getByRole('dialog', { name: '状態を変える' })
  await expect(panel).toBeVisible()
  await shot(page, testInfo, 'sheet')
  const vp = page.viewportSize()!
  // 出てくる動き（下からせり上がる 0.22秒）が止まってから測る
  await expect.poll(async () => { const b = (await panel.boundingBox())!; return Math.round(b.y + b.height) }).toBeLessThanOrEqual(vp.height)
  const box = (await panel.boundingBox())!
  if (layoutOf(page) === 'phone') {
    expect(Math.round(box.y + box.height)).toBe(vp.height)
    expect(Math.round(box.width)).toBe(vp.width)
  } else {
    // 中央のダイアログ（左右の余白がそろう）
    expect(Math.abs(box.x - (vp.width - box.x - box.width))).toBeLessThanOrEqual(1)
    expect(box.width).toBeLessThanOrEqual(480)
  }

  // 外側を押すと閉じる
  await page.mouse.click(vp.width / 2, 8)
  await expect(panel).toHaveCount(0)

  // Esc でも閉じる
  await page.getByTestId('open-sheet').click()
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  // 選ぶと結果を返して閉じる
  await page.getByTestId('open-sheet').click()
  await panel.locator('[data-opt="進行中"]').click()
  await expect(panel).toHaveCount(0)
  await expect(status(page)).toHaveAttribute('data-sheet-picked', '進行中')
})

test('チップの列は折り返さず横に送れ、押すと切り替わる。切替は1つだけ選ばれる', async ({ page }, testInfo) => {
  await openHarness(page)
  const chipRow = page.getByTestId('chip-row')
  const first = (await chipRow.locator('.chip').first().boundingBox())!
  const last = (await chipRow.locator('.chip').last().boundingBox())!
  expect(Math.round(last.y)).toBe(Math.round(first.y))
  // 縦持ちのスマホは幅が足りず、横に送る（横持ちとタブレットは収まる）
  if (layoutOf(page) === 'phone' && !isLandscape(page)) {
    expect(await chipRow.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  }
  await chipRow.locator('[data-chip="mine"]').click()
  await expect(chipRow.locator('[data-chip="mine"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(status(page)).toHaveAttribute('data-chips', 'mine')

  const seg = page.getByTestId('segmented')
  await seg.getByRole('radio', { name: 'バックログ' }).click()
  await expect(seg.getByRole('radio', { name: 'バックログ' })).toHaveAttribute('aria-checked', 'true')
  await expect(seg.getByRole('radio', { name: 'オンステージ' })).toHaveAttribute('aria-checked', 'false')
  await expect(status(page)).toHaveAttribute('data-stage', 'backlog')
  await shot(page, testInfo, 'chips')
})

test('押せる部品はどれも 44px 以上', async ({ page }) => {
  await openHarness(page)
  await page.getByTestId('edit-mode-button').click()
  const targets = [
    page.getByTestId('chip-row').locator('.chip'),
    page.getByTestId('segmented'),
    page.getByTestId('edit-mode-button'),
    page.getByTestId('drag-handle'),
  ]
  for (const t of targets) {
    const n = await t.count()
    expect(n).toBeGreaterThan(0)
    for (let i = 0; i < Math.min(n, 3); i++) {
      const b = (await t.nth(i).boundingBox())!
      expect(b.height).toBeGreaterThanOrEqual(44)
    }
  }
})

test('編集モード：押すと掴みしろを出して「完了」、もう一度押すと抜ける', async ({ page }, testInfo) => {
  await openHarness(page)
  const btn = page.getByTestId('edit-mode-button')
  await expect(btn).toHaveText('並べ替え')
  await expect(page.getByTestId('drag-handle')).toHaveCount(0)
  await btn.click()
  await expect(btn).toHaveText('完了')
  await expect(btn).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('drag-handle').first()).toBeVisible()
  await shot(page, testInfo, 'edit-mode')
  await btn.click()
  await expect(btn).toHaveText('並べ替え')
  await expect(page.getByTestId('drag-handle')).toHaveCount(0)
})

test('閉じた行を押すと、行の中身の操作になる', async ({ page }) => {
  await openHarness(page)
  await row(page, 2).locator('.row').tap()
  await expect(status(page)).toHaveAttribute('data-row-clicks', '1')
  await expect(row(page, 2)).toHaveAttribute('data-open', 'false')
})

// ── 指の動き（Chromium だけ）──────────────────────────────────

test.describe('指の動き', () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'WebKit には本物のタッチを送る口（CDP）が無い。実機の確認は Testing.md 6.1 の表')
  })

  test('左へスワイプすると操作が出て、操作を押すと結果を返して閉じる', async ({ page }, testInfo) => {
    await openHarness(page)
    const cdp = await touch(page)
    const c = await centerOf(page, '[data-testid="swipe-row"][data-seq="3"]')
    await drag(cdp, c.x + 60, c.y, -160, 0)
    await expect(row(page, 3)).toHaveAttribute('data-open', 'true')
    await expect(row(page, 3).getByTestId('act-status')).toBeInViewport()
    await shot(page, testInfo, 'swipe-open')
    // スワイプの後の click は行の中身へ渡さない
    await expect(status(page)).toHaveAttribute('data-row-clicks', '0')

    await row(page, 3).getByTestId('act-status').tap()
    await expect(status(page)).toHaveAttribute('data-last-action', 'status:3')
    await expect(row(page, 3)).toHaveAttribute('data-open', 'false')
  })

  test('開いた行を押すと閉じるだけで、行の中身の操作は起こさない', async ({ page }) => {
    await openHarness(page)
    const cdp = await touch(page)
    const c = await centerOf(page, '[data-testid="swipe-row"][data-seq="3"]')
    await drag(cdp, c.x + 60, c.y, -160, 0)
    await expect(row(page, 3)).toHaveAttribute('data-open', 'true')
    // 行は左へずれているので、画面に見えている左寄りを押す
    await page.touchscreen.tap(c.x - 100, c.y)
    await expect(row(page, 3)).toHaveAttribute('data-open', 'false')
    await expect(status(page)).toHaveAttribute('data-row-clicks', '0')
  })

  test('開く行は1つだけ。別の行を開くと前の行は閉じる', async ({ page }) => {
    await openHarness(page)
    const cdp = await touch(page)
    const a = await centerOf(page, '[data-testid="swipe-row"][data-seq="2"]')
    await drag(cdp, a.x + 60, a.y, -160, 0)
    await expect(row(page, 2)).toHaveAttribute('data-open', 'true')
    const b = await centerOf(page, '[data-testid="swipe-row"][data-seq="4"]')
    await drag(cdp, b.x + 60, b.y, -160, 0)
    await expect(row(page, 4)).toHaveAttribute('data-open', 'true')
    await expect(row(page, 2)).toHaveAttribute('data-open', 'false')
  })

  test('行の上で縦に動かすと一覧がスクロールし、行は開かない（取り合わない）', async ({ page }) => {
    await openHarness(page)
    const cdp = await touch(page)
    const list = page.getByTestId('list')
    const box = (await list.boundingBox())!
    const bottom = Math.min(box.y + box.height, page.viewportSize()!.height) - 12
    // 少し横にぶれながら上へ（迷ったら縦に譲る）
    await drag(cdp, box.x + box.width / 2, bottom, -25, -(bottom - box.y - 12), 15)
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(40)
    await expect(page.locator('[data-testid="swipe-row"][data-open="true"]')).toHaveCount(0)
    await expect(status(page)).toHaveAttribute('data-row-clicks', '0')
  })

  test('編集モードの外では行の上の縦の動きはスクロール。編集中は掴みしろが指を取りスクロールしない', async ({ page }) => {
    await openHarness(page)
    const cdp = await touch(page)
    const list = page.getByTestId('list')

    // 編集モードの外：掴みしろは無く、縦に動かすとスクロールする
    const listBox = (await list.boundingBox())!
    await flickUpInList(page, cdp, listBox.x + listBox.width / 2)
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(40)
    // 慣性が止まってから先頭へ戻す（戻した後も慣性で動くと、次の測りが狂う）
    await settled(page, '[data-testid="list"]')
    await list.evaluate((el) => { el.scrollTop = 0 })
    expect(await settled(page, '[data-testid="list"]')).toBe(0)

    // 編集中：掴みしろの上の縦の動きはスクロールに渡らず、掴みしろが受け取る
    await page.getByTestId('edit-mode-button').click()
    const h = await centerOf(page, '[data-testid="swipe-row"][data-seq="2"] [data-testid="drag-handle"]')
    await drag(cdp, h.x, h.y, 0, -Math.max(40, h.y - listBox.y - 4))
    await page.waitForTimeout(300)
    expect(await list.evaluate((el) => el.scrollTop)).toBe(0)
    expect(Number(await status(page).getAttribute('data-handle-moves'))).toBeGreaterThan(5)

    // 編集中でも、掴みしろの外はスクロールのまま
    await flickUpInList(page, cdp, h.x + 150)
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(40)
  })

  test('スマホではシートの掴みしろを下へ引くと閉じ、少しだけなら戻る', async ({ page }) => {
    await openHarness(page)
    test.skip(layoutOf(page) !== 'phone', 'タブレットは中央のダイアログで、引いて閉じない')
    const cdp = await touch(page)
    await page.getByTestId('open-sheet').click()
    const panel = page.getByRole('dialog', { name: '状態を変える' })
    await expect(panel).toBeVisible()
    // 出てくる動きが止まってから掴みしろの位置を測る（途中で測ると、止まった後は本文を押すことになる）
    const vpH = page.viewportSize()!.height
    await expect.poll(async () => { const b = (await panel.boundingBox())!; return Math.round(b.y + b.height) }).toBe(vpH)
    const g = await centerOf(page, '[data-testid="sheet-grab"]')
    // 少しだけ・ゆっくり引く：戻る
    await drag(cdp, g.x, g.y, 0, 30, 20)
    await page.waitForTimeout(300)
    await expect(panel).toBeVisible()
    // 大きく引く（画面の下端の手前まで）：閉じる
    await drag(cdp, g.x, g.y, 0, page.viewportSize()!.height - g.y - 4, 10)
    await expect(panel).toHaveCount(0)
  })
})
