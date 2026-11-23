import { expect, test, type Page, type Route } from '@playwright/test'

// 二段の振り分けとドラッグ（GuiDesign.md 5.4「二段」「ドロップ先の見せ方」）。
//
// - 親がフィルタで一覧から欠けた子を、サーバの `on_stage` で振り分ける（pb-369）
// - 棚に戻ったエピックの配下も、ドラッグで段へ上げられる（pb-370）
// - 段をまたいで、開いている部分木の子の行へ落とすと、その根の直後へ入る（pb-370）

const actor = {
  id: '01K00000000000000000000000', kind: 'user', display_name: 'Test User',
  email: 'test@example.com', system_role: 'pb_administrator', locale: 'ja',
  timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false,
}
const todo = { key: 'todo', name: '未着手', category: 'todo', sort_order: 1 }
const doing = { key: 'in_progress', name: '進行中', category: 'in_progress', sort_order: 2 }

type Item = ReturnType<typeof ticket>

function ticket(
  seq: number, title: string,
  o: { parent?: number | null; staged?: boolean; onStage?: boolean; type?: string; status?: typeof todo; closed?: boolean } = {},
) {
  const staged = o.staged ?? false
  return {
    id: `01K0000000000000000000${String(seq).padStart(4, '0')}`, seq, type: o.type ?? 'task', title,
    status: o.status ?? todo, priority: null, assignee: null, reporter: actor, working_agent: null,
    parent_seq: o.parent ?? null, has_children: false, sort_key: `0|${seq}:`,
    staged_at: staged ? 1788220800000 : null, on_stage: o.onStage ?? staged,
    tags: [], sprint: null, estimate_point: null, estimate_hours: null, actual_hours: null,
    actual_point: null, actual_point_version: null,
    start_at: null, due_at: null, all_day: true, no_overlap: false, start_pinned: false, due_pinned: false,
    closed_at: o.closed ? 1788220800000 : null, version: 1,
    created_at: 1788220800000, updated_at: 1788220800000,
  }
}

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
}

/** `epics` は棚に戻ったものを含む全エピック。`retired=true` を付けた要求にだけ棚のものを返す */
async function mockBacklog(page: Page, items: Item[], epics: Item[] = []) {
  const moves: { seq: number; body: Record<string, unknown> }[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/api/v1/me') {
      await json(route, { actor, permissions: [], projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit'] }], expires_at: 4070908800000 })
    } else if (path === '/api/v1/projects/demo') {
      await json(route, { key: 'demo', name: 'Demo', members: [], workflow: { statuses: [todo, doing] } })
    } else if (path === '/api/v1/projects/demo/tickets' && request.method() === 'GET') {
      const list = url.searchParams.get('type') === 'epic'
        ? epics.filter((e) => url.searchParams.get('retired') === 'true' || e.closed_at === null)
        : items
      await json(route, { items: list, total: list.length, page: 1, per_page: 200, total_pages: 1 })
    } else if (/\/tickets\/\d+\/move$/.test(path) && request.method() === 'POST') {
      const seq = Number(path.split('/').at(-2))
      const body = request.postDataJSON() as Record<string, unknown>
      moves.push({ seq, body })
      const item = items.find((t) => t.seq === seq)!
      if (body.staged !== undefined) {
        item.staged_at = body.staged ? 1788220900000 : null
        item.on_stage = body.staged === true
      }
      item.version++
      await json(route, { seq, sort_key: item.sort_key, staged_at: item.staged_at, version: item.version, rebalanced: false })
    } else if (path.endsWith('/tags') || path.endsWith('/sprints')) {
      await json(route, { items: [] })
    } else {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
    }
  })
  return { moves }
}

const onstage = (page: Page) => page.locator('.group-section').first()
const backlog = (page: Page) => page.locator('.group-section').last()
const row = (page: Page, title: string) => page.locator('.row').filter({ has: page.getByRole('link', { name: title, exact: true }) })

