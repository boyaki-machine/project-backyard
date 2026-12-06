import { devices, expect, test, type Page } from '@playwright/test'
import {
  ACTOR_ID, apiError, LIST, messageOf, backlogSection, mockBacklogWorld, onstage, openBacklog, row, rowOf, statuses, titles, VIEW_PERMS,
} from './fixtures/backlog-world'

// バックログの URL クエリ・多段の遷移・ブラウザ保持・一覧の失敗・キーボード・幅（pb-427）。
// GuiDesign.md 5.4「フィルタとグループ化の保持」「戻したときに保つもの」、7.1（localStorage）、9.1（キー）。
// 分割（pb-430）で URL クエリを composable へ移す前に、**URL から何を読み、何を送るか**を固定する。

const me = { id: ACTOR_ID, kind: 'user', display_name: '検証 八郎' }
const done = statuses.find((s) => s.category === 'done')!

function world() {
  return [
    row(1, 'いちの仕事', { staged: true, assignee: me }),
    row(2, 'にの仕事', { assignee: me }),
    row(3, 'さんの仕事'),
    row(4, 'よんの仕事', { status: done }),
  ]
}

const lastList = (w: Awaited<ReturnType<typeof mockBacklogWorld>>) => w.lists().at(-1)!.query
/** 狭い幅では絞り込みの箱が畳まれている。出ていなければ開く */
async function openFilters(page: Page) {
  const toggle = page.locator('.backlog-filter-toggle')
  if (await toggle.isVisible()) await toggle.click()
}
const select = (page: Page, cls: string) => page.locator(`.${cls} select`)

test.describe('URL の直打ち', () => {
  test('すべての条件を URL で渡すと、同じ条件で問い合わせ、箱にも選択が出る', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: world(), tags: [{ id: '01KTAG00000000000000000001', name: '画面', color: null }] })
    const q = '?q=仕事&status=todo&type=task&assignee=me&priority=high&tag=01KTAG00000000000000000001'
      + '&sort=title&order=desc&due_within=7d&planned_from=2026-09-01&planned_to=2026-09-30&staged=true'
    await openBacklog(page, q)
    await expect.poll(() => w.lists().length).toBeGreaterThan(0)
    const sent = Object.fromEntries(lastList(w))
    expect(sent).toMatchObject({
      q: '仕事', status: 'todo', type: 'task', assignee: 'me', priority: 'high', tag: '01KTAG00000000000000000001',
      sort: 'title', order: 'desc', due_within: '7d', staged: 'true', search_mode: 'backlog',
      // 予定期間は基準タイムゾーンの半開区間（終わりは翌日の0時。pb-217）
      planned_from: String(Date.UTC(2026, 8, 1) - 9 * 3600_000),
      planned_to: String(Date.UTC(2026, 9, 1) - 9 * 3600_000),
    })
    // オンステージ対象では完了でも棚を戻さない（pb-178）
    expect(sent.retired).toBeUndefined()
    await openFilters(page)
    await expect(select(page, 'backlog-filter-state')).toHaveValue('status:todo')
    await expect(select(page, 'backlog-filter-type')).toHaveValue('task')
    await expect(select(page, 'backlog-filter-priority')).toHaveValue('high')
    await expect(select(page, 'backlog-filter-due')).toHaveValue('due_within:7d')
    await expect(select(page, 'backlog-filter-scope')).toHaveValue('true')
    await expect(select(page, 'backlog-filter-tag')).toHaveValue('01KTAG00000000000000000001')
    await expect(page.getByLabel('バックログを検索')).toHaveValue('仕事')
    await expect(page.getByRole('button', { name: /予定期間：2026-09-01〜2026-09-30/ })).toBeVisible()
  })

  test('不正な値は既定へ倒して問い合わせ、画面は開く', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: world() })
    await openBacklog(page, '?sort=bogus&order=sideways&group=nope&parent=abc,-1,0,2.5,3&stale=xyz&staged=maybe&open=perhaps&overdue=yes')
    await expect.poll(() => w.lists().length).toBeGreaterThan(0)
    const sent = Object.fromEntries(lastList(w))
    expect(sent).toMatchObject({ sort: 'sort_key', order: 'asc', parent: '3' })
    for (const k of ['staged', 'open', 'overdue', 'retired']) expect(sent[k], k).toBeUndefined()
    await openFilters(page)
    await expect(select(page, 'backlog-filter-group')).toHaveValue('')
    await expect(select(page, 'backlog-filter-scope')).toHaveValue('')
    // stale の日数が読めなければ既定の日数の選択肢を出す
    await expect(select(page, 'backlog-filter-state').locator('option', { hasText: '14日以上更新なし' })).toHaveCount(1)
  })

  test('完了を箱で選ぶと、全体対象では棚を戻す（retired=true）。完了カテゴリはワークフローから引く', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: world() })
    await openBacklog(page)
    await expect.poll(() => w.lists().length).toBeGreaterThan(0)
    await openFilters(page)
    await select(page, 'backlog-filter-state').selectOption(`status:${done.key}`)
    await expect.poll(() => lastList(w).get('status')).toBe(done.key)
    expect(lastList(w).get('retired')).toBe('true')
    // 完了でないキーでは送らない
    await select(page, 'backlog-filter-state').selectOption('status:todo')
    await expect.poll(() => lastList(w).get('status')).toBe('todo')
    expect(lastList(w).get('retired')).toBeNull()
  })

  test('完了のキーを URL で直打ちしても、棚を戻す（retired=true）', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: world() })
    await openBacklog(page, `?status=${done.key}`)
    await expect.poll(() => w.lists().length).toBeGreaterThan(0)
    await page.waitForTimeout(500)
    // 最初の要求から付ける。ワークフローが届いてから取り直す形だと、棚を戻さない一覧が一瞬見え、要求も2本になる
    expect(w.lists()[0]!.query.get('retired')).toBe('true')
    expect(w.lists().map((l) => l.query.get('retired'))).not.toContain(null)
  })

  test('条件の組み合わせで0件になったら案内を出し、［解除］で素の URL と全件へ戻る', async ({ page }, info) => {
    const w = await mockBacklogWorld(page, { items: world() })
    // 単独ならどちらも当たる：検索語「いち」と状態「完了」
    await openBacklog(page, `?q=いち&status=${done.key}`)
    await expect(page.getByText('条件に合うチケットがありません')).toBeVisible()
    await expect(page.locator('.group-section .row')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('zero.png'), fullPage: true })
    await page.locator('.empty-state, [class*=empty]').getByRole('button', { name: '解除' }).first().click()
    await expect(page).toHaveURL(/\/p\/demo\/backlog$/)
    await expect.poll(() => titles(page.locator('body'))).toEqual(['いちの仕事', 'にの仕事', 'さんの仕事', 'よんの仕事'])
    await expect(page.getByLabel('バックログを検索')).toHaveValue('')
    expect(lastList(w).get('q')).toBeNull()
  })

  test('古い問い合わせの応答が後から届いても、新しい条件の結果を上書きしない', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: world() })
    const release = w.hold('GET', LIST())
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/backlog')
    await expect.poll(() => w.lists().length).toBe(1)
    await page.getByLabel('バックログを検索').fill('さん')
    await page.getByLabel('バックログを検索').press('Enter')
    await expect.poll(() => titles(page.locator('body'))).toEqual(['さんの仕事'])
    release()
    await page.waitForTimeout(300)
    expect(await titles(page.locator('body'))).toEqual(['さんの仕事'])
  })
})

