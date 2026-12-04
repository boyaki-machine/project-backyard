import { devices, expect, test, type Page } from '@playwright/test'

import { apiError, jp, mockWorld, openDetail, pane, tk, type Link, type Tk } from './fixtures/ticket-detail-world'

/**
 * チケット詳細（PC）の画面遷移と、その他の切り口（GuiDesign.md 5.5・9.1。pb-426）。
 *
 * **分割（pb-429）の前の振る舞いを固定する。** 多段の遷移（一覧 → 詳細 → 関連 → 子 → 戻る）、
 * URL の直打ち、別のチケットへ切り替えたときに書きかけが残らないこと、キーボードだけの操作、
 * ダークテーマ、長い多バイトの題名を見る。API はすべてモック（`fixtures/ticket-detail-world.ts`）。
 */

const section = (page: Page, heading: string | RegExp) =>
  pane(page).locator('section.block', { has: page.getByRole('heading', { name: heading }) })

/** 60件の一覧。640 は 650 と関連し、650 の子が 655 */
function many(): Tk[] {
  return Array.from({ length: 60 }, (_, i) => {
    const seq = 601 + i
    return tk(seq, `一覧の${seq}番の仕事`, seq === 655 ? { parent_seq: 650 } : {})
  })
}
const manyLinks = [{ id: '01KLNKREL00000000000000001', source: 640, target: 650, link_type: 'relates', lag_days: 0, lag_seconds: 0 }]

/** 一覧の行を縦に送っている要素の scrollTop（行から上へ辿って最初にスクロールできる要素） */
async function listScroll(page: Page): Promise<number> {
  return page.locator('tr.row').first().evaluate((row) => {
    for (let e: HTMLElement | null = row.parentElement; e; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY
      if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e.scrollTop
    }
    return document.scrollingElement?.scrollTop ?? 0
  })
}

const rowTitle = (page: Page, seq: number) => page.locator('tr.row a.title', { hasText: `一覧の${seq}番の仕事` })

