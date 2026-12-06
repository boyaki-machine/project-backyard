import { expect, test } from '@playwright/test'
import {
  apiError, bar, EDIT_PERMS, fs, messageOf, MIN, mockTimelineWorld, openTimeline, T, tk, VIEW_PERMS,
} from './fixtures/timeline-world'

// タイムラインの見出しのメニュー（GuiDesign.md 5.15「ヘッダとメニュー」）・多段の遷移・取得の失敗（pb-428）。
// 分割（pb-431）で見出しのメニューを部品へ切り出す前に固定する。

const VIEW_ALL = `?zoom=hour&at=${T(9, 30)}`
const items = () => [tk(411, 301, 'ダンス部', T(10, 50), T(11, 30)), tk(412, 301, '演劇部', T(11, 30), T(12, 20)), tk(421, 302, 'クイズ大会', T(12, 30), T(13))]

async function openMenu(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'タイムラインのメニュー' }).click()
  return page.getByRole('menuitem')
}

test.describe('多段の遷移', () => {
  test('タイムライン → 詳細 → 関連チケット → 戻る：表示の条件を持ち回り、見ていた位置を保つ', async ({ page }, info) => {
    await mockTimelineWorld(page, { items: items(), links: [fs(411, 412)] })
    await page.setViewportSize({ width: 1600, height: 800 })
    await page.goto('/projects')
    await page.goto(`/p/fes/timeline${VIEW_ALL}`)
    await expect(bar(page, 411)).toBeInViewport()
    const x0 = (await bar(page, 421).boundingBox())!.x

    // 1. バーを押すと詳細。URL は表示の条件と from=timeline を持つ（置き換え）
    const b = (await bar(page, 411).boundingBox())!
    await page.mouse.click(b.x + b.width / 2 + 0.3, b.y + 10.4)
    await expect(page).toHaveURL(new RegExp(`/p/fes/tickets/411\\?zoom=hour&at=${T(9, 30)}&from=timeline$`))
    await expect(page.locator('.tl-detail')).toContainText('ダンス部')

    // 2. 詳細の関連チケットから相手へ（積む）
    await page.locator('.tl-detail a', { hasText: '演劇部' }).first().click()
    await expect(page).toHaveURL(new RegExp(`/p/fes/tickets/412\\?zoom=hour&at=${T(9, 30)}&from=timeline$`))
    await expect(page.locator('.tl-detail')).toContainText('演劇部')
    await page.screenshot({ path: info.outputPath('detail-related.png') })

    // 3. 戻る：元の詳細。タイムラインは描き直さず、見ていた位置のまま
    await page.goBack()
    await expect(page).toHaveURL(/\/p\/fes\/tickets\/411\?/)
    await expect(page.locator('.tl-detail')).toContainText('ダンス部')
    expect(Math.abs((await bar(page, 421).boundingBox())!.x - x0)).toBeLessThan(2)

    // 4. 閉じる：表示の条件を保ってタイムラインへ（from は落とす）
    await page.locator('.tl-detail').getByRole('button', { name: /閉じる|✕/ }).first().click()
    await expect(page).toHaveURL(new RegExp(`/p/fes/timeline\\?zoom=hour&at=${T(9, 30)}$`))
    await expect(page.locator('.tl-detail')).toHaveCount(0)

    // 5. もう1回戻ると、タイムラインの前の画面へ（詳細を開くのは置き換えなので、履歴を積まない）
    await page.goBack()
    await expect(page).toHaveURL(/\/projects$/)
  })

  test('詳細の URL を直打ちしても、タイムラインの上に詳細を開く。無いチケットは見つからないと出す', async ({ page }) => {
    await mockTimelineWorld(page, { items: items() })
    await page.setViewportSize({ width: 1600, height: 800 })
    await page.goto(`/p/fes/tickets/412${VIEW_ALL}&from=timeline`)
    await expect(page.locator('.tl-detail')).toContainText('演劇部')
    await expect(bar(page, 421)).toBeVisible()
    await page.goto(`/p/fes/tickets/999${VIEW_ALL}&from=timeline`)
    await expect(page.locator('.tl-detail')).toContainText(/見つかりません/)
    await expect(bar(page, 421)).toBeVisible()
  })
})