test.describe('多段の遷移', () => {
  test('絞り込み → 詳細 → 別プロジェクトへ切り替え → 戻る で、URL・検索語・絞り込みが戻る', async ({ page }, info) => {
    const w = await mockBacklogWorld(page, { items: world() })
    await openBacklog(page, '?q=仕事&assignee=me')
    await expect.poll(() => titles(page.locator('body'))).toEqual(['いちの仕事', 'にの仕事'])

    // 1. 詳細を開く：クエリを保ったまま /tickets/:seq へ
    await rowOf(page, 'にの仕事').getByRole('link', { name: 'にの仕事', exact: true }).click()
    await expect(page).toHaveURL(/\/p\/demo\/tickets\/2\?q=%E4%BB%95%E4%BA%8B&assignee=me$/)
    await expect(page.locator('.split-secondary')).toContainText('にの仕事')
    const listsBefore = w.lists().length

    // 2. 別プロジェクトへ切り替え：/tickets/2 を保ち、クエリは落とす
    await page.locator('.switcher button.current').click()
    await page.locator('.switcher .dropdown .list').getByRole('button', { name: '別の計画', exact: true }).click()
    await expect(page).toHaveURL(/\/p\/alt\/tickets\/2$/)
    await expect.poll(() => w.lists('alt').length).toBeGreaterThan(0)
    await expect(page.getByRole('link', { name: '別の計画の行', exact: true })).toBeVisible()
    await expect(page.getByLabel('バックログを検索')).toHaveValue('')
    await page.screenshot({ path: info.outputPath('switched.png'), fullPage: true })

    // 3. 戻る：元のプロジェクトの詳細と、絞り込みが戻る
    await page.goBack()
    await expect(page).toHaveURL(/\/p\/demo\/tickets\/2\?q=%E4%BB%95%E4%BA%8B&assignee=me$/)
    await expect(page.getByLabel('バックログを検索')).toHaveValue('仕事')
    await expect.poll(() => titles(page.locator('body'))).toEqual(['いちの仕事', 'にの仕事'])
    await expect.poll(() => w.lists().length).toBeGreaterThan(listsBefore)
    expect(Object.fromEntries(lastList(w))).toMatchObject({ q: '仕事', assignee: 'me' })
    await expect(page.locator('.split-secondary')).toContainText('にの仕事')
    // 別プロジェクトの行が残っていない（pb-357 と同じ形の取り残し）
    await expect(page.getByRole('link', { name: '別の計画の行', exact: true })).toHaveCount(0)

    // 4. 詳細を閉じる：クエリを保ったままバックログへ
    await page.getByRole('button', { name: /バックログを全幅に戻す/ }).click()
    await expect(page).toHaveURL(/\/p\/demo\/backlog\?q=%E4%BB%95%E4%BA%8B&assignee=me$/)
  })

  test('存在しないチケットの URL を直打ちしても、一覧は出て詳細は見つからないと出す', async ({ page }) => {
    await mockBacklogWorld(page, { items: world() })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/tickets/999?q=仕事')
    await expect.poll(() => titles(page.locator('body'))).toEqual(['いちの仕事', 'にの仕事', 'さんの仕事', 'よんの仕事'])
    await expect(page.locator('.split-secondary')).toContainText(/見つかりません/)
  })
})

