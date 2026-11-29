import { expect, test, type Page, type Request, type Route } from '@playwright/test'

import { layoutOf, mockSession, shot } from './fixtures'

/**
 * バックログのモバイル表示（GuiDesign.md 2.7.5）。6端末に流す。
 *
 * API は手元のモック（`mockBacklog`）で、チケットの状態を持つ——状態・担当・並べ替え・新規の操作が
 * 送った要求と、その応答を画面がどう出すかを確かめる。端末ごとの違い（iPad 縦の列の切替・iPad 横の
 * 一覧と詳細）は `layoutOf` で画面の大きさから求める。
 */

const KEY = 'demo'
const ME = '01K00000000000000000000000'
const SUZUKI = '01K00000000000000000000SZK'

const STATUSES = [
  { key: 'todo', name: '未着手', category: 'todo' },
  { key: 'in_progress', name: '進行中', category: 'in_progress' },
  { key: 'review', name: 'レビュー中', category: 'review' },
  { key: 'done', name: '完了', category: 'done' },
] as const

type Status = (typeof STATUSES)[number]

interface T {
  seq: number
  title: string
  status: Status
  assignee: { id: string; kind: string; display_name: string } | null
  parent_seq: number | null
  staged_at: number | null
  on_stage: boolean
  sort_key: string
  tags: { id: string; name: string; color: string | null }[]
  version: number
  type: 'task' | 'story' | 'epic'
  due_at: number | null
}

function ticketOf(t: T) {
  return {
    id: `T${t.seq}`, reporter: null, working_agent: null, has_children: false, priority: null, sprint: null,
    estimate_point: null, estimate_hours: null, actual_hours: null, actual_point: null, actual_point_version: null,
    start_at: null, all_day: true, no_overlap: false, start_pinned: false, due_pinned: false, closed_at: null,
    created_at: 0, updated_at: 0, ...t,
  }
}

function detailOf(t: T) {
  return { ...ticketOf(t), body_md: '', parent: null, epic: null, children: [], dod: [], links: [], references: [], comment_count: 0 }
}

interface Backend {
  tickets: T[]
  requests: Request[]
  /** 最後に受け取った一覧の問い合わせ */
  lastList: () => URLSearchParams
}

const me = { id: ME, kind: 'user', display_name: '検証 花子' }
const suzuki = { id: SUZUKI, kind: 'user', display_name: '鈴木 一郎' }

