import { expect, test, type Page } from '@playwright/test'
import {
  apiError, backlogSection, messageOf, dragRow, mockBacklogWorld, onstage, openBacklog, row, rowOf, titles,
} from './fixtures/backlog-world'

// バックログのドラッグ（GuiDesign.md 5.4「ドロップ先の見せ方」「配下の行き先」、6.8）の
// 境界値と準正常（pb-427）。分割（pb-430）でドラッグを composable へ移す前に、
// **どの要求を送り、失敗したら何を見せるか**を固定する。
//
// 落とす位置は lib/dnd.ts の zoneOf が正本——上 1/4 が直前、下 1/4 が直後、中央 1/2 が子にする。

const TOP = 0.12
const MID = 0.5
const BOTTOM = 0.88

const moves = (w: Awaited<ReturnType<typeof mockBacklogWorld>>) => w.writes().filter((s) => s.path.endsWith('/move'))

test.describe('並べ替えの境界', () => {
  test('先頭の行の上 1/4 へ落とすと先頭へ、末尾の行の下 1/4 へ落とすと末尾へ入り、取り直しても同じ並び', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち'), row(2, 'に'), row(3, 'さん'), row(4, 'よん')] })
    await openBacklog(page)
    const bl = backlogSection(page)
    await expect.poll(() => titles(bl)).toEqual(['いち', 'に', 'さん', 'よん'])

    await dragRow(page, 'よん', rowOf(page, 'いち'), TOP)
    await expect.poll(() => moves(w).length).toBe(1)
    expect(moves(w)[0]!.body).toEqual({ before_seq: 1 })
    await expect.poll(() => titles(bl)).toEqual(['よん', 'いち', 'に', 'さん'])

    await dragRow(page, 'よん', rowOf(page, 'さん'), BOTTOM)
    await expect.poll(() => moves(w).length).toBe(2)
    expect(moves(w)[1]!.body).toEqual({ after_seq: 3 })
    await expect.poll(() => titles(bl)).toEqual(['いち', 'に', 'さん', 'よん'])
    await expect(page.getByRole('status')).toContainText('並び順を変更しました')

    await page.reload()
    await expect.poll(() => titles(backlogSection(page))).toEqual(['いち', 'に', 'さん', 'よん'])
  })

  test('位置が変わらない落とし方（すぐ下の行の上 1/4）は送らない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち'), row(2, 'に'), row(3, 'さん')] })
    await openBacklog(page)
    await dragRow(page, 'いち', rowOf(page, 'に'), TOP)
    // 反対側（送るはず）を同じ道具で1回動かし、検知が効いていることを示す
    await dragRow(page, 'さん', rowOf(page, 'いち'), TOP)
    await expect.poll(() => moves(w).length).toBe(1)
    expect(moves(w)[0]).toMatchObject({ path: '/api/v1/projects/demo/tickets/3/move', body: { before_seq: 1 } })
  })

  test('1件だけの段で自分自身へ落としても送らない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'ひとつだけ')] })
    await openBacklog(page)
    for (const y of [TOP, MID, BOTTOM]) await dragRow(page, 'ひとつだけ', rowOf(page, 'ひとつだけ'), y)
    await page.waitForTimeout(300)
    expect(w.writes()).toEqual([])
    await expect(page.locator('.drop-before, .drop-after, .drop-inside')).toHaveCount(0)
  })

  test('0件のときは空の案内を出し、段も行も描かない', async ({ page }, info) => {
    await mockBacklogWorld(page, { items: [] })
    await openBacklog(page)
    await expect(page.getByText('チケットがありません', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '+ 新規チケット' }).last()).toBeVisible()
    await expect(page.locator('.group-section')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('empty.png'), fullPage: true })
  })
})

