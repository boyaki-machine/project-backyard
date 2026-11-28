import { expect, test, type Page, type Request, type Route } from '@playwright/test'

import { layoutOf, mockSession, shot } from './fixtures'

/**
 * チケット詳細のモバイル表示（GuiDesign.md 2.7.5「チケット詳細」）。6端末に流す。
 *
 * API は手元のモック（`mockDetail`）で、チケットとコメントの状態を持つ——状態・次へ・担当・予定・
 * 完了条件・コメント・全画面のエディタの操作が送った要求と、その応答を画面がどう出すかを確かめる。
 */

const KEY = 'demo'
const ME = '01K00000000000000000000000'
const SUZUKI = '01K00000000000000000000SZK'
const AGENT = '01K0000000000000000000AGNT'

const STATUSES = [
  { key: 'todo', name: '未着手', category: 'todo' },
  { key: 'in_progress', name: '進行中', category: 'in_progress' },
  { key: 'review', name: 'レビュー中', category: 'review' },
  { key: 'done', name: '完了', category: 'done' },
] as const

const me = { id: ME, kind: 'user', display_name: '検証 花子' }
const suzuki = { id: SUZUKI, kind: 'user', display_name: '鈴木 一郎' }
const agent = { id: AGENT, kind: 'agent', display_name: 'Claude Code 1' }

interface State {
  status: (typeof STATUSES)[number]
  assignee: typeof me | null
  title: string
  body_md: string | null
  priority: string | null
  start_at: number | null
  due_at: number | null
  version: number
  dod: { id: string; body: string; is_satisfied: boolean }[]
  comments: { id: string; body_md: string; origin: 'human' | 'agent'; author: typeof me }[]
}

interface Backend {
  state: State
  requests: Request[]
}

function detailOf(s: State) {
  return {
    id: 'T10', seq: 10, type: 'task', title: s.title, body_md: s.body_md, status: s.status, priority: s.priority,
    assignee: s.assignee, reporter: me, working_agent: agent, parent_seq: null, parent: null, epic: null,
    has_children: true, children: [{ seq: 13, title: '子のチケット', type: 'task', status: STATUSES[0], assignee: null }],
    links: [{ id: 'L1', direction: 'outgoing', link_type: 'relates', ticket: { seq: 11, title: 'ガントの帯を描く', type: 'task', status: STATUSES[1] }, lag_days: 0, lag_seconds: 0, origin: 'human' }],
    references: [], tags: [{ id: 'g1', name: 'GUI', color: null }],
    dod: s.dod.map((d, i) => ({ ...d, type: 'manual', sort_order: i, created_at: 0, updated_at: 0, satisfied_at: null, satisfied_by: null })),
    comment_count: s.comments.length, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {},
    sprint: null, staged_at: 1, on_stage: true, sort_key: '0|b:', estimate_point: null, estimate_hours: null,
    actual_hours: null, actual_point: null, actual_point_version: null, start_at: s.start_at, due_at: s.due_at,
    all_day: true, no_overlap: false, start_pinned: false, due_pinned: false, closed_at: null, created_at: 0,
    updated_at: 0, version: s.version, delegation: null,
  }
}

function commentOf(c: State['comments'][number], i: number) {
  return { ...c, kind: 'discussion', in_reply_to: null, created_at: Date.UTC(2026, 10, 25, 10, i), updated_at: 0, deleted_at: null }
}

