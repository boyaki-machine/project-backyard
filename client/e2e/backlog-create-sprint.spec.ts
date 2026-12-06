import { expect, test, type Page } from '@playwright/test'
import {
  apiError, constIn, EDIT_PERMS, messageOf, mockBacklogWorld, onstage, openBacklog, row, SPRINT_PERMS, titles, VIEW_PERMS,
} from './fixtures/backlog-world'

// バックログの新規チケット（GuiDesign.md 5.4.3）とスプリントの開始・終了（5.4「スプリントを開始・終了する」）の
// 境界値と準正常（pb-427）。分割（pb-430）で新規チケットとスプリントの操作を部品へ切り出す前に固定する。

const MAX_TITLE = constIn('components/NewTicketModal.vue', 'MAX_TITLE')
const MAX_SPRINT_NAME = constIn('components/SprintStartModal.vue', 'MAX_NAME')

/** 多バイトの文字を n 字並べる */
const jp = (n: number, unit = '日本語の題名') => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)

const dialog = (page: Page) => page.getByRole('dialog')
const posts = (w: Awaited<ReturnType<typeof mockBacklogWorld>>, re: RegExp) => w.writes().filter((s) => s.method === 'POST' && re.test(s.path))

async function openNew(page: Page) {
  await page.getByRole('button', { name: '+ 新規チケット' }).first().click()
  await expect(dialog(page)).toBeVisible()
  return dialog(page).getByLabel(/タイトル/)
}

test.describe('新規チケット', () => {
  test(`タイトルは ${MAX_TITLE} 字ちょうどで作れ、+1 字は打てない。空白だけは送らない`, async ({ page }, info) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち')] })
    await openBacklog(page)
    const title = await openNew(page)
    await title.fill('   ')
    await title.blur()
    await expect(dialog(page).getByText('タイトルを入力してください')).toBeVisible()
    await expect(dialog(page).getByRole('button', { name: '作成' })).toBeDisabled()

    await title.fill(jp(MAX_TITLE))
    await title.press('End')
    await title.pressSequentially('超')
    await expect(title).toHaveValue(jp(MAX_TITLE))
    await page.screenshot({ path: info.outputPath('new-max.png'), fullPage: true })
    await dialog(page).getByRole('button', { name: '作成' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(posts(w, /\/tickets$/)).toHaveLength(1)
    expect(posts(w, /\/tickets$/)[0]!.body).toMatchObject({ title: jp(MAX_TITLE), type: 'task' })
    await expect(page.getByRole('status')).toContainText(`demo-900「${jp(MAX_TITLE)}」を作成しました`)
    await expect.poll(() => titles(page.locator('body'))).toContain(jp(MAX_TITLE))
  })

  test('422 は欄の下に理由を出し、モーダルと入力を残す', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち')] })
    await openBacklog(page)
    const title = await openNew(page)
    await title.fill('重複した題名')
    w.failNext('POST', /\/tickets$/, apiError(422, 'validation_failed', '入力に誤りがあります', [{ field: 'title', code: 'invalid', message: 'この題名は使えません' }]))
    await dialog(page).getByRole('button', { name: '作成' }).click()
    await expect(dialog(page).getByText('✕ この題名は使えません')).toBeVisible()
    await expect(title).toHaveValue('重複した題名')
    // 直して送り直せる
    await dialog(page).getByRole('button', { name: '作成' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(posts(w, /\/tickets$/)).toHaveLength(2)
  })

  for (const [label, res] of [
    ['403', apiError(403, 'forbidden', 'この操作を行う権限がありません')],
    ['500', apiError(500, 'internal_error', 'サーバでエラーが発生しました')],
    ['通信断', 'abort'],
  ] as const) {
    test(`${label}：モーダルを閉じ、一覧の位置に理由と［再試行］を出す`, async ({ page }, info) => {
      const w = await mockBacklogWorld(page, { items: [row(1, 'いち')] })
      await openBacklog(page)
      const title = await openNew(page)
      await title.fill('作れない')
      w.failNext('POST', /\/tickets$/, res)
      await dialog(page).getByRole('button', { name: '作成' }).click()
      await expect(dialog(page)).toHaveCount(0)
      // いまの振る舞い：一覧の取得エラーと同じ空表示を出す（見出しは「取得できませんでした」）
      await expect(page.getByText('チケットを取得できませんでした')).toBeVisible()
      if (res !== 'abort') await expect(page.getByText(messageOf(res)!)).toBeVisible()
      await page.screenshot({ path: info.outputPath('create-failed.png'), fullPage: true })
      await page.getByRole('button', { name: '再試行' }).click()
      await expect.poll(() => titles(page.locator('body'))).toEqual(['いち'])
      expect(posts(w, /\/tickets$/)).toHaveLength(1)
    })
  }

  test('応答を待つ間は［作成］を押せず、二重に送らない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いち')] })
    await openBacklog(page)
    const title = await openNew(page)
    await title.fill('一度だけ')
    const release = w.hold('POST', /\/tickets$/)
    const create = dialog(page).getByRole('button', { name: '作成' })
    await create.click()
    await expect(create).toBeDisabled()
    await create.click({ force: true })
    await title.press('Enter')
    release()
    await expect(dialog(page)).toHaveCount(0)
    expect(posts(w, /\/tickets$/)).toHaveLength(1)
  })

  test('見るだけの人には［+ 新規チケット］を出さない', async ({ page }) => {
    await mockBacklogWorld(page, { items: [row(1, 'いち')], permissions: VIEW_PERMS })
    await openBacklog(page)
    await expect.poll(() => titles(page.locator('body'))).toEqual(['いち'])
    await expect(page.getByRole('button', { name: '+ 新規チケット' })).toHaveCount(0)
  })
})