test.describe('子にする・親を外す', () => {
  // 親 → 子 → 孫 → … と6段。最深部に兄弟を1つ置く
  const chain = () => {
    const items = [row(1, '根'), row(2, '一段'), row(3, '二段'), row(4, '三段'), row(5, '四段'), row(6, '五段'), row(7, '五段の弟'), row(8, '別の根')]
    for (let i = 1; i < 6; i++) items[i]!.parent_seq = i
    items[6]!.parent_seq = 5
    return items
  }

  test('自分自身と子孫の中央へ落としても送らず、目印も出さない（輪になる）', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: chain() })
    await openBacklog(page)
    for (const target of ['根', '一段', '三段', '五段']) {
      await dragRow(page, '根', rowOf(page, target), MID)
    }
    await page.waitForTimeout(300)
    expect(w.writes()).toEqual([])
    // 陽性対照：最深部の行を別の根の子にすると PATCH が出る
    await dragRow(page, '五段の弟', rowOf(page, '別の根'), MID)
    await expect.poll(() => w.writes().length).toBe(1)
    expect(w.writes()[0]).toMatchObject({ method: 'PATCH', path: '/api/v1/projects/demo/tickets/7', body: { parent_seq: 8 }, ifMatch: '"1"' })
    await expect(page.getByRole('status')).toContainText('の子にしました')
  })

  test('いまの親の中央へ落としても送らない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: chain() })
    await openBacklog(page)
    await dragRow(page, '五段の弟', rowOf(page, '四段'), MID)
    await page.waitForTimeout(300)
    expect(w.writes()).toEqual([])
  })

  test('最深部で兄弟を並べ替え、根の並びへ落とすとルートになる', async ({ page }, info) => {
    const w = await mockBacklogWorld(page, { items: chain() })
    await openBacklog(page)
    // 最深部の字下げが表に収まっている
    const deepest = rowOf(page, '五段の弟').locator('.title-text')
    const tableBox = (await page.locator('.group-section table').last().boundingBox())!
    const deepBox = (await deepest.boundingBox())!
    expect(deepBox.x + deepBox.width).toBeLessThanOrEqual(tableBox.x + tableBox.width)
    await page.screenshot({ path: info.outputPath('deepest.png'), fullPage: true })

    await dragRow(page, '五段の弟', rowOf(page, '五段'), TOP)
    await expect.poll(() => moves(w).length).toBe(1)
    expect(moves(w)[0]!.body).toEqual({ before_seq: 6 })

    await dragRow(page, '五段の弟', rowOf(page, '別の根'), BOTTOM)
    await expect.poll(() => moves(w).length).toBe(2)
    // 親と位置と段を move 1本で送る（ApiDesign.md 9.4.2）
    expect(moves(w)[1]!.body).toEqual({ after_seq: 8, staged: false, parent_seq: null })
    await expect(page.getByRole('status')).toContainText('をルートにしました')
    await expect.poll(() => titles(backlogSection(page))).toEqual(['根', '一段', '二段', '三段', '四段', '五段', '別の根', '五段の弟'])
  })
})

test.describe('並べ替えの失敗', () => {
  // move は If-Match を取らない（ApiDesign.md 9.4）ので 409/412 を返さない。人の経路の基準は親を問わない
  // （基準の行が他で動いても 200。backlog-server.spec.ts で実測）。「他の人が先に変えた」で失敗するのは、
  // 消えた（404）・段に置けなくなった（422 not_stageable）・権限が外れた（403）。409 は PATCH（子にする）だけ。
  const cases = [
    ['422 段に置けなくなった', apiError(422, 'validation_failed', '入力に誤りがあります', [{ field: 'staged', code: 'not_stageable', message: 'このチケットは段に置けません' }])],
    ['404 消えた', apiError(404, 'not_found', 'チケットが見つかりません')],
    ['403 権限が外れた', apiError(403, 'forbidden', 'この操作を行う権限がありません')],
    ['500', apiError(500, 'internal_error', 'サーバでエラーが発生しました')],
    ['通信断', 'abort'],
  ] as const

  for (const [label, res] of cases) {
    test(`${label}：元の並びへ戻し、理由を出す`, async ({ page }, info) => {
      const w = await mockBacklogWorld(page, { items: [row(1, 'いち'), row(2, 'に'), row(3, 'さん')] })
      await openBacklog(page)
      w.failNext('POST', /\/move$/, res)
      await dragRow(page, 'さん', rowOf(page, 'いち'), TOP)
      await expect.poll(() => moves(w).length).toBe(1)
      // 失敗したら取り直してサーバの並びへ戻す
      await expect.poll(() => w.lists().length).toBeGreaterThanOrEqual(2)
      await expect.poll(() => titles(backlogSection(page))).toEqual(['いち', 'に', 'さん'])
      await expect(page.getByRole('status')).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('move-failed.png'), fullPage: true })
      // GuiDesign.md 6.4「保存が失敗した」——同じ場所に理由を出す。いまは取り直しが消している
      const message = res === 'abort' ? /通信|接続|予期しない/ : new RegExp(messageOf(res)!)
      await expect(page.getByText(message)).toBeVisible({ timeout: 2000 })
    })
  }

  test('子にする PATCH の 409（他の人が先に変えた）：送った版を見せ、取り直す', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち'), row(2, 'に')] })
    await openBacklog(page)
    // 他の人が先に変えた：手元の版は 1 のまま、サーバは 2
    w.projects.demo!.items[1]!.version = 2
    await dragRow(page, 'に', rowOf(page, 'いち'), MID)
    await expect.poll(() => w.writes().length).toBe(1)
    expect(w.writes()[0]).toMatchObject({ method: 'PATCH', ifMatch: '"1"', body: { parent_seq: 1 } })
    await expect.poll(() => w.lists().length).toBeGreaterThanOrEqual(2)
    await expect.poll(() => titles(backlogSection(page))).toEqual(['いち', 'に'])
    await expect(page.getByRole('status')).toHaveCount(0)
    await expect(page.getByText('他の変更と競合しました')).toBeVisible({ timeout: 2000 })
  })

  test('応答を待つ間は、行の操作を押せない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち', { staged: true }), row(2, 'に'), row(3, 'さん')] })
    await openBacklog(page)
    const release = w.hold('POST', /\/move$/)
    await dragRow(page, 'さん', rowOf(page, 'に'), TOP)
    await expect.poll(() => moves(w).length).toBe(1)
    // 楽観的に動かした並びが出ている
    await expect.poll(() => titles(backlogSection(page))).toEqual(['さん', 'に'])
    await expect(onstage(page).getByRole('button', { name: 'スプリントを開始' })).toHaveCount(0)
    release()
    await expect(page.getByRole('status')).toContainText('並び順を変更しました')
  })
})

