import { expect, test, type Page } from '@playwright/test'
import {
  apiError, bar, fs, messageOf, MIN, mockTimelineWorld, notice, openTimeline, T, tk, VIEW_PERMS, type TimelineWorld,
} from './fixtures/timeline-world'

// タイムラインの依存を引く（GuiDesign.md 5.15「依存を引く」）と連鎖のずらし（「送り方と見え方」）の
// 境界値と準正常（pb-428）。分割（pb-431）で依存線・依存を引く・連鎖のずらしを composable へ移す前に固定する。
//
// ドラッグは端数の px で動かす（教訓：ちょうどの px で動かさない）。

const links = (w: TimelineWorld) => w.writes().filter((s) => s.path.endsWith('/links'))
const reschedules = (w: TimelineWorld) => w.writes().filter((s) => s.path.endsWith('/reschedule'))
const commits = (w: TimelineWorld) => reschedules(w).filter((s) => (s.body as { dry_run: boolean }).dry_run === false)

/** バーの x の割合 fx から、相手のバーの割合 tx へ引く（後半＝終了 F、前半＝開始 S） */
async function pull(page: Page, from: number, fx: number, to: number, tx: number, release = true) {
  const a = (await bar(page, from).boundingBox())!
  const b = (await bar(page, to).boundingBox())!
  await page.mouse.move(a.x + a.width * fx + 0.3, a.y + a.height / 2 + 0.4)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width * fx + 17.6, a.y + a.height / 2 + 19.2, { steps: 3 })
  await page.mouse.move(b.x + b.width * tx + 0.7, b.y + b.height / 2 + 0.2, { steps: 5 })
  if (release) await page.mouse.up()
}

/** 終了の端を dx px（端数あり）動かす */
async function dragEnd(page: Page, seq: number, dx: number) {
  const h = (await bar(page, seq).locator('.hE').boundingBox())!
  await page.mouse.move(h.x + h.width / 2 + 0.2, h.y + h.height / 2 + 0.3)
  await page.mouse.down()
  await page.mouse.move(h.x + h.width / 2 + dx, h.y + h.height / 2 + 0.6, { steps: 6 })
  await page.mouse.up()
}

/** 10:00〜13:00 のバーがすべて画面に入る見方（段階「時」、左端 9:30） */
const VIEW_ALL = `?zoom=hour&at=${T(9, 30)}`