async function mockDetail(page: Page): Promise<Backend> {
  const state: State = {
    status: STATUSES[0], assignee: null, title: 'チケット詳細をモバイルで出す', body_md: '概要の**本文**です。', priority: null,
    start_at: null, due_at: null, version: 3,
    dod: [{ id: 'D1', body: '状態を変えられる', is_satisfied: true }, { id: 'D2', body: 'コメントを書ける', is_satisfied: false }],
    comments: [
      { id: 'C1', body_md: 'iPad は横で並べたい。', origin: 'human', author: suzuki },
      { id: 'C2', body_md: '下書きを作りました。', origin: 'agent', author: agent as unknown as typeof me },
    ],
  }
  const requests: Request[] = []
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
      if (url.searchParams.get('type') === 'epic') return reply(route, { items: [], page: 1, per_page: 200, total: 0, total_pages: 0 })
      const row = { ...detailOf(state) }
      return reply(route, { items: [row], page: 1, per_page: 200, total: 1, total_pages: 1 })
    }
    if (path === '/tickets/10' && method === 'GET') return reply(route, detailOf(state))
    if (path === '/tickets/13' && method === 'GET') {
      return reply(route, { ...detailOf(state), id: 'T13', seq: 13, title: '子のチケット', children: [], links: [], has_children: false })
    }
    if (path === '/tickets/10' && method === 'PATCH') {
      const body = req.postDataJSON() as Record<string, unknown>
      if ('assignee_id' in body) state.assignee = body.assignee_id === SUZUKI ? (suzuki as typeof me) : body.assignee_id === ME ? me : null
      if ('title' in body) state.title = String(body.title)
      if ('body_md' in body) state.body_md = body.body_md as string | null
      if ('priority' in body) state.priority = body.priority as string | null
      if ('due_at' in body) state.due_at = body.due_at as number | null
      if ('start_at' in body) state.start_at = body.start_at as number | null
      state.version++
      return reply(route, detailOf(state))
    }
    if (path === '/tickets/10/transitions') {
      return reply(route, {
        current: state.status,
        items: STATUSES.filter((s) => s.key !== state.status.key).map((s) => ({
          ...s, allowed: s.key !== 'done', reason: s.key === 'done' ? '完了条件が満たされていません' : null,
        })),
      })
    }
    if (path === '/tickets/10/transition') {
      state.status = STATUSES.find((s) => s.key === (req.postDataJSON() as { to: string }).to)!
      state.version++
      return reply(route, detailOf(state))
    }
    const dod = /^\/tickets\/10\/dod\/(\w+)$/.exec(path)
    if (dod && method === 'PATCH') {
      const d = state.dod.find((x) => x.id === dod[1])!
      d.is_satisfied = (req.postDataJSON() as { is_satisfied: boolean }).is_satisfied
      return reply(route, { ...d, type: 'manual', sort_order: 0, created_at: 0, updated_at: 0, satisfied_at: null, satisfied_by: null })
    }
    if (path === '/tickets/10/comments' && method === 'GET') {
      const items = [...state.comments].map(commentOf).reverse()
      return reply(route, { items, page: 1, per_page: 50, total: items.length, total_pages: 1 })
    }
    if (path === '/tickets/10/comments' && method === 'POST') {
      const body = req.postDataJSON() as { body_md: string }
      const c = { id: `C${state.comments.length + 1}`, body_md: body.body_md, origin: 'human' as const, author: me }
      state.comments.push(c)
      return reply(route, commentOf(c, state.comments.length), 201)
    }
    if (path === '/tags') return reply(route, { items: [{ id: 'g1', name: 'GUI', color: null, sort_order: 0 }, { id: 'g2', name: 'API', color: null, sort_order: 1 }] })
    return reply(route, { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 })
  })
  return { state, requests }
}

const EDITOR = ['ticket.edit', 'ticket.transition', 'ticket.assign', 'comment.create']

const detail = (page: Page) => page.getByTestId('mobile-ticket-detail')

async function open(page: Page, perms = EDITOR): Promise<Backend> {
  await mockSession(page, { projectPermissions: perms })
  const backend = await mockDetail(page)
  await page.goto(`/p/${KEY}/tickets/10`)
  await expect(page.getByTestId('detail-title')).toHaveText('チケット詳細をモバイルで出す')
  return backend
}

const sent = (b: Backend, method: string, suffix: string) =>
  b.requests.filter((r) => r.method() === method && new URL(r.url()).pathname.endsWith(suffix))

test('状態は先頭の大きなボタン。隣の「◯◯へ」で次の状態へ1回で進む', async ({ page }, testInfo) => {
  const backend = await open(page)
  await shot(page, testInfo, 'detail-top')
  const status = page.getByTestId('detail-status')
  await expect(status).toContainText('未着手')
  // 押せる大きさ（2.7.4）
  expect((await status.boundingBox())!.height).toBeGreaterThanOrEqual(44)

  await page.getByTestId('detail-next').click()
  await expect(status).toContainText('進行中')
  expect(sent(backend, 'POST', '/transition').at(-1)!.postDataJSON()).toEqual({ to: 'in_progress' })
  // 次は「レビュー中へ」。完了へは1回で進める入口を置かない
  await expect(page.getByTestId('detail-next')).toHaveText('レビュー中へ')
  await page.getByTestId('detail-next').click()
  await expect(status).toContainText('レビュー中')
  await expect(page.getByTestId('detail-next')).toHaveCount(0)
})