test.describe('スプリント', () => {
  const stageWorld = () => [row(1, '上がった', { staged: true }), row(2, '上がった子', { parent_seq: 1, on_stage: true }), row(3, '棚')]
  const sprintButtons = (page: Page) => onstage(page).getByRole('button', { name: /スプリントを(開始|終了)/ })

  test(`開始：名前は ${MAX_SPRINT_NAME} 字まで、空と逆転した期間は送らない。開始すると見出しに名前と［終了］が出る`, async ({ page }, info) => {
    const w = await mockBacklogWorld(page, { items: stageWorld(), permissions: SPRINT_PERMS })
    await openBacklog(page)
    await onstage(page).getByRole('button', { name: 'スプリントを開始' }).click()
    const name = dialog(page).getByLabel(/スプリント名/)
    const start = dialog(page).getByRole('button', { name: '開始', exact: true })
    // 空の名前では押せない（空白だけも同じ）
    await expect(start).toBeDisabled()
    await name.fill('   ')
    await expect(start).toBeDisabled()
    await name.fill(jp(MAX_SPRINT_NAME + 5, 'スプリント'))
    await expect(name).toHaveValue(jp(MAX_SPRINT_NAME, 'スプリント'))
    await dialog(page).getByLabel('開始日').fill('2026-12-10')
    await dialog(page).getByLabel('終了日').fill('2026-12-09')
    await expect(dialog(page).getByText('終了日は開始日以降の日付を指定してください')).toBeVisible()
    await expect(start).toBeDisabled()
    // 同じ日は通る（終わりは含む。送るのは翌日の0時）
    await dialog(page).getByLabel('終了日').fill('2026-12-10')
    await start.click()
    await expect(dialog(page)).toHaveCount(0)
    expect(posts(w, /\/sprints\/start$/)).toHaveLength(1)
    expect(posts(w, /\/sprints\/start$/)[0]!.body).toEqual({
      name: jp(MAX_SPRINT_NAME, 'スプリント'), goal: null, all_day: true,
      start_at: Date.UTC(2026, 11, 10) - 9 * 3600_000, end_at: Date.UTC(2026, 11, 11) - 9 * 3600_000,
    })
    // 対象はオンステージの部分木ぜんぶ（親と子の2件）
    await expect(page.getByRole('status')).toContainText('を開始しました（対象 2 件）')
    await expect(onstage(page).getByText(jp(MAX_SPRINT_NAME, 'スプリント'))).toBeVisible()
    await expect(onstage(page).getByRole('button', { name: 'スプリントを終了' })).toBeVisible()
    await expect(onstage(page).getByRole('button', { name: 'スプリントを開始' })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('sprint-active.png'), fullPage: true })
  })

  test('開始の 422 は欄の下、409（他の人が先に始めた）はモーダルを閉じて理由を出し、進行中を取り直す', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: stageWorld(), permissions: SPRINT_PERMS })
    await openBacklog(page)
    await onstage(page).getByRole('button', { name: 'スプリントを開始' }).click()
    await dialog(page).getByLabel(/スプリント名/).fill('第1週')
    w.failNext('POST', /\/sprints\/start$/, apiError(422, 'validation_failed', '入力に誤りがあります', [{ field: 'name', code: 'invalid', message: 'この名前は使えません' }]))
    await dialog(page).getByRole('button', { name: '開始', exact: true }).click()
    await expect(dialog(page).getByText('✕ この名前は使えません')).toBeVisible()

    // 他の人が先に始めた
    const p = w.projects.demo!
    p.sprints.push({ id: '01KSPRINTOTHER000000000000', name: '他の人のスプリント', goal: null, start_at: null, end_at: null, all_day: true, status: 'active', ticket_count: 2, closed_count: 0 })
    const sprintGets = () => w.sent.filter((s) => s.method === 'GET' && s.path.endsWith('/sprints')).length
    const before = sprintGets()
    w.failNext('POST', /\/sprints\/start$/, apiError(409, 'active_sprint_exists', '進行中のスプリントがあります'))
    await dialog(page).getByRole('button', { name: '開始', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.getByText('進行中のスプリントがあります')).toBeVisible()
    await expect.poll(sprintGets).toBeGreaterThan(before)
    expect(posts(w, /\/sprints\/start$/)).toHaveLength(2)
  })

  test('終了：確認に件数を出し、終えると段から外れる。失敗したら確認を閉じて理由を出す', async ({ page }) => {
    const w = await mockBacklogWorld(page, {
      items: stageWorld(), permissions: SPRINT_PERMS,
      sprints: [{ id: '01KSPRINT00000000000000001', name: '第2週', goal: null, start_at: null, end_at: null, all_day: true, status: 'active', ticket_count: 5, closed_count: 3 }],
    })
    await openBacklog(page)
    await onstage(page).getByRole('button', { name: 'スプリントを終了' }).click()
    await expect(dialog(page)).toContainText('対象の 5 件のうち、完了しているのは 3 件です')
    await expect(dialog(page)).toContainText('未完了の 2 件はオンステージに残ります')
    w.failNext('POST', /\/finish$/, apiError(500, 'internal_error', 'サーバでエラーが発生しました'))
    await dialog(page).getByRole('button', { name: '終了する' }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.getByText('サーバでエラーが発生しました')).toBeVisible()

    await page.getByRole('button', { name: '再試行' }).click()
    await onstage(page).getByRole('button', { name: 'スプリントを終了' }).click()
    await dialog(page).getByRole('button', { name: '終了する' }).click()
    await expect(page.getByRole('status')).toContainText('スプリント「第2週」を終了しました（完了 3 / 5 件）')
    await expect(onstage(page).locator('.row')).toHaveCount(0)
    await expect(onstage(page).getByRole('button', { name: 'スプリントを開始' })).toBeVisible()
    expect(posts(w, /\/finish$/)).toHaveLength(2)
  })

  test('権限が無ければスプリントの操作を出さない。詳細を開いた縮小中も出さない', async ({ page }) => {
    await mockBacklogWorld(page, { items: stageWorld(), permissions: EDIT_PERMS })
    await openBacklog(page)
    await expect.poll(() => titles(page.locator('body'))).toHaveLength(3)
    await expect(sprintButtons(page)).toHaveCount(0)

    await page.unrouteAll()
    await mockBacklogWorld(page, { items: stageWorld(), permissions: SPRINT_PERMS })
    await openBacklog(page)
    await expect(sprintButtons(page)).toHaveCount(1)
    await page.getByRole('link', { name: '棚', exact: true }).click()
    await expect(page).toHaveURL(/\/tickets\/3$/)
    await expect(sprintButtons(page)).toHaveCount(0)
  })
})