test.describe('ドラッグの取り消し', () => {
  async function grab(page: Page, from: string, over: string) {
    const src = (await rowOf(page, from).boundingBox())!
    const dst = (await rowOf(page, over).boundingBox())!
    await page.mouse.move(src.x + src.width * 0.4 + 0.3, src.y + src.height / 2 + 0.2)
    await page.mouse.down()
    // 少し動かしてドラッグを始めてから相手へ運ぶ
    await page.mouse.move(src.x + src.width * 0.4 + 6.3, src.y + src.height / 2 + 3.2, { steps: 3 })
    await page.mouse.move(dst.x + dst.width * 0.4 + 0.7, dst.y + dst.height * 0.12 + 0.4, { steps: 7 })
    // Playwright はドラッグを横取りしたあとの「次の移動」から dragover を出す。もう1回だけ動かす
    await page.mouse.move(dst.x + dst.width * 0.4 + 2.1, dst.y + dst.height * 0.12 + 0.9)
  }

  test('掴んでいる間は落とし先に線が出て、Esc で離すと送らず線も消える', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち'), row(2, 'に'), row(3, 'さん')] })
    await openBacklog(page)
    await grab(page, 'さん', 'いち')
    // 1段目：掴めている（線が出る）
    await expect(rowOf(page, 'いち')).toHaveClass(/drop-before/)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(page.locator('.drop-before, .drop-after, .drop-inside')).toHaveCount(0)
    await expect(page.locator('.row.dragging')).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(moves(w)).toEqual([])
    // 反対側：同じ掴み方で Esc を押さずに離すと送る（Esc が効いていることの証拠）
    await grab(page, 'さん', 'いち')
    await page.mouse.up()
    await expect.poll(() => moves(w).length).toBe(1)
    expect(moves(w)[0]!.body).toEqual({ before_seq: 1 })
  })

  // pb-478：オンステージの行は、オンステージ段の行の子にできる（サーバが段から降ろす。ApiDesign.md 9.5.2）。
  // バックログ段の行の子にはできない（not_stageable。GuiDesign.md 5.4「落とせない相手」）
  const stagedWorld = () => [
    row(1, '段の根', { staged: true }),
    row(2, '段の根の子', { parent_seq: 1, on_stage: true }),
    row(3, '段から移す行', { staged: true }),
    row(4, 'バックログの行'),
  ]
  /** 掴んだまま相手の行の中央（子にするゾーン）へ運ぶ */
  async function hoverInside(page: Page, from: string, over: string) {
    await grab(page, from, over)
    await page.mouse.move(0, 0) // 動かして dragover を確実に出す
    const t = (await rowOf(page, over).boundingBox())!
    await page.mouse.move(t.x + t.width * 0.4 + 0.3, t.y + t.height * 0.5 + 0.1, { steps: 5 })
    // Playwright は最後の移動の dragover を出さない（grab と同じ）。中央の中でもう1回だけ動かす
    await page.mouse.move(t.x + t.width * 0.4 + 2.1, t.y + t.height * 0.5 + 0.9)
  }

  for (const [target, parent] of [['段の根', 1], ['段の根の子', 2]] as const) {
    test(`オンステージの行を、オンステージ段の行（${target}）の中央へ落とすと子にする`, async ({ page }, info) => {
      const w = await mockBacklogWorld(page, { items: stagedWorld() })
      await openBacklog(page)
      await expect(onstage(page).locator('.row')).toHaveCount(3)
      await hoverInside(page, '段から移す行', target)
      await expect(rowOf(page, target)).toHaveClass(/drop-inside/)
      await page.mouse.up()
      await expect.poll(() => w.writes().length).toBe(1)
      expect(w.writes()[0]).toMatchObject({ method: 'PATCH', path: '/api/v1/projects/demo/tickets/3', body: { parent_seq: parent } })
      await expect(page.getByRole('status')).toContainText('の子にしました')
      await page.screenshot({ path: info.outputPath(`staged-into-${parent}.png`), fullPage: true })
    })
  }

  test('オンステージの行を、バックログ段の行の中央へ落としても送らず、面も出さない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: stagedWorld() })
    await openBacklog(page)
    await hoverInside(page, '段から移す行', 'バックログの行')
    await expect(page.locator('.drop-inside')).toHaveCount(0)
    await page.mouse.up()
    await page.waitForTimeout(300)
    expect(w.writes()).toEqual([])
  })

  test('落とせない相手（自分の子孫）の上では線を出さない', async ({ page }) => {
    const items = [row(1, '親'), row(2, '子', { parent_seq: 1 }), row(3, '他人')]
    await mockBacklogWorld(page, { items })
    await openBacklog(page)
    await grab(page, '親', '子')
    await page.mouse.move(0, 0) // 動かして dragover を確実に出す
    const c = (await rowOf(page, '子').boundingBox())!
    await page.mouse.move(c.x + c.width * 0.4 + 0.3, c.y + c.height * 0.5 + 0.1, { steps: 5 })
    await expect(page.locator('.drop-before, .drop-after, .drop-inside')).toHaveCount(0)
    // 反対側：他人の中央なら面が出る
    const o = (await rowOf(page, '他人').boundingBox())!
    await page.mouse.move(o.x + o.width * 0.4 + 0.3, o.y + o.height * 0.5 + 0.1, { steps: 5 })
    await expect(rowOf(page, '他人')).toHaveClass(/drop-inside/)
    await page.mouse.up()
  })
})