test.describe('依存を引く', () => {
  const items = () => [tk(410, 301, '吹奏楽部', T(10), T(10, 40)), tk(412, 301, '演劇部', T(11, 30), T(12, 20)), tk(421, 302, 'クイズ大会', T(12, 30), T(13))]

  test('輪になる向き・同じ依存・自分自身には引けず、送らない。引ける向きは送る', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: items(), links: [fs(410, 412)] })
    await openTimeline(page, VIEW_ALL)
    const tag = page.locator('.tl-deptag')
    // 412 の後半から 410 の前半へ：FS 412 → 410 は 410 → 412 と輪になる
    await pull(page, 412, 0.8, 410, 0.2, false)
    await expect(tag).toHaveText('依存が輪になるため引けません')
    await expect(tag).toHaveClass(/ng/)
    await page.mouse.up()
    // 410 → 412 の FS はすでにある
    await pull(page, 410, 0.8, 412, 0.2, false)
    await expect(tag).toHaveText('同じ依存がすでにあります')
    await page.mouse.up()
    await page.waitForTimeout(200)
    expect(links(w)).toEqual([])
    // 陽性対照：412 → 421 の FS は送る
    await pull(page, 412, 0.8, 421, 0.2)
    await expect.poll(() => links(w).length).toBe(1)
    expect(links(w)[0]).toMatchObject({ path: '/api/v1/projects/fes/tickets/412/links', body: { target_seq: 421, link_type: 'FS', lag_days: 0, lag_seconds: 0 } })
  })

  for (const [label, res] of [
    ['422', apiError(422, 'validation_failed', '依存が輪になります')],
    ['403', apiError(403, 'forbidden', 'この操作を行う権限がありません')],
    ['500', apiError(500, 'internal_error', 'サーバでエラーが発生しました')],
    ['通信断', 'abort'],
  ] as const) {
    test(`作成の ${label}：通知の行に理由を出し、試算もしない`, async ({ page }, info) => {
      const w = await mockTimelineWorld(page, { items: items() })
      await openTimeline(page, VIEW_ALL)
      w.failNext('POST', /\/links$/, res)
      await pull(page, 412, 0.8, 421, 0.2)
      await expect.poll(() => links(w).length).toBe(1)
      await expect(notice(page)).toHaveClass(/fail/)
      if (res !== 'abort') await expect(notice(page)).toContainText(messageOf(res)!)
      else await expect(notice(page)).not.toBeEmpty()
      await expect(page.locator('.ghost')).toHaveCount(0)
      expect(reschedules(w)).toEqual([])
      await page.screenshot({ path: info.outputPath('link-failed.png') })
    })
  }

  test('見るだけの人は依存を引けず、端の取っ手も出ない。押すと詳細を開く', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: items(), permissions: VIEW_PERMS })
    await openTimeline(page, VIEW_ALL)
    await expect(bar(page, 421)).toBeInViewport()
    await expect(page.locator('.bar .hE, .bar .hS')).toHaveCount(0)
    await pull(page, 412, 0.8, 421, 0.2)
    await expect(page.locator('.tl-deptag')).toHaveCount(0)
    expect(w.writes()).toEqual([])
    // 押しただけ（3px 未満）なら詳細を開く
    const b = (await bar(page, 412).boundingBox())!
    await page.mouse.click(b.x + b.width / 2 + 0.4, b.y + b.height / 2 + 0.2)
    await expect(page.locator('.tl-detail')).toHaveCount(1)
  })

  test('引いている間の定期取得は保留し、離してから他の人の変更を当てる', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: items() })
    await openTimeline(page, VIEW_ALL)
    await expect(bar(page, 410)).toBeInViewport()
    const x0 = (await bar(page, 421).boundingBox())!.x
    await pull(page, 410, 0.8, 412, 0.5, false)
    // 1段目：引けている（札が出ている）
    await expect(page.locator('.tl-deptag')).toBeVisible()
    w.others((x) => { const t = x.items.find((i) => i.seq === 421)!; t.start_at! += 30 * MIN; t.due_at! += 30 * MIN; t.version++ })
    const before = w.lists().length
    await page.clock.runFor(5200)
    await expect.poll(() => w.lists().length).toBeGreaterThan(before)
    // 保留中は動かない
    expect(Math.abs((await bar(page, 421).boundingBox())!.x - x0)).toBeLessThan(1)
    await page.mouse.move(10, 10)
    await page.mouse.up()
    await expect.poll(async () => (await bar(page, 421).boundingBox())!.x - x0).toBeGreaterThan(10)
  })
})