test.describe('ブラウザ保持（localStorage）', () => {
  test('セクションの開閉は再読み込み後も保ち、プロジェクトと軸ごとに分かれる', async ({ page }) => {
    await mockBacklogWorld(page, { items: world() })
    await openBacklog(page)
    const toggle = backlogSection(page).locator('.section-toggle')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(backlogSection(page).locator('.row')).toHaveCount(0)
    await page.reload()
    await expect(backlogSection(page).locator('.section-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(onstage(page).locator('.row')).toHaveCount(1)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pb.backlog_collapsed')!))).toEqual({ 'demo:': ['backlog'] })
    // 別のプロジェクトは開いたまま
    await page.goto('/p/alt/backlog')
    await expect(page.getByRole('link', { name: '別の計画の行', exact: true })).toBeVisible()
  })

  test('ツリーの開閉は軸を変えても巻き添えにならない', async ({ page }) => {
    const items = [row(1, '親'), row(2, '子', { parent_seq: 1 }), row(3, '他')]
    await mockBacklogWorld(page, { items })
    await openBacklog(page)
    await page.getByRole('button', { name: '親 の配下を開閉する' }).click()
    await expect(page.getByRole('link', { name: '子', exact: true })).toHaveCount(0)
    await openBacklog(page, '?group=status')
    await openBacklog(page)
    await expect(page.getByRole('button', { name: '親 の配下を開閉する' })).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('link', { name: '子', exact: true })).toHaveCount(0)
  })

  test('検索中は開閉を一時的に開き、解除すると保存した開閉へ戻る', async ({ page }) => {
    await mockBacklogWorld(page, { items: world() })
    await page.addInitScript(() => { localStorage.setItem('pb.backlog_collapsed', JSON.stringify({ 'demo:': ['backlog'] })) })
    await openBacklog(page, '?q=さん')
    await expect(page.getByRole('link', { name: 'さんの仕事', exact: true })).toBeVisible()
    await expect(backlogSection(page).locator('.section-toggle')).toBeDisabled()
    await openBacklog(page)
    await expect(backlogSection(page).locator('.row')).toHaveCount(0)
  })

  for (const [label, value] of [['壊れた JSON', '{bad'], ['配列でない値', '"text"'], ['型の違う中身', '{"demo:":"backlog"}']] as const) {
    test(`保存値が${label}でも画面は開き、すべて開いて出す`, async ({ page }) => {
      await mockBacklogWorld(page, { items: world() })
      await page.addInitScript((v) => {
        localStorage.setItem('pb.backlog_collapsed', v)
        localStorage.setItem('pb.backlog_tree_collapsed', v)
      }, value)
      await openBacklog(page)
      await expect.poll(() => titles(page.locator('body'))).toEqual(['いちの仕事', 'にの仕事', 'さんの仕事', 'よんの仕事'])
    })
  }
})

