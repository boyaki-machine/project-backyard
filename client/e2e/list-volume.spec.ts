import { expect, test, type Locator, type Page } from '@playwright/test'

import { mockBacklogWorld, openBacklog, row, rowOf, SPRINT_PERMS } from './fixtures/backlog-world'
import { mockWorld, openDetail, pane, tk, type Link } from './fixtures/ticket-detail-world'
import { mockTimelineWorld, T, tk as tlTicket } from './fixtures/timeline-world'

/**
 * 件数と長さの限界（`Testing.md` 6.3「境界値・限界値」）。API はモックする——大量の件数を API から流し込むと
 * レート制限で止まる（6.3 の表）。件数の上限そのもの（200 件で切る・頁の境目）は `list-boundaries.spec.ts` が実サーバで見る。
 *
 * - 大量：1,000 件のプロジェクトでバックログとタイムラインを開き、操作が**目安の秒数**で返る
 * - 深い階層：8段の親子でも、字下げは `MAX_DEPTH`（5段）で止まり、題名の列が潰れない。開閉できる
 * - 長い値：タグ名・担当者名・プロジェクト名・スプリント名を上限の長さにしても、隣の列を潰さず頁が横に溢れない
 * - 多数の関連：依存 50 本・タグ 20 個のチケットでも、詳細とバックログの行がはみ出さない
 *
 * ガントの大量（2,000 行）は `gantt.spec.ts` が見ている。
 */

/**
 * 目安の秒数。**手元の Chrome（ヘッドレス、Vite の開発サーバ）で測った値の約3倍**に置く。超えたら遅くなったと読む。
 * 測った値（2026-12、3回）：開く 0.9〜1.05 秒・絞り込み 0.58〜0.6 秒・タイムライン 1.29〜1.41 秒
 */
const BUDGET = {
  /** バックログを開いて、先頭 200 行が出るまで */
  backlogOpen: 3_000,
  /** 検索語を入れてから、結果の行に絞られるまで */
  backlogFilter: 1_800,
  /** タイムラインを開いて、1,000 本の帯が描かれるまで */
  timelineOpen: 4_500,
}

/** 上限の長さ（`ApiDesign.md` 9.11 タグ 30・4.5 表示名 60・5.3 プロジェクト名 100・9.12 スプリント名 50） */
const MAX = { tag: 30, displayName: 60, projectName: 100, sprintName: 50 }

const long = (n: number, unit = '長い名前の') => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)

/** 頁が横に溢れていない */
async function noPageOverflow(page: Page): Promise<void> {
  const { doc, vw } = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }))
  expect(doc).toBeLessThanOrEqual(vw + 1)
}

/** 要素が親（`ancestor`）の矩形からはみ出していない */
async function inside(el: Locator, ancestor: string): Promise<boolean> {
  return el.evaluate((e, sel) => {
    const p = e.closest(sel)!.getBoundingClientRect()
    const r = e.getBoundingClientRect()
    return r.left >= p.left - 1 && r.right <= p.right + 1
  }, ancestor)
}

// ── 大量 ───────────────────────────────────────────────────────

