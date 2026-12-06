import { expect, test, type Page, type Request, type Route } from '@playwright/test'

import { isLandscape, layoutOf, mockSession, shot } from './fixtures'

/**
 * ガントのモバイル表示（GuiDesign.md 2.7.6）。6端末に流す。
 *
 * API は手元のモックで、チケットの予定を持つ。**予定は試験を走らせた日の前後に置く**（「今」の線と
 * 開いたときの位置が、今日を中心にするため）。日付は基準タイムゾーン（Asia/Tokyo）の0時に揃える。
 */

const KEY = 'demo'
const DAY = 86_400_000
const ME = '01K00000000000000000000000'

const STATUSES = [
  { key: 'todo', name: '未着手', category: 'todo' },
  { key: 'in_progress', name: '進行中', category: 'in_progress' },
  { key: 'review', name: 'レビュー中', category: 'review' },
  { key: 'done', name: '完了', category: 'done' },
] as const

/** 今日の0時（JST）。試験を走らせた日による */
function todayJst(): number {
  const now = Date.now()
  const jst = new Date(now + 9 * 3600_000)
  return Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - 9 * 3600_000
}

interface T {
  seq: number
  title: string
  status: (typeof STATUSES)[number]
  start_at: number | null
  due_at: number | null
  version: number
  parent_seq: number | null
}

function ticketOf(t: T) {
  return {
    id: `T${t.seq}`, type: 'task', priority: null, assignee: null, reporter: null, working_agent: null,
    has_children: false, tags: [], sprint: null, staged_at: 1, on_stage: true, sort_key: `0|${t.seq}:`,
    estimate_point: null, estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null,
    all_day: true, no_overlap: false, start_pinned: false, due_pinned: false,
    closed_at: t.status.category === 'done' ? 1 : null, created_at: 0, updated_at: 0, ...t,
  }
}

interface Backend {
  tickets: T[]
  requests: Request[]
  /** 次の PATCH を 409 で返す */
  conflictNext: () => void
}