test('親がフィルタで欠けたオンステージの子は、オンステージ段に出る', async ({ page }, testInfo) => {
  // seq 2 はオンステージの根（フィルタで一覧から外れた）。3 はその子で進行中。
  // 4 はバックログの根の子（親が外れた）。
  await mockBacklog(page, [
    ticket(1, 'バックログの根'),
    ticket(3, '進行中の子', { parent: 2, onStage: true, status: doing }),
    ticket(4, 'バックログの子', { parent: 5, onStage: false }),
  ])
  await page.goto('/p/demo/backlog?assignee=me')
  await expect(onstage(page).getByRole('link', { name: '進行中の子', exact: true })).toBeVisible()
  await expect(backlog(page).getByRole('link', { name: '進行中の子', exact: true })).toHaveCount(0)
  await expect(backlog(page).getByRole('link', { name: 'バックログの子', exact: true })).toBeVisible()
  await expect(backlog(page).getByRole('link', { name: 'バックログの根', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('split-orphan.png'), fullPage: true })
})

test('棚に戻ったエピックの配下を、ドラッグでオンステージへ上げられる', async ({ page }) => {
  const epic = ticket(9, '終わったエピック', { type: 'epic', closed: true })
  const { moves } = await mockBacklog(page, [
    ticket(1, 'オンステージの根', { staged: true }),
    ticket(2, '終わったエピックの子', { parent: 9 }),
  ], [epic])
  await page.goto('/p/demo/backlog')
  await expect(backlog(page).getByRole('link', { name: '終わったエピックの子', exact: true })).toBeVisible()
  await row(page, '終わったエピックの子').dragTo(onstage(page).locator('.section-head'))
  await expect.poll(() => moves.length).toBe(1)
  expect(moves[0]).toMatchObject({ seq: 2, body: { staged: true, position: 'first' } })
})

for (const [label, y] of [['上 1/4', 0.1], ['下 1/4', 0.9]] as const) {
  test(`段をまたいで部分木の子の行（${label}）へ落とすと、その根の直後へ入る`, async ({ page }, testInfo) => {
    const items = [
      ticket(1, 'オンステージの根', { staged: true }),
      ticket(2, '根の子A', { parent: 1, onStage: true }),
      ticket(3, '根の子B', { parent: 1, onStage: true }),
      ticket(4, '上げる行'),
    ]
    items[0].has_children = true
    const { moves } = await mockBacklog(page, items)
    await page.goto('/p/demo/backlog')
    await expect(onstage(page).locator('.row')).toHaveCount(3)

    const target = row(page, '根の子A')
    const box = (await target.boundingBox())!
    await row(page, '上げる行').dragTo(target, { targetPosition: { x: box.width / 2, y: box.height * y } })
    await expect.poll(() => moves.length).toBe(1)
    expect(moves[0]).toMatchObject({ seq: 4, body: { after_seq: 1, staged: true } })
    // 上げた行はオンステージ段の部分木の下に並ぶ
    await expect(onstage(page).getByRole('link', { name: '上げる行', exact: true })).toBeVisible()
    await expect(onstage(page).locator('.row').last()).toContainText('上げる行')
    await page.screenshot({ path: testInfo.outputPath(`cross-child-${y}.png`), fullPage: true })
  })
}

test('段をまたいで子の行の上で止めると、線は部分木の最終行の下端に出る', async ({ page }) => {
  const items = [
    ticket(1, 'オンステージの根', { staged: true }),
    ticket(2, '根の子A', { parent: 1, onStage: true }),
    ticket(3, '根の子B', { parent: 1, onStage: true }),
    ticket(4, '上げる行'),
  ]
  items[0].has_children = true
  await mockBacklog(page, items)
  await page.goto('/p/demo/backlog')
  await expect(onstage(page).locator('.row')).toHaveCount(3)
  // dragstart / dragover を直接送り、離す前の目印を読む
  const dt = await page.evaluateHandle(() => new DataTransfer())
  await row(page, '上げる行').dispatchEvent('dragstart', { dataTransfer: dt })
  const box = (await row(page, '根の子A').boundingBox())!
  await row(page, '根の子A').dispatchEvent('dragover', { dataTransfer: dt, clientX: box.x + 10, clientY: box.y + 2 })
  await expect(row(page, '根の子B')).toHaveClass(/drop-after/)
  await expect(row(page, '根の子A')).not.toHaveClass(/drop-before|drop-after/)
  await row(page, '上げる行').dispatchEvent('dragend', { dataTransfer: dt })
})

test('根を段へ上げると、配下も取り直しを待たずに一緒に動く', async ({ page }) => {
  const items = [
    ticket(1, 'オンステージの根', { staged: true }),
    ticket(2, '上げる親'),
    ticket(3, '一緒に動く子', { parent: 2 }),
  ]
  items[1].has_children = true
  const { moves } = await mockBacklog(page, items)
  await page.goto('/p/demo/backlog')
  await row(page, '上げる親').dragTo(row(page, 'オンステージの根'), { targetPosition: { x: 40, y: 2 } })
  await expect.poll(() => moves.length).toBe(1)
  expect(moves[0]).toMatchObject({ seq: 2, body: { before_seq: 1, staged: true } })
  await expect(onstage(page).getByRole('link', { name: '一緒に動く子', exact: true })).toBeVisible()
  await expect(backlog(page).locator('.row')).toHaveCount(0)
})