test.describe('連鎖のずらし', () => {
  /** 同じ行に 10分ずつ FS でつないだ n 件。いまより後に置く */
  function chain(n: number) {
    const items = Array.from({ length: n }, (_, i) => tk(800 + i, 301, `段${i + 1}`, T(12) + i * 10 * MIN, T(12) + (i + 1) * 10 * MIN - MIN))
    const ls = items.slice(1).map((t, i) => fs(800 + i, t.seq))
    return { items, links: ls }
  }

  test('12段の連鎖：試算で後ろの11件の影を出し、確定で12件を動かす。送る時刻は吸着の単位に乗る', async ({ page }, info) => {
    const c = chain(12)
    const w = await mockTimelineWorld(page, { ...c })
    await openTimeline(page, `?at=${T(11, 55)}`)
    await dragEnd(page, 800, 37.3)
    await expect.poll(() => reschedules(w).length).toBe(1)
    const trial = reschedules(w)[0]!.body as { dry_run: boolean; due_at: number; op: string }
    expect(trial).toMatchObject({ op: 'move', on_block: 'reject', dry_run: true })
    expect(trial.due_at % (w.settings.timeline_snap_seconds * 1000)).toBe(0)
    expect(trial.due_at).toBeGreaterThan(c.items[0]!.due_at!)
    await expect(notice(page)).toContainText('後ろの11件が動きます')
    await expect(page.locator('.ghost')).toHaveCount(12)
    await page.screenshot({ path: info.outputPath('chain-trial.png') })
    await notice(page).getByRole('button', { name: '確定' }).click()
    await expect(notice(page)).toContainText('確定しました（12件を動かしました）')
    const commit = commits(w)[0]!
    // きっかけ以外の11件の版を expect に載せる
    expect((commit.body as { expect: unknown[] }).expect).toHaveLength(11)
    expect(commit.ifMatch).toBe('"1"')
    await expect(page.locator('.ghost')).toHaveCount(0)
  })

  test('FS で接したバーでも、先行の終了の取っ手を掴める（継ぎ目の ◆ に当たって作成を始めない）', async ({ page }) => {
    // 隙間なく接した FS（5.15「FS（同じ行で接している）」＝継ぎ目に ◆）
    const items = [tk(820, 301, '前', T(12), T(12, 20)), tk(821, 301, '後', T(12, 20), T(12, 40))]
    const w = await mockTimelineWorld(page, { items, links: [fs(820, 821)] })
    await openTimeline(page, `?at=${T(11, 55)}`)
    await expect(page.locator('.fs.j')).toHaveCount(1)
    await dragEnd(page, 820, 37.3)
    await page.waitForTimeout(300)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(reschedules(w)).toHaveLength(1)
  })

  test('FS で接した先行の終了にアンカーがあれば、継ぎ目の ◆ を押しても何も始めない（作成にも落とさない）', async ({ page }) => {
    // アンカーの付いた端には取っ手を出さない（5.15「アンカー」）。◆ の下は空いた所ではない
    const items = [tk(820, 301, '前', T(12), T(12, 20), { due_pinned: true }), tk(821, 301, '後', T(12, 20), T(12, 40))]
    const w = await mockTimelineWorld(page, { items, links: [fs(820, 821)] })
    await openTimeline(page, `?at=${T(11, 55)}`)
    await expect(bar(page, 820).locator('.hE')).toHaveCount(0)
    const j = (await page.locator('.fs.j').boundingBox())!
    await page.mouse.move(j.x + j.width / 2, j.y + j.height / 2)
    await page.mouse.down()
    await page.mouse.move(j.x + j.width / 2 + 40, j.y + j.height / 2, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(reschedules(w)).toHaveLength(0)
  })

  test('終了の端を開始より前まで引いても、開始＋1秒で止める', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: [tk(810, 301, '短い', T(12), T(12, 10))] })
    await openTimeline(page, `?at=${T(11, 55)}`)
    await dragEnd(page, 810, -400.7)
    await expect.poll(() => reschedules(w).length).toBe(1)
    expect((reschedules(w)[0]!.body as { due_at: number }).due_at).toBe(T(12) + 1000)
  })

  test('吸着の単位が1秒なら、送る時刻は秒の単位', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: [tk(811, 301, '秒で', T(12), T(12, 10))], snap: 1 })
    await openTimeline(page, `?zoom=sec&at=${T(12, 9) + 50_000}`)
    await dragEnd(page, 811, 23.3)
    await expect.poll(() => reschedules(w).length).toBe(1)
    const due = (reschedules(w)[0]!.body as { due_at: number }).due_at
    expect(due % 1000).toBe(0)
    expect(due % MIN).not.toBe(0)
  })

  for (const [label, what] of [
    ['後続の版が変わった（stale_plan）', (x: TimelineWorld) => { x.items.find((i) => i.seq === 803)!.version++ }],
    ['きっかけの版が変わった（If-Match）', (x: TimelineWorld) => { x.items.find((i) => i.seq === 800)!.version++ }],
  ] as const) {
    test(`確定の 409：${label}。取り直して試算し直し、もう一度確認を求める`, async ({ page }) => {
      const c = chain(5)
      const w = await mockTimelineWorld(page, { ...c })
      await openTimeline(page, `?at=${T(11, 55)}`)
      await dragEnd(page, 800, 37.3)
      await expect(notice(page)).toContainText('後ろの4件が動きます')
      w.others(what)
      await notice(page).getByRole('button', { name: '確定' }).click()
      await expect(notice(page)).toContainText('他の人の変更を受けて試算し直しました')
      await expect(page.locator('.ghost')).toHaveCount(5)
      const firstCommit = commits(w).length
      expect(firstCommit).toBe(1)
      // 2回目の確定は新しい版で送り、通る
      await notice(page).getByRole('button', { name: '確定' }).click()
      await expect(notice(page)).toContainText('確定しました（5件を動かしました）')
      expect(commits(w)).toHaveLength(2)
      const v = w.items.find((i) => i.seq === 800)!
      expect(commits(w)[1]!.ifMatch).toBe(`"${v.version - 1}"`)
    })
  }

  for (const [label, res] of [
    ['403', apiError(403, 'forbidden', 'この操作を行う権限がありません')],
    ['422', apiError(422, 'validation_failed', 'アンカーは動かせません')],
    ['500', apiError(500, 'internal_error', 'サーバでエラーが発生しました')],
    ['通信断', 'abort'],
  ] as const) {
    test(`確定の ${label}：理由を出し、影を消してバーを元の位置に戻す`, async ({ page }) => {
      const c = chain(3)
      const w = await mockTimelineWorld(page, { ...c })
      await openTimeline(page, `?at=${T(11, 55)}`)
      const box0 = (await bar(page, 802).boundingBox())!
      await dragEnd(page, 800, 37.3)
      await expect(page.locator('.ghost')).toHaveCount(3)
      w.failNext('POST', /\/reschedule$/, res)
      await notice(page).getByRole('button', { name: '確定' }).click()
      await expect(notice(page)).toHaveClass(/fail/)
      if (res !== 'abort') await expect(notice(page)).toContainText(messageOf(res)!)
      await expect(page.locator('.ghost')).toHaveCount(0)
      expect(Math.abs((await bar(page, 802).boundingBox())!.x - box0.x)).toBeLessThan(1)
      expect(w.items.find((i) => i.seq === 802)!.version).toBe(1)
    })
  }

  test('試算の失敗：理由を出し、影を出さない', async ({ page }) => {
    const w = await mockTimelineWorld(page, { ...chain(3) })
    await openTimeline(page, `?at=${T(11, 55)}`)
    w.failNext('POST', /\/reschedule$/, apiError(500, 'internal_error', 'サーバでエラーが発生しました'))
    await dragEnd(page, 800, 37.3)
    await expect(notice(page)).toContainText('サーバでエラーが発生しました')
    await expect(page.locator('.ghost')).toHaveCount(0)
    expect(commits(w)).toEqual([])
  })

  test('キーボード：Esc で試算を捨てて送らず、Enter で確定する', async ({ page }) => {
    const w = await mockTimelineWorld(page, { ...chain(3) })
    await openTimeline(page, `?at=${T(11, 55)}`)
    await dragEnd(page, 800, 37.3)
    await expect(page.locator('.ghost')).toHaveCount(3)
    await page.keyboard.press('Escape')
    await expect(page.locator('.ghost')).toHaveCount(0)
    expect(commits(w)).toEqual([])
    await dragEnd(page, 800, 37.3)
    await expect(page.locator('.ghost')).toHaveCount(3)
    await page.keyboard.press('Enter')
    await expect(notice(page)).toContainText('確定しました（3件を動かしました）')
    expect(commits(w)).toHaveLength(1)
  })

  test('確定の応答を待つ間は、Enter を重ねても二重に送らない', async ({ page }) => {
    const w = await mockTimelineWorld(page, { ...chain(3) })
    await openTimeline(page, `?at=${T(11, 55)}`)
    await dragEnd(page, 800, 37.3)
    await expect(page.locator('.ghost')).toHaveCount(3)
    const release = w.hold('POST', /\/reschedule$/)
    await page.keyboard.press('Enter')
    await expect.poll(() => commits(w).length).toBe(1)
    await page.keyboard.press('Enter')
    await notice(page).getByRole('button', { name: '確定' }).click({ force: true }).catch(() => undefined)
    release()
    await expect(notice(page)).toContainText('確定しました（3件を動かしました）')
    expect(commits(w)).toHaveLength(1)
  })
})