/** 状態を持つバックログの API。mockSession の後に登録する（後から登録した route が先に当たる） */
async function mockBacklog(page: Page): Promise<Backend> {
  const epic: T = { seq: 1, title: 'モバイル対応', status: STATUSES[1], assignee: null, parent_seq: null, staged_at: null, on_stage: false, sort_key: '0|a:', tags: [], version: 1, type: 'epic', due_at: null }
  const tickets: T[] = [
    { seq: 10, title: 'バックログのカードを作る', status: STATUSES[1], assignee: me, parent_seq: 1, staged_at: 1, on_stage: true, sort_key: '0|b:', tags: [{ id: 'g1', name: 'GUI', color: null }], version: 3, type: 'task', due_at: null },
    { seq: 11, title: 'ガントの帯を描く', status: STATUSES[0], assignee: suzuki, parent_seq: null, staged_at: 2, on_stage: true, sort_key: '0|c:', tags: [], version: 1, type: 'task', due_at: null },
    { seq: 12, title: '通知の既読を揃える', status: STATUSES[2], assignee: null, parent_seq: null, staged_at: 3, on_stage: true, sort_key: '0|d:', tags: [{ id: 'g2', name: 'API', color: null }], version: 1, type: 'story', due_at: null },
    { seq: 13, title: '子のチケット', status: STATUSES[0], assignee: null, parent_seq: 11, staged_at: null, on_stage: true, sort_key: '0|a:', tags: [], version: 1, type: 'task', due_at: null },
    { seq: 20, title: 'ログの保存先を決める', status: STATUSES[0], assignee: null, parent_seq: null, staged_at: null, on_stage: false, sort_key: '0|e:', tags: [], version: 1, type: 'task', due_at: null },
    { seq: 21, title: '設定画面を見直す', status: STATUSES[3], assignee: me, parent_seq: null, staged_at: null, on_stage: false, sort_key: '0|f:', tags: [], version: 1, type: 'task', due_at: null },
  ]
  const requests: Request[] = []
  let lastList = new URLSearchParams()
  let nextSeq = 30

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
        key: KEY, name: 'デモの計画', timezone: 'Asia/Tokyo', settings: {}, version: 1,
        members: [
          { actor_id: ME, kind: 'user', display_name: me.display_name, roles: ['project_member'] },
          { actor_id: SUZUKI, kind: 'user', display_name: suzuki.display_name, roles: ['project_member'] },
        ],
        workflow: { statuses: STATUSES.map((s, i) => ({ ...s, sort_order: i })) },
      })
    }
    if (path === '/tickets' && method === 'GET') {
      const p = url.searchParams
      if (p.get('type') === 'epic') return reply(route, { items: [ticketOf(epic)], page: 1, per_page: 200, total: 1, total_pages: 1 })
      lastList = p
      let items = tickets
      if (p.get('assignee') === 'me') items = items.filter((t) => t.assignee?.id === ME)
      if (p.get('assignee') === 'none') items = items.filter((t) => t.assignee === null)
      if (p.get('status_category')) items = items.filter((t) => t.status.category === p.get('status_category'))
      return reply(route, { items: items.map(ticketOf), page: 1, per_page: 200, total: items.length, total_pages: 1 })
    }
    if (path === '/tickets' && method === 'POST') {
      const body = req.postDataJSON() as { type: T['type']; title: string }
      const t: T = { seq: nextSeq++, title: body.title, type: body.type, status: STATUSES[0], assignee: null, parent_seq: null, staged_at: null, on_stage: false, sort_key: '0|z:', tags: [], version: 1, due_at: null }
      tickets.push(t)
      return reply(route, detailOf(t), 201)
    }
    const one = /^\/tickets\/(\d+)(\/[a-z]+)?$/.exec(path)
    if (one) {
      const t = tickets.find((x) => x.seq === Number(one[1]))
      if (!t) return reply(route, { error: { code: 'not_found', message: '見つかりません' } }, 404)
      const sub = one[2] ?? ''
      if (sub === '' && method === 'GET') return reply(route, detailOf(t))
      if (sub === '/transitions') {
        return reply(route, {
          current: t.status,
          items: STATUSES.filter((s) => s.key !== t.status.key).map((s) => ({
            ...s,
            allowed: s.key !== 'done',
            ...(s.key === 'done' ? { reason: '完了条件が満たされていません' } : {}),
          })),
        })
      }
      if (sub === '/transition') {
        const to = (req.postDataJSON() as { to: string }).to
        t.status = STATUSES.find((s) => s.key === to)!
        t.version++
        return reply(route, detailOf(t))
      }
      if (sub === '' && method === 'PATCH') {
        const body = req.postDataJSON() as { assignee_id: string | null }
        t.assignee = body.assignee_id === null ? null : body.assignee_id === SUZUKI ? suzuki : me
        t.version++
        return reply(route, detailOf(t))
      }
      if (sub === '/move') {
        // サーバと同じく、after_seq の直後（before_seq の直前）に来る並びの値を振る
        const body = req.postDataJSON() as { after_seq?: number; before_seq?: number }
        const after = tickets.find((x) => x.seq === body.after_seq)
        const before = tickets.find((x) => x.seq === body.before_seq)
        t.version++
        t.sort_key = after ? `${after.sort_key.slice(0, -1)}m:` : `${before!.sort_key.slice(0, -2)}0:`
        return reply(route, { seq: t.seq, sort_key: t.sort_key, staged_at: t.staged_at, version: t.version, parent_seq: t.parent_seq })
      }
    }
    if (path === '/tags') return reply(route, { items: [{ id: 'g1', name: 'GUI', color: null, sort_order: 0 }, { id: 'g2', name: 'API', color: null, sort_order: 1 }] })
    return reply(route, { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 })
  })
  return { tickets, requests, lastList: () => lastList }
}

const list = (page: Page) => page.getByTestId('mobile-backlog')
const card = (page: Page, seq: number) => list(page).locator(`[data-testid="ticket-card"][data-seq="${seq}"]`)
const seqs = async (page: Page) =>
  (await list(page).locator('[data-testid="ticket-card"]').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.seq))))

/** バックログを操作する権限（作る・編集する・状態を変える・担当を変える） */
const EDITOR = ['ticket.create', 'ticket.edit', 'ticket.transition', 'ticket.assign']

