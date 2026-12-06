import { devices, expect, test, type Page } from '@playwright/test'
import {
  bar, constIn, mockTimelineWorld, openTimeline, scrollState, T, tk, zoomsIn, zoomText,
} from './fixtures/timeline-world'

// タイムラインの時刻・表示期間・目盛り（GuiDesign.md 5.15「時間軸」「表示期間」）の境界値（pb-428）。
// 分割（pb-431）で時刻・期間・目盛りを composable へ移す前に、**URL から何を読み、どこに何を描くか**を固定する。

const ZOOMS_SRC = 'plugins/event_view/time.ts'
const PPS_MIN = constIn(ZOOMS_SRC, 'PPS_MIN')
const PPS_MAX = constIn(ZOOMS_SRC, 'PPS_MAX')
const HALF_W = constIn('plugins/event_view/TimelinePage.vue', 'HALF_W')
const ZOOMS = zoomsIn()

/** 倍率の札の文言（TimelinePage の zoomText と同じ区切り） */
function zoomLabel(p: number): string {
  if (p >= 1) return `1秒＝${+p.toFixed(2)}px`
  if (p * 60 >= 6) return `1分＝${+(p * 60).toFixed(1)}px`
  return `1時間＝${Math.round(p * 3600)}px`
}

function world() {
  return [tk(410, 301, '吹奏楽部 演奏', T(10), T(10, 40)), tk(412, 301, '演劇部', T(11, 30), T(12, 20)), tk(421, 302, 'クイズ大会', T(12), T(12, 40))]
}

function collectErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  return errors
}

async function wheel(page: Page, dy: number, times: number) {
  const box = (await page.locator('.tl-scroller').boundingBox())!
  await page.mouse.move(box.x + 210 + (box.width - 210) * 0.47 + 0.3, box.y + 80.6)
  await page.keyboard.down('Control')
  for (let i = 0; i < times; i++) await page.mouse.wheel(0, dy)
  await page.keyboard.up('Control')
}

test.describe('拡大縮小', () => {
  test('Ctrl＋ホイールで引ける下限と寄れる上限で止まり、越えて回しても崩れない', async ({ page }, info) => {
    const errors = collectErrors(page)
    await mockTimelineWorld(page, { items: world() })
    await openTimeline(page)
    await wheel(page, 400, 40)
    await expect(zoomText(page)).toHaveText(zoomLabel(PPS_MIN))
    await page.screenshot({ path: info.outputPath('zoom-min.png') })
    await wheel(page, 400, 5)
    await expect(zoomText(page)).toHaveText(zoomLabel(PPS_MIN))
    await wheel(page, -400, 60)
    await expect(zoomText(page)).toHaveText(zoomLabel(PPS_MAX))
    await page.screenshot({ path: info.outputPath('zoom-max.png') })
    // 上限で秒を出す
    await expect(page.locator('.ax-maj, .ax-min').filter({ hasText: /^\d\d:\d\d:\d\d$/ }).first()).toBeAttached()
    const st = await scrollState(page)
    expect(Number.isFinite(st.width) && st.width > 0).toBe(true)
    expect(errors).toEqual([])
  })

  test('段階のボタンを押すと URL の zoom に残り、分（既定）は URL から落とす', async ({ page }) => {
    await mockTimelineWorld(page, { items: world() })
    await openTimeline(page)
    const seg = page.getByRole('group', { name: '拡大縮小の段階' })
    await seg.getByRole('button', { name: '秒' }).click()
    await expect(page).toHaveURL(/zoom=sec/)
    await expect(seg.getByRole('button', { name: '秒' })).toHaveAttribute('aria-pressed', 'true')
    await seg.getByRole('button', { name: '分' }).click()
    await expect(page).not.toHaveURL(/zoom=/)
    await expect(seg.getByRole('button', { name: '分' })).toHaveAttribute('aria-pressed', 'true')
  })
})