test.describe('1,000 件', () => {
  const thousand = () => Array.from({ length: 1000 }, (_, i) => row(i + 1, `大量の仕事 ${String(i + 1).padStart(4, '0')}`))

  test(`バックログ：開いて先頭 200 行が ${BUDGET.backlogOpen}ms 以内に出て、絞り込みは ${BUDGET.backlogFilter}ms 以内、行を D&D で動かせる`, async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: thousand() })
    await page.setViewportSize({ width: 1440, height: 900 })
    const t0 = Date.now()
    await page.goto('/p/demo/backlog')
    await expect(page.locator('.row .title-text')).toHaveCount(200, { timeout: BUDGET.backlogOpen })
    const opened = Date.now() - t0
    await expect(page.getByText('全1,000件中200件を表示しています')).toBeVisible()

    // 末尾までスクロールできる
    await rowOf(page, '大量の仕事 0200').scrollIntoViewIfNeeded()
    await expect(rowOf(page, '大量の仕事 0200')).toBeInViewport()

    const t1 = Date.now()
    await page.getByRole('searchbox', { name: 'バックログを検索' }).fill('大量の仕事 0777')
    await expect(page.locator('.row .title-text')).toHaveText(['大量の仕事 0777'], { timeout: BUDGET.backlogFilter })
    const filtered = Date.now() - t1
    test.info().annotations.push({ type: 'ms', description: `開く ${opened} / 絞り込み ${filtered}` })

    // 絞り込みを外して、先頭の行を2行目の下へ落とす（本物のドラッグ。dnd は backlog-drag-bounds と同じ）
    await page.getByRole('searchbox', { name: 'バックログを検索' }).fill('')
    await expect(page.locator('.row .title-text')).toHaveCount(200)
    const target = rowOf(page, '大量の仕事 0002')
    const box = (await target.boundingBox())!
    await rowOf(page, '大量の仕事 0001').dragTo(target, { targetPosition: { x: box.width * 0.41, y: box.height * 0.8 } })
    await expect.poll(() => w.writes().filter((s) => s.path.endsWith('/tickets/1/move')).length).toBe(1)
  })

  test(`タイムライン：1,000 本の帯が ${BUDGET.timelineOpen}ms 以内に描かれ、横に送れる`, async ({ page }) => {
    // 10 のエピックに 100 本ずつ、9時から30分ずつずらして並べる
    const items = Array.from({ length: 1000 }, (_, i) => tlTicket(1000 + i, 301 + (i % 10), `出し物 ${i + 1}`, T(9 + Math.floor((i % 100) / 10), (i % 2) * 30), T(9 + Math.floor((i % 100) / 10), (i % 2) * 30 + 25)))
    const epics = Array.from({ length: 10 }, (_, i) => ({ seq: 301 + i, title: `会場 ${i + 1}` }))
    await mockTimelineWorld(page, { items, epics })
    await page.setViewportSize({ width: 1600, height: 800 })
    const t0 = Date.now()
    await page.goto('/p/fes/timeline')
    await expect(page.locator('.bar')).toHaveCount(1000, { timeout: BUDGET.timelineOpen })
    test.info().annotations.push({ type: 'ms', description: `開く ${Date.now() - t0}` })
    await noPageOverflow(page)
    const sc = page.locator('.tl-scroller')
    const before = await sc.evaluate((e) => e.scrollLeft)
    await sc.evaluate((e) => e.scrollBy({ left: 400 }))
    await expect.poll(() => sc.evaluate((e) => e.scrollLeft)).toBeGreaterThan(before)
  })
})

// ── 深い階層 ───────────────────────────────────────────────────

test('8段の親子：字下げは5段で止まり、題名の列が潰れず、開閉できる', async ({ page }) => {
  const items = Array.from({ length: 8 }, (_, i) => row(i + 1, `${i + 1}段目の仕事`, { parent_seq: i === 0 ? null : i, type: i === 0 ? 'story' : 'task' }))
  await mockBacklogWorld(page, { items })
  await openBacklog(page)
  const indents = await Promise.all(items.map((r) => rowOf(page, r.title).locator('.title-line').evaluate((e) => parseFloat(getComputedStyle(e).paddingLeft))))
  // 段ごとに 20px ずつ増え、6段目から先は5段目と同じ
  expect(indents).toEqual([0, 20, 40, 60, 80, 100, 100, 100])
  for (const r of items) {
    const title = rowOf(page, r.title).locator('.title-text')
    expect((await title.boundingBox())!.width, r.title).toBeGreaterThan(60)
  }
  await noPageOverflow(page)
  await page.screenshot({ path: test.info().outputPath('deep-tree.png'), fullPage: true })

  // 3段目を畳むと4段目から下が消え、開くと戻る
  await page.getByRole('button', { name: '3段目の仕事 の配下を開閉する' }).click()
  await expect(rowOf(page, '4段目の仕事')).toHaveCount(0)
  await expect(rowOf(page, '8段目の仕事')).toHaveCount(0)
  await page.getByRole('button', { name: '3段目の仕事 の配下を開閉する' }).click()
  await expect(rowOf(page, '8段目の仕事')).toBeVisible()
})

// ── 長い値 ─────────────────────────────────────────────────────

test('上限の長さのタグ名・担当者名・プロジェクト名・スプリント名でも、隣の列を潰さず頁が溢れない', async ({ page }) => {
  const tags = [{ id: 't1', name: long(MAX.tag, 'タグ') }, { id: 't2', name: long(MAX.tag, 'TAG') }]
  const assignee = { id: '01K0000000000000000000000Z', kind: 'user', display_name: long(MAX.displayName, '担当者') }
  const items = [
    row(1, '長い値を持つ仕事', { tags, assignee, staged: true }),
    row(2, '短い仕事'),
  ]
  await mockBacklogWorld(page, {
    items, name: long(MAX.projectName, '長いプロジェクト名'), permissions: SPRINT_PERMS,
    tags: tags.map((t) => ({ ...t, color: null })),
    sprints: [{ id: '01KSPRINT0000000000000001', name: long(MAX.sprintName, 'スプリント'), goal: null, start_at: null, end_at: null, all_day: true, status: 'active', ticket_count: 1, closed_count: 0 }],
  })
  for (const width of [1440, 1024]) {
    await openBacklog(page, '', width)
    const r = rowOf(page, '長い値を持つ仕事')
    await expect(r).toBeVisible()
    // 題名は読める幅を保つ（タグと担当者に押し潰されない）
    expect((await r.locator('.title-text').boundingBox())!.width, `${width}px の題名`).toBeGreaterThan(80)
    // 行の中身は行からはみ出さない
    for (const sel of ['.title-text', '.tag', '.assignee']) {
      const el = r.locator(sel).first()
      if ((await el.count()) === 0) continue
      expect(await inside(el, '.row'), `${width}px の ${sel}`).toBe(true)
    }
    // スプリント名は段の見出しの中に収まる
    const sprint = page.locator('.sprint-name')
    await expect(sprint).toBeVisible()
    expect(await inside(sprint, '.group-section')).toBe(true)
    await noPageOverflow(page)
    await page.screenshot({ path: test.info().outputPath(`long-values-${width}.png`), fullPage: true })
  }
})