async function mockGantt(page: Page): Promise<Backend> {
  const d0 = todayJst()
  const tickets: T[] = [
    { seq: 10, title: '帯を描く', status: STATUSES[1], start_at: d0 - 2 * DAY, due_at: d0 + 3 * DAY, version: 4, parent_seq: null },
    { seq: 11, title: '掴みしろを付ける', status: STATUSES[0], start_at: d0 + 1 * DAY, due_at: d0 + 5 * DAY, version: 1, parent_seq: 10 },
    { seq: 12, title: 'レビューの帯', status: STATUSES[2], start_at: d0 - 4 * DAY, due_at: d0 - 1 * DAY, version: 1, parent_seq: null },
    { seq: 13, title: '開始だけの予定', status: STATUSES[0], start_at: d0 + 2 * DAY, due_at: null, version: 1, parent_seq: null },
    { seq: 14, title: '日付のない仕事', status: STATUSES[0], start_at: null, due_at: null, version: 1, parent_seq: null },
  ]
  const requests: Request[] = []
  let conflict = false
  const reply = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

  await page.route(`**/api/v1/projects/${KEY}**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace(`/api/v1/projects/${KEY}`, '')
    const method = req.method()
    requests.push(req)
    if (path === '' && method === 'GET') {
      return reply(route, {
        key: KEY, name: 'デモの計画', timezone: 'Asia/Tokyo', settings: { gantt_snap_minutes: 1440 }, version: 1,
        members: [{ actor_id: ME, kind: 'user', display_name: '検証 花子', roles: ['project_member'] }],
        workflow: { statuses: STATUSES.map((s, i) => ({ ...s, sort_order: i })) },
      })
    }
    if (path === '/tickets' && method === 'GET') {
      if (url.searchParams.get('type') === 'epic') return reply(route, { items: [], page: 1, per_page: 200, total: 0, total_pages: 0 })
      const items = tickets.map(ticketOf)
      return reply(route, { items, links: [], page: 1, per_page: 5000, total: items.length, total_pages: 1 })
    }
    if (path.startsWith('/calendar/days')) return reply(route, { days: [] })
    const one = /^\/tickets\/(\d+)(\/[a-z]+)?$/.exec(path)
    if (one) {
      const t = tickets.find((x) => x.seq === Number(one[1]))!
      const sub = one[2] ?? ''
      if (sub === '' && method === 'PATCH') {
        if (conflict) {
          conflict = false
          t.due_at = t.due_at! + 7 * DAY
          t.version++
          return reply(route, { error: { code: 'version_conflict', message: '他の人が先に更新しました', details: [] } }, 409)
        }
        const body = req.postDataJSON() as { start_at?: number | null; due_at?: number | null }
        if ('start_at' in body) t.start_at = body.start_at!
        if ('due_at' in body) t.due_at = body.due_at!
        t.version++
        return reply(route, { ...ticketOf(t), body_md: '', parent: null, epic: null, children: [], dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', scope: {} })
      }
      if (sub === '/transitions') return reply(route, { current: t.status, items: [] })
      if (sub === '/comments') return reply(route, { items: [], page: 1, per_page: 50, total: 0, total_pages: 0 })
      return reply(route, { ...ticketOf(t), body_md: '', parent: null, epic: null, children: [], dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', scope: {} })
    }
    return reply(route, { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 })
  })
  return { tickets, requests, conflictNext: () => (conflict = true) }
}

async function open(page: Page, perms = ['ticket.edit', 'ticket.transition', 'ticket.assign']): Promise<Backend> {
  await mockSession(page, { projectPermissions: perms })
  const backend = await mockGantt(page)
  await page.goto(`/p/${KEY}/gantt`)
  await expect(page.getByTestId('gantt-row')).toHaveCount(5)
  return backend
}

const row = (page: Page, seq: number) => page.locator(`[data-testid="gantt-row"][data-seq="${seq}"]`)
const bar = (page: Page, seq: number) => row(page, seq).getByTestId('gantt-bar')
const patches = (b: Backend) => b.requests.filter((r) => r.method() === 'PATCH')

/**
 * 帯の頭を時間軸の左寄り（名前の列の右 40px）へ送る。**枠の左右の端 32px に指を寄せると横へ送る**
 * （5.14）ので、ドラッグの量を確かめるときは帯を端から離しておく
 */
async function bringIntoMiddle(page: Page, seq: number): Promise<void> {
  await bar(page, seq).evaluate((b) => {
    const sc = b.closest('.gscroll') as HTMLElement
    const row = b.closest('[data-testid="gantt-row"]') as HTMLElement
    sc.scrollLeft = (b as HTMLElement).offsetLeft - 40
    // 横持ちのスマホは高さが無いので、行も見える位置（ヘッダの直下）へ送る
    sc.scrollTop = row.offsetTop - 40
  })
}

test('向きによらず時間を横に流し、帯を 5.14 の描き分けのまま縮める', async ({ page }, testInfo) => {
  await open(page)
  // 時間は横に流れる（横にスクロールでき、帯は横に長い）
  const scroll = page.getByTestId('gantt-scroll')
  expect(await scroll.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  const b10 = (await bar(page, 10).boundingBox())!
  expect(b10.width).toBeGreaterThan(4 * 40)
  // 描き分け：進行中・未着手（斜線）・レビュー中（破線）・開始だけ（`[┄`）・日付なし（帯なし）
  await expect(bar(page, 10)).toHaveClass(/k-bar.*st-in_progress/)
  await expect(bar(page, 11)).toHaveClass(/st-todo/)
  expect(await bar(page, 12).evaluate((el) => getComputedStyle(el, '::before').borderTopStyle)).toBe('dashed')
  await expect(bar(page, 13)).toHaveClass(/k-start/)
  await expect(bar(page, 14)).toHaveCount(0)
  // 帯の高さは 12px、角を立てる（角丸 1px）
  const before = await bar(page, 10).evaluate((el) => {
    const s = getComputedStyle(el, '::before')
    return { h: s.height, r: s.borderTopLeftRadius }
  })
  expect(before).toEqual({ h: '12px', r: '1px' })
  // 帯の右に番号と期間。期限超過は ⚠
  await expect(row(page, 10).getByTestId('gantt-label')).toContainText('demo-10')
  await expect(row(page, 12).getByTestId('gantt-label')).toContainText('⚠')
  // 名前の列（118px）は横に送っても左に残る
  const name = row(page, 10).getByTestId('gantt-name')
  const x0 = (await name.boundingBox())!.x
  await scroll.evaluate((el) => (el.scrollLeft += 300))
  expect((await name.boundingBox())!.x).toBeCloseTo(x0, 0)
  expect((await name.boundingBox())!.width).toBeCloseTo(118, 0)
  await shot(page, testInfo, 'gantt')
})

test('スマホを横にしたら下部タブを隠す', async ({ page }) => {
  await open(page)
  const hidden = layoutOf(page) === 'tablet-landscape' || (layoutOf(page) === 'phone' && isLandscape(page))
  await expect(page.getByTestId('mobile-tabbar')).toHaveCount(hidden ? 0 : 1)
})

test('チケット名を押すと詳細を開き、戻るとガントの位置が残る', async ({ page }, testInfo) => {
  await open(page)
  const scroll = page.getByTestId('gantt-scroll')
  await scroll.evaluate((el) => (el.scrollLeft += 120))
  const left = await scroll.evaluate((el) => el.scrollLeft)
  await row(page, 11).getByTestId('gantt-name').click()
  await expect(page).toHaveURL(/\/tickets\/11\?from=gantt/)
  await expect(page.getByTestId('mobile-ticket-detail')).toBeVisible()
  await shot(page, testInfo, 'gantt-detail')
  if (layoutOf(page) === 'tablet-landscape') {
    await expect(page.getByTestId('gantt-scroll')).toBeVisible()
    return
  }
  await page.getByTestId('mobile-back').click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/gantt$`))
  await expect.poll(() => scroll.evaluate((el) => el.scrollLeft)).toBe(left)
})