test.describe('URL の直打ちと不正値', () => {
  for (const [label, q] of [
    ['zoom の知らない値', '?zoom=year'],
    ['span の知らない値', '?span=2d'],
    ['at が短すぎる', '?at=12345'],
    ['at が数でない', '?at=abc'],
    ['span と at の両方が不正', '?span=-1h&at=1e12'],
  ] as const) {
    test(`${label}（${q}）は既定へ倒して開く`, async ({ page }) => {
      const errors = collectErrors(page)
      await mockTimelineWorld(page, { items: world() })
      await openTimeline(page, q)
      await expect(zoomText(page)).toHaveText(zoomLabel(ZOOMS.min))
      // 表示期間の札は「表示期間」のまま（期間も開始日時も選ばれていない）
      const chip = page.getByRole('button', { name: '表示期間 ▾', exact: true })
      await expect(chip).toBeVisible()
      await expect(chip).not.toHaveClass(/\bon\b/)
      await expect(bar(page, 412)).toBeVisible()
      expect(errors).toEqual([])
    })
  }

  test('絞り込みの不正値（parent=all など）はサーバへ送らず、既定へ倒して開く（pb-459）', async ({ page }) => {
    // サーバは parent（番号でない）・status_category（列挙外）・open（true/false 以外）を 422 にする
    const errors = collectErrors(page)
    const w = await mockTimelineWorld(page, { items: world() })
    await openTimeline(page, '?parent=all&status_category=bogus&open=perhaps')
    await expect(bar(page, 412)).toBeVisible()
    await expect(page.getByText('チケットを取得できませんでした')).toHaveCount(0)
    const sent = w.lists().at(-1)!.query
    for (const k of ['parent', 'status_category', 'open']) expect(sent.get(k), k).toBeNull()
    expect(errors).toEqual([])
  })

  test('絞り込みは読める値だけ残す（parent=abc,302,-1 → 302、status_category=todo,bogus → todo、open=true）', async ({ page }) => {
    const w = await mockTimelineWorld(page, { items: world() })
    await openTimeline(page, '?parent=abc,302,-1&status_category=todo,bogus&open=true')
    await expect.poll(() => w.lists().length).toBeGreaterThan(0)
    const sent = w.lists().at(-1)!.query
    expect(sent.get('parent')).toBe('302')
    expect(sent.get('status_category')).toBe('todo')
    expect(sent.get('open')).toBe('true')
  })

  test('span にオブジェクトの持ち物の名前（toString）を渡しても、既定へ倒して開く', async ({ page }) => {
    const errors = collectErrors(page)
    await mockTimelineWorld(page, { items: world() })
    await page.setViewportSize({ width: 1600, height: 800 })
    await page.goto('/p/fes/timeline?span=toString')
    // 外枠（メニュー）までは出る。落ちるのはタイムラインの描画
    await expect(page.getByRole('link', { name: 'タイムライン', exact: true })).toBeVisible()
    await expect(bar(page, 412)).toBeVisible({ timeout: 3000 })
    await expect(zoomText(page)).toHaveText(zoomLabel(ZOOMS.min))
    expect(errors).toEqual([])
  })

  test('span=1h（最短）と at を直打ちすると、その時刻を左端に本体の幅へ1時間を収める', async ({ page }) => {
    await mockTimelineWorld(page, { items: world() })
    const at = T(12)
    await openTimeline(page, `?span=1h&at=${at}`)
    const st = await scrollState(page)
    await expect(zoomText(page)).toHaveText(zoomLabel(st.body / 3600))
    await expect(page.getByRole('button', { name: /1時間・10\/24 12:00/ })).toBeVisible()
    // 12:00 の目盛りが本体の左端に来る
    const left = await page.locator('.tl-scroller').evaluate((el) => el.getBoundingClientRect().left + 210)
    const tick = page.locator('.ax-maj, .ax-min').filter({ hasText: /^12:00$/ }).first()
    await expect.poll(async () => Math.abs((await tick.boundingBox())!.x - left)).toBeLessThan(40)
  })
})