test.describe('一覧の取得の失敗', () => {
  for (const [label, res] of [
    ['500', apiError(500, 'internal_error', 'サーバでエラーが発生しました')],
    ['通信断', 'abort'],
  ] as const) {
    test(`${label}：理由と［再試行］を出し、再試行で出る`, async ({ page }, info) => {
      const w = await mockBacklogWorld(page, { items: world() })
      w.failNext('GET', LIST(), res)
      await openBacklog(page)
      await expect(page.getByText('チケットを取得できませんでした')).toBeVisible()
      if (res !== 'abort') await expect(page.getByText(messageOf(res)!)).toBeVisible()
      await expect(page.locator('.group-section .row')).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('list-failed.png'), fullPage: true })
      await page.getByRole('button', { name: '再試行' }).click()
      await expect.poll(() => titles(page.locator('body'))).toHaveLength(4)
      await expect(page.getByText('チケットを取得できませんでした')).toHaveCount(0)
    })
  }

  for (const [status, to] of [[403, '/403'], [404, '/404']] as const) {
    test(`${status}：再試行しても同じなら ${to} へ送る`, async ({ page }) => {
      const w = await mockBacklogWorld(page, { items: world() })
      const res = apiError(status, status === 403 ? 'forbidden' : 'not_found', status === 403 ? 'この操作を行う権限がありません' : 'プロジェクトが見つかりません')
      w.failNext('GET', LIST(), res)
      w.failNext('GET', LIST(), res)
      await openBacklog(page)
      await expect(page.getByText('チケットを取得できませんでした')).toBeVisible()
      await page.getByRole('button', { name: '再試行' }).click()
      await expect(page).toHaveURL(new RegExp(`${to}$`))
    })
  }
})

test.describe('キーボード', () => {
  test('j / k で行のリンクを上下に移り、端で止まる。Enter で詳細を開く', async ({ page }) => {
    await mockBacklogWorld(page, { items: world() })
    await openBacklog(page)
    await expect.poll(() => titles(page.locator('body'))).toHaveLength(4)
    const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '')
    await page.keyboard.press('k')
    await expect.poll(focused).toBe('いちの仕事')
    await page.keyboard.press('k')
    await expect.poll(focused).toBe('いちの仕事')
    for (let i = 0; i < 5; i++) await page.keyboard.press('j')
    await expect.poll(focused).toBe('よんの仕事')
    await page.keyboard.press('k')
    await expect.poll(focused).toBe('さんの仕事')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/p\/demo\/tickets\/3$/)
  })

  test('c で新規チケットを開く。入力欄の中・修飾キー付き・作れない人では開かない', async ({ page }) => {
    await mockBacklogWorld(page, { items: world() })
    await openBacklog(page)
    const modal = page.getByRole('dialog')
    await page.getByLabel('バックログを検索').press('c')
    await expect(page.getByLabel('バックログを検索')).toHaveValue('c')
    await expect(modal).toHaveCount(0)
    await page.locator('h1').click()
    await page.keyboard.press('Control+c')
    await expect(modal).toHaveCount(0)
    await page.keyboard.press('c')
    await expect(modal).toBeVisible()
    // モーダルの間は j/k で背後へフォーカスを移さない
    await page.keyboard.press('Escape')
  })

  test('作れない人は c を押しても新規チケットを開かない', async ({ page }) => {
    await mockBacklogWorld(page, { items: world(), permissions: VIEW_PERMS })
    await openBacklog(page)
    await expect.poll(() => titles(page.locator('body'))).toHaveLength(4)
    await page.keyboard.press('c')
    await page.waitForTimeout(200)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // 見るだけの人は並べ替えの掴みしろも持たない
    await expect(page.locator('.row[draggable="true"]')).toHaveCount(0)
  })
})

// 6端末と同じ幅（タッチの無い PC の窓を狭めたとき）。モバイル表示は MobileBacklogPage で、
// BacklogPage を使わない——分割の回帰はモバイルの spec では捕まらないので、ここで見る（#426 と同じ）
const DEVICE_NAMES = ['iPhone 17', 'iPhone 17 landscape', 'Pixel 10', 'Pixel 10 landscape', 'iPad Pro 11', 'iPad Pro 11 landscape'] as const

test('PC と6端末と同じ幅で開いても、ページは横にはみ出さない', async ({ page }, info) => {
  const long = '長い題名が狭い幅でも行を壊さないことを確かめるための日本語の題名'.repeat(3)
  await mockBacklogWorld(page, { items: [...world(), row(5, long, { assignee: me })] })
  for (const [name, size] of [['PC', { width: 1440, height: 900 }], ...DEVICE_NAMES.map((n) => [n, devices[n]!.viewport] as const)] as const) {
    await page.setViewportSize(size)
    await page.goto('/p/demo/backlog')
    await expect(page.getByRole('link', { name: long, exact: true })).toBeAttached()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(1)
    // 表が箱より広いときは、箱の中で横に送れる（5.4「合計が表示領域を超えたら横スクロールする」）。
    // 送れないまま切れていれば、右の列は見えない
    for (const box of await page.locator('.table-scroll').all()) {
      const [sw, cw, ox] = await box.evaluate((e) => [e.scrollWidth, e.clientWidth, getComputedStyle(e).overflowX] as const)
      if (sw > cw + 1) expect(['auto', 'scroll'], `${name} の表の箱`).toContain(ox)
    }
    await page.screenshot({ path: info.outputPath(`width-${name.replace(/ /g, '-')}.png`), fullPage: true })
  }
})