test('帯を押すと、開始と期日を ± 1日ずつ動かすシート。変えた端だけを送る', async ({ page }, testInfo) => {
  const backend = await open(page)
  const due0 = backend.tickets.find((t) => t.seq === 10)!.due_at!
  await bar(page, 10).click()
  const sheet = page.getByTestId('gantt-sheet')
  await expect(sheet).toBeVisible()
  await shot(page, testInfo, 'gantt-sheet')
  const before = await page.getByTestId('step-e-value').textContent()
  await page.getByTestId('step-e-plus').click()
  await expect(page.getByTestId('step-e-value')).not.toHaveText(before!)
  await page.getByTestId('gantt-sheet-save').click()
  await expect(sheet).toHaveCount(0)
  const p = patches(backend).at(-1)!
  expect(p.postDataJSON()).toEqual({ due_at: due0 + DAY })
  expect(p.headers()['if-match']).toBe('"4"')
  // 開始は期日を越えない
  await bar(page, 11).click()
  for (let i = 0; i < 6; i++) await page.getByTestId('step-s-plus').click()
  const start = await page.getByTestId('step-s-value').textContent()
  const due = await page.getByTestId('step-e-value').textContent()
  expect(start! < due! || start === due).toBe(true)
})

test('「編集」の間だけ帯の両端に掴みしろ（22×38px）を出し、ドラッグで動かす', async ({ page }, testInfo) => {
  const backend = await open(page)
  await expect(page.getByTestId('gantt-handle-end')).toHaveCount(0)
  await page.getByTestId('edit-mode-button').click()
  await bringIntoMiddle(page, 10)
  await expect(row(page, 10).getByTestId('gantt-handle-end')).toHaveCount(1)
  const handle = row(page, 10).getByTestId('gantt-handle-start')
  await expect(handle).toBeVisible()
  const hb = (await handle.boundingBox())!
  expect([Math.round(hb.width), Math.round(hb.height)]).toEqual([22, 38])
  await shot(page, testInfo, 'gantt-edit')

  // 開始の端を2日ぶん右へ（1日 44px）。吸着は日。**スマホの縦は時間軸が 240px ほどしか無く、5日の帯の
  // 期日側の掴みしろは画面の外にある**ので、開始側で確かめる
  const t = backend.tickets.find((x) => x.seq === 10)!
  const [s0, e0] = [t.start_at!, t.due_at!]
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(hb.x + hb.width / 2 + 44, hb.y + hb.height / 2, { steps: 4 })
  // 端数の出る量で離す（2日と少し）。吸着で2日ちょうどに寄る
  await page.mouse.move(hb.x + hb.width / 2 + 98, hb.y + hb.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => patches(backend).length).toBe(1)
  expect(patches(backend)[0]!.postDataJSON()).toEqual({ start_at: s0 + 2 * DAY, due_at: e0, all_day: true })

  // 帯の中は期間ごと動かす（1日左へ）
  await bringIntoMiddle(page, 12)
  const b = (await bar(page, 12).boundingBox())!
  const t12 = backend.tickets.find((x) => x.seq === 12)!
  const [s12, e12] = [t12.start_at!, t12.due_at!]
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2 - 50, b.y + b.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => patches(backend).length).toBe(2)
  expect(patches(backend)[1]!.postDataJSON()).toEqual({ start_at: s12 - DAY, due_at: e12 - DAY, all_day: true })

  // 編集中は帯を押してもシートを開かない
  await bar(page, 11).click()
  await expect(page.getByTestId('gantt-sheet')).toHaveCount(0)
})