test.describe('表示期間の端（暦）', () => {
  test('年の変わり目：12/31 から 1/1 へ、目盛りに日付を出し、角の日付も変わる', async ({ page }, info) => {
    await mockTimelineWorld(page, { items: [tk(500, 301, '年越しの見回り', T(23, 0, 31, 12), T(0, 40, 1, 1, 2027))], now: T(23, 30, 31, 12) })
    await openTimeline(page, '?zoom=hour')
    await expect(page.locator('.tl-corner b')).toHaveText('12/31')
    await expect(page.locator('.ax-maj, .ax-min').filter({ hasText: /^1\/1$/ })).not.toHaveCount(0)
    await expect(bar(page, 500)).toBeVisible()
    await page.screenshot({ path: info.outputPath('new-year.png') })
    await page.locator('.tl-scroller').evaluate((el) => { el.scrollLeft += el.clientWidth })
    await expect(page.locator('.tl-corner b')).toHaveText('1/1')
  })

  for (const [label, now, s, e, expectHours] of [
    // 2026-03-08 02:00 EST → 03:00 EDT。壁時計は 02:00 を飛ばす
    ['春（02:00 が無い）', Date.UTC(2026, 2, 8, 6, 45), Date.UTC(2026, 2, 8, 6, 30), Date.UTC(2026, 2, 8, 7, 30), ['01:00', '03:00', '04:00']],
    // 2026-11-01 02:00 EDT → 01:00 EST。壁時計は 01:00 を2回通る
    ['秋（01:00 が2回）', Date.UTC(2026, 10, 1, 5, 45), Date.UTC(2026, 10, 1, 5, 30), Date.UTC(2026, 10, 1, 6, 30), ['01:00', '01:00', '02:00']],
  ] as const) {
    test(`夏時間の切り替わり${label}：目盛りは現地の壁時計で、バーは実時間の長さで描く`, async ({ page }, info) => {
      await mockTimelineWorld(page, { items: [tk(600, 301, '夜通しの作業', s, e)], timezone: 'America/New_York', now })
      await openTimeline(page, '?zoom=hour')
      await expect(bar(page, 600)).toBeVisible()
      const majors = await page.locator('.ax-maj').allTextContents()
      const at = majors.findIndex((m, i) => majors.slice(i, i + expectHours.length).join() === expectHours.join())
      expect(at, majors.join(' ')).toBeGreaterThanOrEqual(0)
      // 実時間で1時間のバーは、1時間ぶんの幅
      const w = (await bar(page, 600).boundingBox())!.width
      expect(Math.abs(w - ZOOMS.hour * 3600)).toBeLessThan(3)
      await page.screenshot({ path: info.outputPath(`dst-${label}.png`) })
    })
  }
})

test('夏時間で時差が30分だけ変わる地域（Lord Howe）でも、切り替わりの後の目盛りは現地の :00 に揃え直す', async ({ page }, info) => {
  // 2026-04-05 02:00（+11:00）→ 01:30（+10:30）。UTC 15:00 で切り替わる
  const at = Date.UTC(2026, 3, 4, 13, 0)
  await mockTimelineWorld(page, { items: [tk(620, 301, '夜の作業', Date.UTC(2026, 3, 4, 14, 0), Date.UTC(2026, 3, 4, 17, 0))], timezone: 'Australia/Lord_Howe', now: at })
  // 1日を本体に収めると目盛りは1時間ごと。30分より長い間隔でないと、揃え直さなくても :00 に乗ってしまう
  await openTimeline(page, `?span=1d&at=${at - 6 * 3600_000}`)
  await expect(bar(page, 620)).toBeVisible()
  const majors = await page.locator('.ax-maj, .ax-min').allTextContents()
  const clocks = majors.filter((m) => /^\d\d:\d\d$/.test(m))
  expect(clocks.length, majors.join(' ')).toBeGreaterThan(4)
  expect(clocks.filter((m) => !m.endsWith(':00')), majors.join(' ')).toEqual([])
  await page.screenshot({ path: info.outputPath('dst-lord-howe.png') })
})