test('上限の長さのスプリント名でも、段の名前（オンステージ）は切られない', async ({ page }) => {
  await mockBacklogWorld(page, {
    items: [row(1, '段の仕事', { staged: true })], permissions: SPRINT_PERMS,
    sprints: [{ id: '01KSPRINT0000000000000001', name: long(MAX.sprintName, 'スプリント'), goal: null, start_at: null, end_at: null, all_day: true, status: 'active', ticket_count: 1, closed_count: 0 }],
  })
  for (const width of [1440, 1024, 450]) {
    await openBacklog(page, '', width)
    const label = page.locator('.group-section').first().locator('.section-name')
    await expect(label).toHaveText('オンステージ')
    // 文字が箱からはみ出して … で切られていない。**小数のまま比べる**——scrollWidth は整数に
    // 丸まり、1px 未満の縮み（それでも … は付く）を見逃す
    const cut = await label.evaluate((e) => {
      const r = document.createRange()
      r.selectNodeContents(e)
      return r.getBoundingClientRect().width - e.getBoundingClientRect().width
    })
    expect(cut, `${width}px で段の名前が切られた`).toBeLessThanOrEqual(0.01)
  }
})

// ── 多数の関連 ─────────────────────────────────────────────────

test('依存 50 本のチケット：詳細の関連の区画がはみ出さず、全部が出る', async ({ page }) => {
  const tickets = [tk(900, '依存の多い仕事'), ...Array.from({ length: 50 }, (_, i) => tk(901 + i, `相手 ${i + 1}`))]
  const links: Link[] = Array.from({ length: 50 }, (_, i) => ({ id: `01KLNK${String(i).padStart(20, '0')}`, source: i % 2 === 0 ? 900 : 901 + i, target: i % 2 === 0 ? 901 + i : 900, link_type: i % 3 === 0 ? 'relates' : 'FS', lag_days: 0, lag_seconds: 0 }))
  await mockWorld(page, { tickets, links })
  for (const width of [1440, 1024]) {
    await openDetail(page, 900, '依存の多い仕事', width)
    const p = pane(page)
    const rel = p.locator('section.block', { has: page.getByRole('heading', { name: '関連チケット' }) })
    await expect(rel).toBeVisible()
    // 種類と向きごとに並ぶ（GuiDesign.md 5.5）。区画の中の相手の ID を数え、50 本がそろって出ていることを見る
    await expect.poll(async () => new Set((await rel.innerText()).match(/demo-9\d\d/g) ?? []).size).toBe(50)
    const overflow = await p.evaluate((e) => e.scrollWidth - e.clientWidth)
    expect(overflow, `${width}px で詳細が横に溢れた`).toBeLessThanOrEqual(1)
    await noPageOverflow(page)
    await page.screenshot({ path: test.info().outputPath(`many-links-${width}.png`), fullPage: true })
  }
})

test('タグ 20 個のチケット：バックログの行と詳細がはみ出さない', async ({ page }) => {
  const tags = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `タグ${i + 1}` }))
  await mockBacklogWorld(page, { items: [row(1, 'タグの多い仕事', { tags }), row(2, '隣の仕事')], tags: tags.map((t) => ({ ...t, color: null })) })
  await openBacklog(page, '', 1440)
  const r = rowOf(page, 'タグの多い仕事')
  expect((await r.locator('.title-text').boundingBox())!.width).toBeGreaterThan(80)
  for (const t of await r.locator('.tag').all()) {
    if (!(await t.isVisible())) continue
    expect(await inside(t, '.row')).toBe(true)
  }
  await noPageOverflow(page)
  await r.getByRole('link', { name: 'タグの多い仕事' }).click()
  const p = pane(page)
  await expect(p.locator('.title-view')).toHaveText('タグの多い仕事')
  expect(await p.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('many-tags.png'), fullPage: true })
})