test('一覧 → 詳細 → 関連 → 子 → 戻る2回で、元の詳細と一覧の位置に戻り、もう1回で詳細が閉じる', async ({ page }) => {
  await mockWorld(page, { tickets: many(), links: manyLinks })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/p/demo/backlog')
  await rowTitle(page, 640).scrollIntoViewIfNeeded()
  const before = await listScroll(page)
  expect(before).toBeGreaterThan(0)

  await rowTitle(page, 640).click()
  await expect(page).toHaveURL(/\/p\/demo\/tickets\/640$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の640番の仕事')

  await section(page, '関連チケット').locator('a.rel-main', { hasText: 'demo-650' }).click()
  await expect(page).toHaveURL(/\/p\/demo\/tickets\/650$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の650番の仕事')

  await section(page, /^子チケット/).locator('a.child', { hasText: 'demo-655' }).click()
  await expect(page).toHaveURL(/\/p\/demo\/tickets\/655$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の655番の仕事')
  // 子の詳細は親を示す
  await expect(pane(page).getByRole('link', { name: '親チケット demo-650 を開く' })).toBeVisible()

  await page.goBack()
  await expect(page).toHaveURL(/\/p\/demo\/tickets\/650$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の650番の仕事')
  await page.goBack()
  await expect(page).toHaveURL(/\/p\/demo\/tickets\/640$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の640番の仕事')
  // 一覧は作り直されず、見ていた位置のまま
  expect(Math.abs((await listScroll(page)) - before)).toBeLessThanOrEqual(2)

  await page.goBack()
  await expect(page).toHaveURL(/\/p\/demo\/backlog$/)
  await expect(pane(page)).toHaveCount(0)
  expect(Math.abs((await listScroll(page)) - before)).toBeLessThanOrEqual(2)
})

test('URL の直打ち：あるチケットは一覧と詳細を開き、無いチケットは理由を出す', async ({ page }) => {
  const w = await mockWorld(page, { tickets: many(), links: manyLinks })
  await openDetail(page, 650, '一覧の650番の仕事')
  await expect(page.getByRole('heading', { level: 1, name: 'バックログ' })).toBeVisible()
  await expect(section(page, /^子チケット/).locator('a.child')).toHaveCount(1)
  // 再読み込みしても同じ詳細
  await page.reload()
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の650番の仕事')

  await page.goto('/p/demo/tickets/999')
  await expect(pane(page).getByText('チケットを取得できませんでした')).toBeVisible()
  await expect(pane(page).getByText('チケットが見つかりません')).toBeVisible()
  expect(w.writes()).toHaveLength(0)
})

test('詳細の取得が失敗したら理由と再試行を出し、再試行で開く', async ({ page }) => {
  const w = await mockWorld(page, { tickets: many() })
  w.failNext('GET', /\/tickets\/620$/, { status: 500, raw: 'boom' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/p/demo/tickets/620')
  await expect(pane(page).getByText('サーバでエラーが発生しました（HTTP 500）')).toBeVisible()
  await pane(page).getByRole('button', { name: '再試行' }).click()
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の620番の仕事')
})

function switchWorld(): { tickets: Tk[]; links: Link[] } {
  const tickets = many()
  tickets.find((t) => t.seq === 640)!.dod = [{ id: '01KDOD00000000000000000001', body: '試験が通ること', is_satisfied: false }]
  return { tickets, links: [{ id: '01KLNKFS000000000000000001', source: 640, target: 650, link_type: 'FS', lag_days: 0, lag_seconds: 0 }] }
}

test('別のチケットへ切り替えると、本文とタイトルの編集は保存してから移り、移った先へ持ち越さない', async ({ page }) => {
  const w = await mockWorld(page, switchWorld())
  await openDetail(page, 640, '一覧の640番の仕事')
  const dod = section(page, '完了条件 (DoD)')

  // 本文の編集は、別の領域へ移るときに保存する（5.5「別の領域をクリック＝保存」）。移った先へは持ち越さない
  await dod.locator('button.dod-body').click()
  await dod.getByRole('textbox', { name: '完了条件の本文' }).fill('切り替えで保存される本文')
  await rowTitle(page, 642).click()
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の642番の仕事')
  await expect(pane(page).getByRole('textbox', { name: '完了条件の本文' })).toHaveCount(0)
  // タイトルも同じ。**保存の応答が先に届く順に揃える**——保存を止めた場面は下の spec で見る（pb-435 / pb-436）
  await pane(page).locator('.title-view').click()
  await pane(page).getByRole('textbox', { name: 'タイトル' }).fill('切り替えで保存される題名')
  const releaseLoad = w.hold('GET', /\/tickets\/643$/)
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/tickets/642'))
  await rowTitle(page, 643).click()
  await saved
  releaseLoad()
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の643番の仕事')
  await expect(pane(page).getByRole('textbox', { name: 'タイトル' })).toHaveCount(0)
  await expect.poll(() => w.writes().length).toBe(2)
  expect(w.writes().map((s) => [s.method, s.path, s.body])).toEqual([
    ['PATCH', '/api/v1/projects/demo/tickets/640/dod/01KDOD00000000000000000001', { body: '切り替えで保存される本文' }],
    ['PATCH', '/api/v1/projects/demo/tickets/642', { title: '切り替えで保存される題名' }],
  ])
})

// 保存が終わるまで移らないので、前のチケットの応答が切り替え先の詳細に入らない（pb-435 / pb-436）
test('保存を送っている間は前のチケットに留まり、終わってから移って、詳細は移った先になる', async ({ page }) => {
  const w = await mockWorld(page, switchWorld())
  await openDetail(page, 642, '一覧の642番の仕事')
  await pane(page).locator('.title-view').click()
  await pane(page).getByRole('textbox', { name: 'タイトル' }).fill('遅れて保存される題名')
  const releaseSave = w.hold('PATCH', /\/tickets\/642$/)
  await rowTitle(page, 643).click()
  await expect.poll(() => w.writes().length).toBe(1)
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(/\/tickets\/642$/)
  await expect(pane(page).locator('.detail-id')).toHaveText('demo-642')
  releaseSave()
  await expect(page).toHaveURL(/\/tickets\/643$/)
  await page.waitForTimeout(300)
  await expect(pane(page).locator('.detail-id')).toHaveText('demo-643', { timeout: 1000 })
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の643番の仕事')
  await expect(rowTitle(page, 642)).toHaveCount(0)
  await expect(page.locator('tr.row a.title', { hasText: '遅れて保存される題名' })).toHaveCount(1)
})

const CONFLICT = '他の人が先に更新しました。最新を読み込んでからやり直してください'

// 切り替えの際に保存が失敗したら、移らずに留まり、入れた値と理由を残す（GuiDesign.md 5.5。pb-436）
test('切り替えの際にタイトルの保存が失敗したら、移らずに下書きと理由を残し、Esc で戻せば移れる', async ({ page }) => {
  const w = await mockWorld(page, switchWorld())
  await openDetail(page, 642, '一覧の642番の仕事')
  await pane(page).locator('.title-view').click()
  const input = pane(page).getByRole('textbox', { name: 'タイトル' })
  await input.fill('失敗する題名')
  w.failNext('PATCH', /\/tickets\/642$/, apiError(409, 'conflict', CONFLICT))
  await rowTitle(page, 643).click()
  await expect(pane(page).getByText(CONFLICT)).toBeVisible()
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(/\/tickets\/642$/)
  await expect(pane(page).locator('.detail-id')).toHaveText('demo-642')
  await expect(input).toHaveValue('失敗する題名')

  // 取り消してから押し直すと移る。取り消しは送らない
  await input.press('Escape')
  await rowTitle(page, 643).click()
  await expect(page).toHaveURL(/\/tickets\/643$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の643番の仕事')
  await expect(pane(page).getByText(CONFLICT)).toHaveCount(0)
  expect(w.writes().map((x) => [x.method, x.path])).toEqual([['PATCH', '/api/v1/projects/demo/tickets/642']])
})

test('切り替えの際に完了条件の本文の保存が失敗したら、移らずに下書きを残し、押し直すと保存して移る', async ({ page }) => {
  const w = await mockWorld(page, switchWorld())
  await openDetail(page, 640, '一覧の640番の仕事')
  const dod = section(page, '完了条件 (DoD)')
  await dod.locator('button.dod-body').click()
  const body = dod.getByRole('textbox', { name: '完了条件の本文' })
  await body.fill('失敗してから通る本文')
  w.failNext('PATCH', /\/dod\//, apiError(409, 'conflict', CONFLICT))
  await rowTitle(page, 641).click()
  await expect(dod.getByText(CONFLICT)).toBeVisible()
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(/\/tickets\/640$/)
  await expect(body).toHaveValue('失敗してから通る本文')

  await rowTitle(page, 641).click()
  await expect(page).toHaveURL(/\/tickets\/641$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の641番の仕事')
  await expect(pane(page).getByText(CONFLICT)).toHaveCount(0)
  const path = '/api/v1/projects/demo/tickets/640/dod/01KDOD00000000000000000001'
  expect(w.writes().map((x) => [x.method, x.path, x.body])).toEqual([
    ['PATCH', path, { body: '失敗してから通る本文' }],
    ['PATCH', path, { body: '失敗してから通る本文' }],
  ])
})

test('移る前から出ていた失敗の文言では止めず、切り替え先へ移る', async ({ page }) => {
  const w = await mockWorld(page, switchWorld())
  await openDetail(page, 640, '一覧の640番の仕事')
  const dod = section(page, '完了条件 (DoD)')
  w.failNext('PATCH', /\/dod\//, apiError(409, 'conflict', CONFLICT))
  await dod.getByRole('checkbox', { name: '完了条件「試験が通ること」を満たした' }).check()
  await expect(dod.getByText(CONFLICT)).toBeVisible()

  await rowTitle(page, 641).click()
  await expect(page).toHaveURL(/\/tickets\/641$/)
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の641番の仕事')
  expect(w.writes()).toHaveLength(1)
})

// 追加欄の書きかけは、切り替えた先のチケットに持ち越さない（pb-433）
test('別のチケットへ切り替えると、完了条件の追加欄の書きかけは残らない', async ({ page }) => {
  const w = await mockWorld(page, switchWorld())
  await openDetail(page, 640, '一覧の640番の仕事')
  await section(page, '完了条件 (DoD)').getByRole('textbox', { name: '完了条件を追加' }).fill('書きかけの条件')
  await rowTitle(page, 641).click()
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の641番の仕事')
  expect(w.writes()).toHaveLength(0)
  await expect(section(page, '完了条件 (DoD)').getByRole('textbox', { name: '完了条件を追加' })).toHaveValue('', { timeout: 2000 })
})

// ずらしの編集は切り替えで閉じ、同じ関連を持つチケットへ戻っても開いていない（pb-433）
test('別のチケットへ切り替えて戻ると、ずらしの編集は閉じていて、何も送っていない', async ({ page }) => {
  const w = await mockWorld(page, switchWorld())
  await openDetail(page, 640, '一覧の640番の仕事')
  const rel = section(page, '関連チケット')
  await rel.locator('.rel-kind-edit').click()
  await rel.locator('.rel-lag-input').fill('9')
  await rowTitle(page, 641).click()
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の641番の仕事')
  await rowTitle(page, 640).click()
  await expect(pane(page).locator('.title-view')).toHaveText('一覧の640番の仕事')
  expect(w.writes()).toHaveLength(0)
  await expect(rel.locator('.rel-lag-input')).toHaveCount(0, { timeout: 2000 })
})

test('タイトルは上限ちょうどまで打て、上限＋1字は打てない。長い多バイトの題名でも見出しの段は1行のまま', async ({ page }) => {
  const w = await mockWorld(page, { tickets: many() })
  await openDetail(page, 620, '一覧の620番の仕事')
  const header = pane(page).locator('.detail-header')
  const height = (await header.boundingBox())!.height

  await pane(page).locator('.title-view').click()
  const input = pane(page).getByRole('textbox', { name: 'タイトル' })
  const max = Number(await input.getAttribute('data-max-chars'))
  expect(max).toBe(200)
  const long = jp(max)
  await input.fill(long)
  await input.pressSequentially('超')
  await expect(input).toHaveValue(long)
  await input.press('Enter')
  await expect(pane(page).locator('.title-view')).toHaveText(long)
  expect(w.writes()[0]!.body).toEqual({ title: long })

  for (const width of [1440, 1024, 800]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(async () => (await header.boundingBox())!.height).toBeCloseTo(height, 0)
    const over = await pane(page).evaluate((e) => e.scrollWidth - e.clientWidth)
    expect(over, `幅 ${width}`).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `幅 ${width}`).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath(`long-title-${width}.png`) })
  }
})

test('キーボードだけで完了条件を足し、チェックし、ずらしを直せる（GuiDesign.md 9.1）', async ({ page }) => {
  const w = await mockWorld(page, {
    tickets: many(),
    links: [{ id: '01KLNKFS000000000000000001', source: 640, target: 650, link_type: 'FS', lag_days: 0, lag_seconds: 0 }],
  })
  await openDetail(page, 640, '一覧の640番の仕事')
  const focused = () => page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null
    return e?.getAttribute('aria-label') ?? e?.textContent?.trim() ?? ''
  })
  /** Tab を押して、目当ての要素にフォーカスが来るまで進める（一覧の60行を越えて回る分だけ待つ） */
  const tabTo = async (label: string | RegExp) => {
    for (let i = 0; i < 800; i++) {
      const now = await focused()
      if (typeof label === 'string' ? now === label : label.test(now)) return
      await page.keyboard.press('Tab')
    }
    throw new Error(`Tab で ${label} に届かない`)
  }
  await pane(page).locator('.detail-id').click()

  await tabTo('完了条件を追加')
  await page.keyboard.type('鍵盤だけで足した条件')
  await page.keyboard.press('Enter')
  await expect(section(page, '完了条件 (DoD)').locator('.dod-row')).toHaveCount(1)

  // 足した後もフォーカスは追加欄に残る（pb-434）。チェックは欄より上なので、Tab でページを一周して届く
  await tabTo('完了条件「鍵盤だけで足した条件」を満たした')
  await page.keyboard.press('Space')
  await expect(section(page, '完了条件 (DoD)').locator('.dod-body.satisfied')).toHaveCount(1)

  await tabTo(/^FS 自先行/)
  await page.keyboard.press('Enter')
  // チップを Enter で押すと、日数の欄へフォーカスが移る（pb-434 の追記）
  await expect.poll(focused).toBe('ずらし（日）')
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('4')
  await page.keyboard.press('Enter')
  await expect(section(page, '関連チケット').locator('.rel-kind-edit')).toHaveText('FS 自先行 +4d')
  expect(w.writes().map((s) => s.body)).toEqual([
    { type: 'manual', body: '鍵盤だけで足した条件', is_satisfied: false },
    { is_satisfied: true },
    { lag_days: 4 },
  ])
})

// 送っている間も欄を disabled にしないので、フォーカスが外れない（pb-434）
test('完了条件を Enter で足した後も、追加欄にフォーカスが残り続けて打てる', async ({ page }) => {
  await mockWorld(page, { tickets: many() })
  await openDetail(page, 640, '一覧の640番の仕事')
  const input = section(page, '完了条件 (DoD)').getByRole('textbox', { name: '完了条件を追加' })
  await input.focus()
  await page.keyboard.type('一件目')
  await page.keyboard.press('Enter')
  await expect(section(page, '完了条件 (DoD)').locator('.dod-row')).toHaveCount(1)
  await expect(input).toBeFocused({ timeout: 2000 })
})

test('ダークテーマでも詳細の各区画を描き、はみ出さない', async ({ page }) => {
  const tickets = many()
  const t = tickets.find((x) => x.seq === 650)!
  t.dod = [{ id: '01KDOD00000000000000000001', body: '暗い背景でも読める', is_satisfied: true }]
  t.references = [{ id: '01KREFDOC10000000000000000', kind: 'doc', url: 'https://example.com/1', label: '参考', note: null, sort_order: 10, created_at: 0 }]
  await mockWorld(page, { theme: 'dark', tickets, links: manyLinks })
  await openDetail(page, 650, '一覧の650番の仕事')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  // 背景は暗く、文字は明るい（色の値は tokens.css が正本なので明るさだけ比べる）
  // **計算値は rgb() とは限らない**（oklch() などで返る）ので、canvas に塗って画素で読む
  const { bg, fg } = await pane(page).evaluate((e) => {
    const ctx = document.createElement('canvas').getContext('2d')!
    const lum = (c: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    let el: Element | null = e
    let bg = 'rgba(0, 0, 0, 0)'
    while (el && /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) { bg = getComputedStyle(el).backgroundColor; el = el.parentElement }
    return { bg: lum(bg), fg: lum(getComputedStyle(e.querySelector('.title-view')!).color) }
  })
  expect(bg).toBeLessThan(80)
  expect(fg).toBeGreaterThan(150)
  for (const name of ['完了条件 (DoD)', '参考リンク', '関連チケット']) await expect(section(page, name)).toBeVisible()
  expect(await pane(page).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('dark.png'), fullPage: true })
})

/**
 * 6端末と同じ幅（タッチの無い端末で窓を狭めたとき）でも、詳細ははみ出さない。
 * **モバイル表示は別の部品（`MobileTicketDetail`）**で、タッチの端末にはこちらが出ない。
 * ここで見るのは `TicketDetailPane` を狭い幅で使ったときである（GuiDesign.md 2.6「768px 未満は破綻しない」）。
 * 幅は `playwright.config.ts` と同じ端末の定義から読む。
 */
const DEVICE_NAMES = ['iPhone 17', 'iPhone 17 landscape', 'Pixel 10', 'Pixel 10 landscape', 'iPad Pro 11', 'iPad Pro 11 landscape'] as const

test('6端末と同じ幅で開いても、詳細の各区画は横にはみ出さない', async ({ page }) => {
  const tickets = many()
  const t = tickets.find((x) => x.seq === 650)!
  t.title = jp(200)
  t.dod = Array.from({ length: 5 }, (_, i) => ({ id: `01KDOD${String(i).padStart(20, '0')}`, body: jp(120, '狭い幅でも折り返す完了条件'), is_satisfied: i === 0 }))
  t.references = [{ id: '01KREFDOC10000000000000000', kind: 'doc', url: 'https://example.com/' + 'a'.repeat(300), label: null, note: jp(200, 'メモ'), sort_order: 10, created_at: 0 }]
  await mockWorld(page, { tickets, links: manyLinks })
  for (const name of DEVICE_NAMES) {
    const { width, height } = devices[name]!.viewport
    await page.setViewportSize({ width, height })
    await page.goto('/p/demo/tickets/650')
    await expect(pane(page).locator('.title-view')).toHaveText(t.title)
    for (const h of ['完了条件 (DoD)', '参考リンク', '関連チケット']) await expect(section(page, h)).toBeAttached()
    const over = await pane(page).evaluate((e) => e.scrollWidth - e.clientWidth)
    expect(over, name).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath(`width-${name.replace(/ /g, '-')}.png`), fullPage: true })
    // 詳細は内側でスクロールするので、下の区画は送ってからもう1枚撮る
    await section(page, '完了条件 (DoD)').scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath(`width-${name.replace(/ /g, '-')}-dod.png`) })
  }
})