test.describe('取得の失敗', () => {
  for (const [label, res] of [
    ['500', apiError(500, 'internal_error', 'サーバでエラーが発生しました')],
    ['403', apiError(403, 'forbidden', 'この操作を行う権限がありません')],
    ['通信断', 'abort'],
  ] as const) {
    test(`初めの取得の ${label}：理由と［再試行］を出し、再試行で描く`, async ({ page }, info) => {
      const w = await mockTimelineWorld(page, { items: items() })
      w.failNext('GET', /view=timeline/, res)
      await page.setViewportSize({ width: 1600, height: 800 })
      await page.goto('/p/fes/timeline')
      await expect(page.getByText('チケットを取得できませんでした')).toBeVisible()
      if (res !== 'abort') await expect(page.getByText(messageOf(res)!)).toBeVisible()
      await page.screenshot({ path: info.outputPath('initial-failed.png') })
      await page.getByRole('button', { name: '再試行' }).click()
      await expect(bar(page, 412)).toBeVisible()
      await expect(page.getByText('チケットを取得できませんでした')).toHaveCount(0)
    })
  }

  test('定期取得が3回続けて失敗したら知らせ、通れば消す。2回までは知らせない', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: items() })
    await openTimeline(page)
    const warn = page.getByRole('alert').filter({ hasText: '最新の状態を取得できていません' })
    for (let i = 0; i < 2; i++) {
      w.failNext('GET', /view=timeline/, apiError(500, 'internal_error', 'サーバでエラーが発生しました'))
      const n = w.lists().length
      await page.clock.runFor(5100)
      await expect.poll(() => w.lists().length).toBe(n + 1)
    }
    await expect(warn).toHaveCount(0)
    w.failNext('GET', /view=timeline/, 'abort')
    await page.clock.runFor(5100)
    await expect(warn).toBeVisible()
    // 失敗の間も、描いていたバーは消さない
    await expect(bar(page, 412)).toBeVisible()
    await page.clock.runFor(5100)
    await expect(warn).toHaveCount(0)
  })

  test('定期取得で他の人の変更を受けたら、バーを描き直す（304 の間は描き直さない）', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: items() })
    await openTimeline(page, VIEW_ALL)
    const x0 = (await bar(page, 421).boundingBox())!.x
    const n = w.lists().length
    await page.clock.runFor(5100)
    await expect.poll(() => w.lists().length).toBe(n + 1)
    expect((await bar(page, 421).boundingBox())!.x).toBe(x0)
    w.others((x) => { const t = x.items.find((i) => i.seq === 421)!; t.start_at! += 30 * MIN; t.due_at! += 30 * MIN; t.version++ })
    await page.clock.runFor(5100)
    await expect.poll(async () => (await bar(page, 421).boundingBox())!.x - x0).toBeGreaterThan(50)
  })
})

test.describe('見出しのメニュー', () => {
  test('権限で項目を出し分ける：編集できる人は作成・記録・対象エピック、見るだけの人は比較と推移だけ', async ({ page }) => {
    await mockTimelineWorld(page, { items: items(), permissions: EDIT_PERMS })
    await openTimeline(page)
    let menu = await openMenu(page)
    await expect(menu).toHaveText(['新しいチケット', 'タイムラインを比較する…', 'タイムライン変更推移', '現在のタイムラインを記録', 'タイムライン対象エピック…'])
    // 保存した版が無ければ「推移」は押せない
    await expect(page.getByRole('menuitem', { name: 'タイムライン変更推移' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menuitem')).toHaveCount(0)

    await page.unrouteAll()
    await mockTimelineWorld(page, { items: items(), permissions: VIEW_PERMS })
    await openTimeline(page)
    menu = await openMenu(page)
    await expect(menu).toHaveText(['タイムラインを比較する…', 'タイムライン変更推移'])
  })

  for (const [label, res] of [
    ['422', apiError(422, 'validation_failed', 'ラベルが長すぎます')],
    ['500', apiError(500, 'internal_error', 'サーバでエラーが発生しました')],
  ] as const) {
    test(`記録の ${label}：ダイアログに理由を出して閉じない`, async ({ page }) => {
      const w = await mockTimelineWorld(page, { items: items() })
      await openTimeline(page)
      await openMenu(page)
      await page.getByRole('menuitem', { name: '現在のタイムラインを記録' }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      w.failNext('POST', /\/schedule-baselines$/, res)
      await dialog.getByRole('button', { name: /記録|保存/ }).last().click()
      await expect(dialog).toContainText(messageOf(res)!)
      await expect(dialog).toBeVisible()
    })
  }

  test('対象エピックの保存の 409（他の人が先に設定を変えた）：ダイアログに理由を出して閉じない', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: items() })
    await openTimeline(page)
    await openMenu(page)
    await page.getByRole('menuitem', { name: 'タイムライン対象エピック…' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    w.failNext('PATCH', /\/projects\/fes$/, apiError(409, 'conflict', '他の変更と競合しました。最新の状態を読み込んでからやり直してください'))
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog).toContainText('他の変更と競合しました')
    await expect(dialog).toBeVisible()
  })

  test('「新しいチケット」の作成：422 は欄の下でモーダルを閉じない', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: items() })
    await openTimeline(page)
    await openMenu(page)
    await page.getByRole('menuitem', { name: '新しいチケット' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel(/タイトル/).fill('作れない')
    w.failNext('POST', /\/tickets$/, { status: 422, body: { error: { code: 'validation_failed', message: '入力に誤りがあります', details: [{ field: 'title', code: 'invalid', message: 'この題名は使えません' }] } } })
    await dialog.getByRole('button', { name: '作成' }).click()
    await expect(dialog.getByText('✕ この題名は使えません')).toBeVisible()
    await expect(dialog).toBeVisible()
  })
})