test('他の人が先に更新していたら、上書きせず最新の位置に戻して通知の行で知らせる', async ({ page }) => {
  const backend = await open(page)
  await page.getByTestId('edit-mode-button').click()
  await bringIntoMiddle(page, 10)
  const hb = (await row(page, 10).getByTestId('gantt-handle-start').boundingBox())!
  backend.conflictNext()
  await page.mouse.move(hb.x + 11, hb.y + 19)
  await page.mouse.down()
  await page.mouse.move(hb.x + 11 + 44, hb.y + 19, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByTestId('gantt-notice')).toContainText('demo-10 は他の人が先に更新していました')
  await expect(row(page, 10).getByTestId('gantt-label')).toBeVisible()
})

test('日・週・月で1日の幅を切り替え、絞り込みのチップは PC と同じクエリに載せる', async ({ page }) => {
  const backend = await open(page)
  const zoom = page.getByTestId('gantt-zoom')
  const w = async () => (await bar(page, 10).boundingBox())!.width
  const day = await w()
  await zoom.getByRole('radio', { name: '週' }).click()
  await expect.poll(w).toBeCloseTo((day * 16) / 44, 0)
  await zoom.getByRole('radio', { name: '月' }).click()
  await expect.poll(w).toBeCloseTo((day * 5) / 44, 0)

  const chips = page.getByTestId('gantt-chips')
  await chips.locator('[data-chip="staged"]').click()
  await expect(page).toHaveURL(/staged=true/)
  await chips.locator('[data-chip="cat:in_progress"]').click()
  await expect.poll(() => {
    const u = backend.requests.map((r) => new URL(r.url())).filter((u) => u.searchParams.get('view') === 'gantt').at(-1)
    return [u?.searchParams.get('staged'), u?.searchParams.get('status_category')]
  }).toEqual(['true', 'in_progress'])
})

test('閲覧だけの権限では「編集」を出さず、シートで保存できない', async ({ page }) => {
  await open(page, [])
  await expect(page.getByTestId('edit-mode-button')).toHaveCount(0)
  await bar(page, 10).click()
  await expect(page.getByTestId('gantt-sheet-save')).toHaveCount(0)
  await expect(page.getByTestId('step-e-plus')).toBeDisabled()
  await expect(page.getByTestId('gantt-sheet-open')).toBeVisible()
})