test('取得の上限（per_page）を超える件数では先頭だけを出し、総件数を添える。下端の行どうしも並べ替えられる', async ({ page }, info) => {
  const items = Array.from({ length: 230 }, (_, i) => row(i + 1, `行${String(i + 1).padStart(3, '0')}`))
  const w = await mockBacklogWorld(page, { items })
  await openBacklog(page)
  const bl = backlogSection(page)
  await expect(bl.locator('.row')).toHaveCount(w.perPage)
  await expect(page.getByText(`全230件中${w.perPage}件を表示しています`)).toBeVisible()
  // 画面外（下端）の最後の行を、その1つ上の行の前へ。**掴む行と落とす行を同じ画面に収める**——
  // dragTo は押したあとに相手の位置へスクロールするので、離れた行どうしだと別の行を掴む
  const n = w.perPage
  const last = `行${String(n).padStart(3, '0')}`
  const prev = `行${String(n - 1).padStart(3, '0')}`
  await rowOf(page, last).scrollIntoViewIfNeeded()
  await dragRow(page, last, rowOf(page, prev), TOP)
  await expect.poll(() => moves(w).length).toBe(1)
  expect(moves(w)[0]).toMatchObject({ path: `/api/v1/projects/demo/tickets/${n}/move`, body: { before_seq: n - 1 } })
  await expect.poll(async () => (await titles(bl)).slice(-2)).toEqual([last, prev])
  await page.screenshot({ path: info.outputPath('truncated.png') })
})