async function open(page: Page, query = '', perms = EDITOR): Promise<Backend> {
  await mockSession(page, { projectPermissions: perms })
  const backend = await mockBacklog(page)
  await page.goto(`/p/${KEY}/backlog${query}`)
  await expect(page.getByTestId('backlog-count')).toBeVisible()
  return backend
}

test('既定はオンステージ。切替でバックログに替わり、URL に残る', async ({ page }, testInfo) => {
  await open(page)
  await expect(list(page)).toHaveAttribute('data-stage', 'stage')
  // 親の直後に子（13 は 11 の子）。エピック配下の 10 は根として並ぶ
  expect(await seqs(page)).toEqual([10, 11, 13, 12])
  await shot(page, testInfo, 'backlog-stage')

  await page.getByTestId('stage-switch').getByRole('radio', { name: /バックログ/ }).click()
  await expect(page).toHaveURL(/staged=false/)
  await expect(list(page)).toHaveAttribute('data-stage', 'backlog')
  expect(await seqs(page)).toEqual([20, 21])

  await page.reload()
  await expect(list(page)).toHaveAttribute('data-stage', 'backlog')
  await expect(card(page, 20)).toBeVisible()
})

test('子孫は親のカードの裏から出る面でまとめ、最後の行の下で段ごとに 6px ずつ閉じる', async ({ page }, testInfo) => {
  // 11 → 13 → 14 → 15（子・孫・ひ孫）、13 の次に 11 の子 16。2列（iPad 縦の切替）は別の試験で見る
  await mockSession(page, { projectPermissions: EDITOR })
  const backend = await mockBacklog(page)
  const base = { assignee: null, staged_at: null, on_stage: true, tags: [], version: 1, type: 'task' as const, due_at: null, status: STATUSES[0] }
  backend.tickets.push(
    { ...base, seq: 14, title: '孫のチケット', parent_seq: 13, sort_key: '0|a:' },
    { ...base, seq: 15, title: 'ひ孫のチケット', parent_seq: 14, sort_key: '0|a:' },
    { ...base, seq: 16, title: '二つ目の子のチケット', parent_seq: 11, sort_key: '0|b:' },
  )
  await page.goto(`/p/${KEY}/backlog`)
  await expect(page.getByTestId('backlog-count')).toBeVisible()
  expect(await seqs(page)).toEqual([10, 11, 13, 14, 15, 16, 12])

  const row = (seq: number) => list(page).locator(`[data-row-seq="${seq}"]`)
  const box = async (l: ReturnType<typeof row>) => (await l.boundingBox())!
  const lane = (seq: number, k: number) => row(seq).locator(`.lane[data-lane="${k}"]`)

  // 段の数だけ切れ端を敷き、段ごとに面を濃くする（子・孫・ひ孫で色が違う）
  await expect(row(11).locator('.lane')).toHaveCount(0)
  await expect(row(15).locator('.lane')).toHaveCount(3)
  const colors = await row(15).locator('.lane').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor))
  expect(new Set(colors).size).toBe(3)

  // 上端：最初の子の面は親のカードの裏から出る。カードの下の角丸（14px）と面の角丸（16px）より深く差し込み、
  // 親のカードより上には出ない。カードは面より上に重なる
  const parent = await box(card(page, 11))
  const open = await box(lane(13, 1))
  expect(open.y).toBeLessThanOrEqual(parent.y + parent.height - 30)
  expect(open.y).toBeGreaterThan(parent.y)
  const z = async (l: ReturnType<typeof row>) => Number(await l.evaluate((e) => getComputedStyle(e).zIndex))
  expect(await z(lane(13, 1))).toBeLessThan(await z(row(11).locator(':scope > :not(.lane)')))
  // 孫の面も、子（13）のカードの裏から出る
  const child = await box(card(page, 13))
  expect((await box(lane(14, 2))).y).toBeLessThanOrEqual(child.y + child.height - 30)

  // 字下げは面の内側 6px。段が1つ深くなるごとにカードの左端が 6px 右へ寄る
  const left = async (seq: number) => (await box(card(page, seq))).x
  expect(Math.round((await left(13)) - (await left(11)))).toBe(6)
  expect(Math.round((await left(15)) - (await left(11)))).toBe(18)

  // 下端：ひ孫 15 の下で、ひ孫の面（6px）と孫の面（12px）が階段状に閉じ、子の面は続く
  const last = await box(card(page, 15))
  const bottom = async (seq: number, k: number) => { const b = await box(lane(seq, k)); return Math.round(b.y + b.height - (last.y + last.height)) }
  expect(await bottom(15, 3)).toBe(6)
  expect(await bottom(15, 2)).toBe(12)
  expect(await lane(15, 3).evaluate((e) => getComputedStyle(e).borderBottomLeftRadius)).toBe('16px')
  expect(await lane(15, 1).evaluate((e) => getComputedStyle(e).borderBottomLeftRadius)).toBe('0px')
  // 子の面は最後の子 16 の下 6px で閉じ、次の根（12）とは 8px 空く
  const c16 = await box(card(page, 16))
  const end = await box(lane(16, 1))
  expect(Math.round(end.y + end.height - (c16.y + c16.height))).toBe(6)
  expect(Math.round((await box(card(page, 12))).y - (end.y + end.height))).toBe(8)
  await shot(page, testInfo, 'backlog-tray')
})