test.describe('バーの長さの境界', () => {
  test('所要0（開始＝終了）でも見える幅で描き、片方だけの予定は半分の札で描く', async ({ page }) => {
    await mockTimelineWorld(page, {
      items: [tk(700, 301, '号砲', T(12), T(12)), tk(701, 301, '開始だけ', T(12, 30), null), tk(702, 302, '終了だけ', null, T(12, 30))],
    })
    await openTimeline(page, '?zoom=hour')
    const zero = (await bar(page, 700).boundingBox())!
    expect(zero.width).toBeGreaterThanOrEqual(3)
    expect(zero.width).toBeLessThan(10)
    await expect(bar(page, 701)).toHaveClass(/half-s/)
    await expect(bar(page, 702)).toHaveClass(/half-e/)
    expect(Math.round((await bar(page, 701).boundingBox())!.width)).toBe(HALF_W)
  })

  test('秒の単位で終わるバー（1分未満）も、寄れる上限で幅を持つ', async ({ page }) => {
    await mockTimelineWorld(page, { items: [tk(710, 301, '一瞬', T(11, 50), T(11, 50) + 20_000)] })
    await openTimeline(page, `?zoom=sec&at=${T(11, 49)}`)
    const w = (await bar(page, 710).boundingBox())!.width
    // 段階「秒」の 1秒あたりの幅 × 20秒
    expect(Math.abs(w - 20 * ZOOMS.sec)).toBeLessThan(2)
  })
})

// 6端末と同じ幅（タッチの無い PC の窓を狭めたとき）。モバイル表示は MobileTimelinePage で、
// TimelinePage を使わない——分割の回帰はモバイルの spec では捕まらないので、ここで見る
const DEVICE_NAMES = ['iPhone 17', 'iPhone 17 landscape', 'Pixel 10', 'Pixel 10 landscape', 'iPad Pro 11', 'iPad Pro 11 landscape'] as const

for (const [name, size] of [['PC', { width: 1440, height: 900 }], ...DEVICE_NAMES.map((n) => [n, devices[n]!.viewport] as const)] as const) {
  test(`${name} と同じ幅で開いても、ページは横にはみ出さず、本体の中で横に送れ、見出しのメニューに届く`, async ({ page }, info) => {
    const errors = collectErrors(page)
    await mockTimelineWorld(page, { items: world() })
    await openTimeline(page, '', size)
    await expect(bar(page, 412)).toBeAttached()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    const [sw, cw, ox] = await page.locator('.tl-scroller').evaluate((e) => [e.scrollWidth, e.clientWidth, getComputedStyle(e).overflowX] as const)
    expect(sw).toBeGreaterThan(cw)
    expect(['auto', 'scroll']).toContain(ox)
    await page.screenshot({ path: info.outputPath(`width-${name.replace(/ /g, '-')}.png`) })
    expect(errors).toEqual([])
    await expect(page.getByRole('button', { name: 'タイムラインのメニュー' })).toBeInViewport({ ratio: 1, timeout: 2000 })
    await expect(page.getByRole('button', { name: 'いま', exact: true })).toBeInViewport({ ratio: 1, timeout: 2000 })
    // 開いたパネルも画面の中に収まる（折り返した後のボタンの位置に揃えて開くと、左右に切れる）
    await page.getByRole('button', { name: 'タイムラインのメニュー' }).click()
    await expect(page.getByRole('menu')).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^表示期間/ }).click()
    await expect(page.getByRole('group', { name: '表示期間' })).toBeInViewport({ ratio: 1 })
  })
}