test('状態のボタンを押すとシートで選べる。許されない遷移は理由つきで押せない', async ({ page }, testInfo) => {
  const backend = await open(page)
  await page.getByTestId('detail-status').click()
  const sheet = page.getByTestId('status-sheet')
  await expect(sheet.locator('[data-status="done"]')).toBeDisabled()
  await expect(sheet).toContainText('完了条件が満たされていません')
  await shot(page, testInfo, 'detail-status-sheet')

  await sheet.locator('[data-status="review"]').click()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByTestId('detail-status')).toContainText('レビュー中')
  expect(sent(backend, 'POST', '/transition').at(-1)!.postDataJSON()).toEqual({ to: 'review' })
})

test('担当はメタの行からシートで選ぶ。実行者は破線の紫で人と区別する', async ({ page }, testInfo) => {
  const backend = await open(page)
  const agentChip = page.getByTestId('meta-agent').locator('.agent-chip')
  await expect(agentChip).toContainText('Claude Code 1')
  expect(await agentChip.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed')

  await page.getByTestId('meta-assignee').click()
  await shot(page, testInfo, 'detail-assignee-sheet')
  await page.getByTestId('assignee-sheet').locator(`[data-actor="${SUZUKI}"]`).click()
  await expect(page.getByTestId('assignee-sheet')).toHaveCount(0)
  await expect(page.getByTestId('meta-assignee')).toContainText('鈴木 一郎')
  const patch = sent(backend, 'PATCH', '/tickets/10').at(-1)!
  expect(patch.postDataJSON()).toEqual({ assignee_id: SUZUKI })
  // 直前の応答の version を If-Match に載せる（9.5.2。ETag の形で引用符つき）
  expect(patch.headers()['if-match']).toBe('"3"')

  // iPad 横は一覧の隣に開くので、一覧のカードも差し替わる
  if (layoutOf(page) === 'tablet-landscape') {
    await expect(page.locator('[data-testid="ticket-card"][data-seq="10"]')).toContainText('鈴木 一郎')
  }
})

test('コメント欄は画面の下に固定し、下部タブを隠す。書くと一覧の最後に出る', async ({ page }, testInfo) => {
  const backend = await open(page)
  await expect(page.getByTestId('mobile-tabbar')).toHaveCount(0)
  const composer = page.getByTestId('detail-composer')
  const vh = page.viewportSize()!.height
  const box = (await composer.boundingBox())!
  // 画面の下端に接している（ホームバーのセーフエリアは 0 の環境）
  expect(Math.abs(box.y + box.height - vh)).toBeLessThanOrEqual(1)

  // エージェントのコメントは破線の紫
  const agentBubble = page.getByTestId('comment').nth(1).locator('.b')
  expect(await agentBubble.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed')

  await expect(page.getByTestId('comment-send')).toBeDisabled()
  await page.getByTestId('comment-draft').fill('スマホから書きました')
  await page.getByTestId('comment-send').click()
  await expect(page.getByTestId('comment')).toHaveCount(3)
  await expect(page.getByTestId('comment').last()).toContainText('スマホから書きました')
  await expect(page.getByTestId('comment-draft')).toHaveValue('')
  expect(sent(backend, 'POST', '/comments').at(-1)!.postDataJSON()).toEqual({ body_md: 'スマホから書きました', kind: 'discussion' })
  // 書いたコメントが投稿欄に隠れない
  const last = (await page.getByTestId('comment').last().boundingBox())!
  expect(last.y + last.height).toBeLessThanOrEqual((await composer.boundingBox())!.y + 1)
  await shot(page, testInfo, 'detail-comment')
})

test('題名と説明は全画面のエディタで直す。変えた欄だけを送る', async ({ page }, testInfo) => {
  const backend = await open(page)
  await page.getByTestId('detail-edit').click()
  const editor = page.getByTestId('detail-editor')
  await expect(editor).toBeVisible()
  const box = (await editor.boundingBox())!
  const vp = page.viewportSize()!
  expect(box.width).toBe(vp.width)
  expect(box.height).toBe(vp.height)
  await shot(page, testInfo, 'detail-editor')

  // 空の題名は送らない
  await page.getByTestId('editor-title').fill('  ')
  await page.getByTestId('editor-save').click()
  await expect(page.getByTestId('editor-error')).toContainText('タイトルを入力してください')
  expect(sent(backend, 'PATCH', '/tickets/10')).toHaveLength(0)

  await page.getByTestId('editor-title').fill('題名を直した')
  await page.getByTestId('editor-save').click()
  await expect(editor).toHaveCount(0)
  await expect(page.getByTestId('detail-title')).toHaveText('題名を直した')
  expect(sent(backend, 'PATCH', '/tickets/10').at(-1)!.postDataJSON()).toEqual({ title: '題名を直した' })

  await page.getByTestId('detail-edit').click()
  await page.getByTestId('editor-body').fill('直した説明')
  await page.getByTestId('editor-save').click()
  await expect(page.getByTestId('detail-body')).toHaveText('直した説明')
  expect(sent(backend, 'PATCH', '/tickets/10').at(-1)!.postDataJSON()).toEqual({ body_md: '直した説明' })
})

test('予定はシート、優先度は端末のピッカー、完了条件は押して付け外す', async ({ page }) => {
  const backend = await open(page)
  await page.getByTestId('meta-schedule').click()
  await page.getByTestId('schedule-due').fill('2026-12-05')
  await page.getByTestId('schedule-save').click()
  await expect(page.getByTestId('schedule-sheet')).toHaveCount(0)
  await expect(page.getByTestId('meta-schedule')).toContainText('12')
  const due = sent(backend, 'PATCH', '/tickets/10').at(-1)!.postDataJSON() as Record<string, unknown>
  // 終日の期日は基準タイムゾーン（Asia/Tokyo）の翌日0時（7.5）
  expect(due).toEqual({ due_at: Date.UTC(2026, 11, 5, 15) })

  await page.getByTestId('meta-priority').selectOption('high')
  await expect.poll(() => sent(backend, 'PATCH', '/tickets/10').at(-1)!.postDataJSON()).toEqual({ priority: 'high' })
  await expect(page.getByTestId('meta-priority-value')).toHaveText('高')

  const box = page.getByTestId('detail-dod').getByRole('checkbox', { name: /コメントを書ける/ })
  await box.click()
  await expect(box).toHaveAttribute('aria-checked', 'true')
  expect(sent(backend, 'PATCH', '/dod/D2').at(-1)!.postDataJSON()).toEqual({ is_satisfied: true })
  await expect(detail(page).locator('.gh').filter({ hasText: '完了条件' })).toContainText('2/2')
})

test('子チケットと関連チケットは読むだけ。押すとその詳細を開く', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('detail-links')).toContainText('ガントの帯を描く')
  await expect(page.getByTestId('detail-pc-note')).toBeVisible()
  await page.getByTestId('detail-children').getByRole('link', { name: /子のチケット/ }).click()
  await expect(page).toHaveURL(/\/tickets\/13/)
  await expect(page.getByTestId('detail-title')).toHaveText('子のチケット')
})