test('入力欄は今の一覧を、題名・番号・タグ・担当で絞る', async ({ page }) => {
  const backend = await open(page)
  const before = backend.requests.length
  const input = page.getByTestId('backlog-text-filter')
  for (const [word, want] of [['ガント', [11]], ['#12', [12]], ['demo-10', [10]], ['gui', [10]], ['鈴木', [11]]] as const) {
    await input.fill(word)
    expect(await seqs(page)).toEqual(want)
  }
  await input.fill('存在しない語')
  await expect(page.getByTestId('backlog-empty')).toContainText('「存在しない語」を含むものがありません')
  await input.fill('')
  expect(await seqs(page)).toEqual([10, 11, 13, 12])
  // 手元で絞るだけで、取り直さない
  expect(backend.requests.filter((r) => r.url().includes('/tickets?')).length).toBe(
    backend.requests.slice(0, before).filter((r) => r.url().includes('/tickets?')).length,
  )
})

test('「自分の担当」と状態のチップは、PC と同じ条件で問い合わせ直す', async ({ page }) => {
  const backend = await open(page)
  const chips = page.getByTestId('backlog-chips')

  await chips.getByRole('button', { name: '自分の担当' }).click()
  await expect(page).toHaveURL(/assignee=me/)
  await expect.poll(() => backend.lastList().get('assignee')).toBe('me')
  expect(await seqs(page)).toEqual([10])
  await expect(chips.getByRole('button', { name: '自分の担当' })).toHaveAttribute('aria-pressed', 'true')

  await chips.getByRole('button', { name: '自分の担当' }).click()
  await chips.getByRole('button', { name: /進行中/ }).click()
  await expect(page).toHaveURL(/status_category=in_progress/)
  await expect.poll(() => backend.lastList().get('status_category')).toBe('in_progress')
  await expect.poll(() => backend.lastList().get('assignee')).toBe(null)

  // 期限超過は status_category と排他
  await chips.getByRole('button', { name: /期限超過/ }).click()
  await expect.poll(() => backend.lastList().get('overdue')).toBe('true')
  expect(backend.lastList().get('status_category')).toBe(null)

  // 完了を選んだときだけ棚に戻ったものも返させる
  await chips.getByRole('button', { name: /完了/ }).click()
  await expect.poll(() => backend.lastList().get('retired')).toBe('true')
})

test('フィルタのシートで、未割当とエピック・タグのグループ化を選べる', async ({ page }, testInfo) => {
  const backend = await open(page)
  await page.getByTestId('backlog-chips').getByRole('button', { name: 'フィルタ' }).click()
  const sheet = page.getByTestId('filter-sheet')
  await expect(sheet).toBeVisible()
  await shot(page, testInfo, 'backlog-filter-sheet')

  await sheet.getByTestId('filter-group').getByRole('radio', { name: 'エピック' }).click()
  await expect(page).toHaveURL(/group=epic/)
  await page.getByTestId('filter-apply').click()
  const groups = page.getByTestId('backlog-group')
  await expect(groups).toHaveCount(2)
  await expect(groups.first()).toContainText('モバイル対応')
  await expect(groups.last()).toContainText('エピックなし')
  // グループ化している間は並べ替えを出さない
  await expect(page.getByTestId('edit-mode-button')).toHaveCount(0)

  await page.getByTestId('backlog-chips').getByRole('button', { name: /フィルタ/ }).click()
  await sheet.getByTestId('filter-group').getByRole('radio', { name: 'タグ' }).click()
  await sheet.getByTestId('filter-assignee').getByRole('radio', { name: '未割当' }).click()
  await page.getByTestId('filter-apply').click()
  await expect.poll(() => backend.lastList().get('assignee')).toBe('none')
  await expect(page.getByTestId('backlog-chips').getByRole('button', { name: /フィルタ/ })).toContainText('2')
})

test('行のスワイプから状態を変える。進められない先は理由つきで押せない', async ({ page }, testInfo) => {
  const backend = await open(page)
  // スワイプの代わりに、操作へフォーカスを移して開く（SwipeRow は focusin で開く。指の動きは parts.spec）
  const row = list(page).locator('[data-row-seq="11"]')
  await row.getByTestId('swipe-status').focus()
  await expect(row.getByTestId('swipe-row')).toHaveAttribute('data-open', 'true')
  await row.getByTestId('swipe-status').click()

  const sheet = page.getByTestId('status-sheet')
  await expect(sheet.getByTestId('status-current')).toContainText('未着手')
  await expect(sheet.locator('[data-status="done"]')).toBeDisabled()
  await expect(sheet.locator('[data-status="done"]')).toContainText('完了条件が満たされていません')
  await shot(page, testInfo, 'backlog-status-sheet')

  await sheet.locator('[data-status="in_progress"]').click()
  await expect(sheet).toHaveCount(0)
  await expect(card(page, 11).getByTestId('card-status')).toContainText('進行中')
  const sent = backend.requests.find((r) => r.url().endsWith('/tickets/11/transition'))!
  expect(sent.postDataJSON()).toEqual({ to: 'in_progress' })
})

test('行のスワイプから担当を変える。版を付けて送る', async ({ page }) => {
  const backend = await open(page)
  const row = list(page).locator('[data-row-seq="12"]')
  await row.getByTestId('swipe-assignee').focus()
  await row.getByTestId('swipe-assignee').click()
  const sheet = page.getByTestId('assignee-sheet')
  await sheet.locator(`[data-actor="${SUZUKI}"]`).click()
  await expect(sheet).toHaveCount(0)
  await expect(card(page, 12).getByTestId('card-assignee')).toContainText('鈴木 一郎')
  const sent = backend.requests.find((r) => r.method() === 'PATCH' && r.url().endsWith('/tickets/12'))!
  expect(sent.postDataJSON()).toEqual({ assignee_id: SUZUKI })
  expect(sent.headers()['if-match']).toBe('"1"')
})

test('「並べ替え」の編集モードで、掴みしろを動かして兄弟の間で並べ替える', async ({ page }, testInfo) => {
  const backend = await open(page)
  await expect(page.getByTestId('drag-handle')).toHaveCount(0)
  await page.getByTestId('edit-mode-button').click()
  await expect(page.getByTestId('drag-handle')).toHaveCount(4)
  // 編集中は新規の ＋ を隠す
  await expect(page.getByTestId('backlog-new')).toHaveCount(0)
  await shot(page, testInfo, 'backlog-reorder')

  // 10 を 12 の下まで動かす（根の兄弟は 10・11・12。13 は 11 の子）。
  // スマホの横持ちでは 12 が画面の外にあるので、枠の下端に寄せて一覧を送ってから落とす
  const handle = list(page).locator('[data-row-seq="10"]').getByTestId('drag-handle')
  await handle.scrollIntoViewIfNeeded()
  const from = (await handle.boundingBox())!
  const x = from.x + from.width / 2
  const content = page.locator('.m-content')
  const frame = (await content.boundingBox())!
  const bottom = frame.y + frame.height
  // 落とし先は掴む前に測る（ドラッグ中は間のカードが transform でずれる）。その後は送った分だけ差し引く
  const target = (await list(page).locator('[data-row-seq="12"]').boundingBox())!
  const scrollTop = () => content.evaluate((el) => el.scrollTop)
  const scroll0 = await scrollTop()
  await page.mouse.move(x, from.y + from.height / 2)
  await page.mouse.down()
  for (let i = 0; i < 60; i++) {
    const want = target.y + target.height - 4 - ((await scrollTop()) - scroll0)
    if (want < bottom - 70) {
      await page.mouse.move(x, want, { steps: 6 })
      break
    }
    await page.mouse.move(x, bottom - 8, { steps: 2 })
    await page.waitForTimeout(100)
  }
  await page.mouse.up()

  await expect.poll(() => backend.requests.find((r) => r.url().endsWith('/tickets/10/move'))?.postDataJSON()).toEqual({ after_seq: 12 })
  // 応答の sort_key で並び直す
  await expect.poll(() => seqs(page)).toEqual([11, 13, 12, 10])

  await page.getByTestId('edit-mode-button').click()
  await expect(page.getByTestId('drag-handle')).toHaveCount(0)
})