test('閲覧だけの権限では、直す入口と投稿欄を出さない', async ({ page }) => {
  await open(page, [])
  await expect(page.getByTestId('detail-status')).toBeDisabled()
  await expect(page.getByTestId('detail-next')).toHaveCount(0)
  await expect(page.getByTestId('detail-edit')).toHaveCount(0)
  await expect(page.getByTestId('detail-composer')).toHaveCount(0)
  await expect(page.getByTestId('meta-priority')).toHaveCount(0)
  await expect(page.getByTestId('detail-dod').getByRole('checkbox').first()).toBeDisabled()
})

test('長い値の選択肢（実行モード）を途中で切らず、行のどこを押しても端末のピッカーが開く', async ({ page }) => {
  await open(page)
  const value = page.getByTestId('meta-mode-value')
  await expect(value).toHaveText('エージェントが下書きし、人が仕上げる')
  // 値の文字は箱からはみ出さない（長ければ折り返す）
  expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  // 透明な select が行全体を覆っている（押せる大きさ 44px 以上。2.7.4）
  const row = (await value.locator('xpath=..').boundingBox())!
  const pick = (await page.getByTestId('meta-mode').boundingBox())!
  expect(pick.width).toBeGreaterThanOrEqual(row.width - 1)
  expect(pick.height).toBeGreaterThanOrEqual(44)
})