test('右下の ＋ から題名と種別だけで作り、作ったチケットの詳細へ移る', async ({ page }, testInfo) => {
  const backend = await open(page)
  await page.getByTestId('backlog-new').click()
  const sheet = page.getByTestId('new-sheet')
  await page.getByTestId('new-submit').click()
  await expect(page.getByTestId('new-error')).toContainText('タイトルを入力してください')
  await page.getByTestId('new-title').fill('雨の日の手順を書く')
  await sheet.getByTestId('new-type').getByRole('radio', { name: 'ストーリー' }).click()
  await shot(page, testInfo, 'backlog-new-sheet')
  await page.getByTestId('new-submit').click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/tickets/30`))
  const sent = backend.requests.find((r) => r.method() === 'POST' && r.url().endsWith('/tickets'))!
  expect(sent.postDataJSON()).toEqual({ type: 'story', title: '雨の日の手順を書く' })
})

test('＋ は押せる大きさで、下部タブに重ならない', async ({ page }) => {
  await open(page)
  const fab = (await page.getByTestId('backlog-new').boundingBox())!
  expect(fab.width).toBeGreaterThanOrEqual(44)
  const tabbar = page.getByTestId('mobile-tabbar')
  if ((await tabbar.count()) > 0) {
    const bar = (await tabbar.boundingBox())!
    expect(fab.y + fab.height).toBeLessThanOrEqual(bar.y)
  }
})

test('カードを押すと詳細へ。iPad 横は一覧の隣に、それ以外は一覧に替えて出し、戻ると一覧が残る', async ({ page }, testInfo) => {
  await open(page)
  await page.getByTestId('backlog-text-filter').fill('ガント')
  await card(page, 11).click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/tickets/11`))
  if (layoutOf(page) === 'tablet-landscape') {
    await expect(page.getByTestId('backlog-detail-pane')).toBeVisible()
    await expect(card(page, 11)).toBeVisible()
    await expect(card(page, 11)).toHaveClass(/selected/)
    await shot(page, testInfo, 'backlog-side-by-side')
  } else {
    await expect(card(page, 11)).toBeHidden()
    await page.getByTestId('mobile-back').click()
    await expect(page).toHaveURL(new RegExp(`/p/${KEY}/backlog`))
    // 一覧を作り直していない（入力欄の絞り込みが残る）
    await expect(page.getByTestId('backlog-text-filter')).toHaveValue('ガント')
    expect(await seqs(page)).toEqual([11])
  }
})

test('iPad 縦は 1列 / 2列 を切り替えられ、端末に保存する。それ以外の構成には出さない', async ({ page }, testInfo) => {
  await open(page)
  const sw = page.getByTestId('columns-switch')
  if (layoutOf(page) !== 'tablet-portrait') {
    await expect(sw).toHaveCount(0)
    return
  }
  await expect(sw.getByRole('radio', { name: '1列' })).toBeChecked()
  const cardsBox = list(page).locator('.cards').first()
  const columns = () => cardsBox.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  await expect(card(page, 10)).toHaveClass(/inline/)
  await shot(page, testInfo, 'backlog-1col')

  await sw.getByRole('radio', { name: '2列' }).click()
  await expect.poll(columns).toBe(2)
  // 2列では子孫の面を出さない（13 は 11 の子だが、面の切れ端は見えない）
  await expect(list(page).locator('[data-row-seq="13"] .lane')).toHaveCount(1)
  await expect(list(page).locator('.lane:visible')).toHaveCount(0)
  await shot(page, testInfo, 'backlog-2col')
  await page.reload()
  await expect(page.getByTestId('columns-switch').getByRole('radio', { name: '2列' })).toBeChecked()
})

test('権限が無ければ、＋・スワイプの操作・並べ替えを出さない', async ({ page }) => {
  await open(page, '', [])
  await expect(card(page, 10)).toBeVisible()
  await expect(page.getByTestId('backlog-new')).toHaveCount(0)
  await expect(page.getByTestId('swipe-status')).toHaveCount(0)
  await expect(page.getByTestId('edit-mode-button')).toHaveCount(0)
})
