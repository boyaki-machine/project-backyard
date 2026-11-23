import { expect, test, type Page, type Route } from '@playwright/test'

const actor = {
  id: '01K00000000000000000000000', kind: 'user', display_name: 'Test User',
  email: 'test@example.com', system_role: 'pb_administrator', locale: 'ja',
  timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false,
}
const status = { key: 'todo', name: '未着手', category: 'todo', sort_order: 1 }
const ticket = {
  id: '01K00000000000000000000001', seq: 1, type: 'task', title: '配置確認',
  status, priority: null, assignee: null, reporter: actor, working_agent: null,
  parent_seq: null, has_children: false, sort_key: '0|1:', staged_at: null,
  tags: [], sprint: null, estimate_point: 5, actual_point: 5,
  actual_point_version: 'actual-v0', estimate_hours: 8, actual_hours: 3.5,
  start_at: 1786201200000, due_at: 1786719600000, all_day: true, closed_at: null,
  version: 1, created_at: 1788220800000, updated_at: 1788220800000,
  body_md: '', parent: null, epic: null, children: [], dod: [], links: [], references: [],
  comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {},
}

async function reply(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
}

async function mockTicket(page: Page, locale: 'ja' | 'en') {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/v1/me') return reply(route, {
      actor: { ...actor, locale }, permissions: [],
      projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit', 'ticket.actual_point.edit'] }],
      features: { delegation: true }, expires_at: 4070908800000,
    })
    if (path === '/api/v1/projects/demo') return reply(route, {
      key: 'demo', name: 'Demo', members: [], workflow: { statuses: [status] },
    })
    if (path === '/api/v1/projects/demo/tickets/1') return reply(route, ticket)
    if (path === '/api/v1/projects/demo/tickets') return reply(route, {
      items: url.searchParams.get('type') === 'epic' ? [] : [ticket],
      total: 1, page: 1, per_page: 200, total_pages: 1,
    })
    if (path.endsWith('/tags') || path.endsWith('/sprints') || path.endsWith('/comments')) return reply(route, { items: [] })
    await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  })
}

// 開始・終了はメタ情報の末尾に1行、見積・実績は最下部の「作業実績」に2行で並ぶ（GuiDesign.md 5.5）
async function expectRows(labels: ReturnType<Page['locator']>, expected: string[]) {
  await expect(labels).toHaveText(expected)
  const boxes = await labels.evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect()
    return { x: box.x, y: box.y, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight }
  }))
  for (let row = 0; row < expected.length / 2; row++) {
    expect(boxes[row * 2].x).toBeLessThan(boxes[row * 2 + 1].x)
    expect(Math.abs(boxes[row * 2].y - boxes[row * 2 + 1].y)).toBeLessThan(2)
    for (const box of boxes.slice(row * 2, row * 2 + 2)) {
      expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight)
      expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth)
    }
    if (row > 0) expect(boxes[row * 2].y).toBeGreaterThan(boxes[(row - 1) * 2].y)
  }
  return boxes
}

test('開始・終了は上に1行、見積・実績は最下部の作業実績に2行2列で、見出しは折り返さない', async ({ page }, testInfo) => {
  for (const locale of ['ja', 'en'] as const) {
    for (const width of [1440, 900, 600]) {
      await page.setViewportSize({ width, height: 900 })
      await mockTicket(page, locale)
      await page.goto('/p/demo/tickets/1')
      const work = page.getByRole('region', { name: locale === 'ja' ? '作業実績' : 'Work effort', exact: true })
      const dates = await expectRows(
        page.locator('.detail-body > dl.meta .meta-item.measure dt'),
        locale === 'ja' ? ['開始', '終了'] : ['Start', 'End'],
      )
      const measures = await expectRows(
        work.locator('.meta-item.measure dt'),
        locale === 'ja'
          ? ['見積(point)', '実績(point)', '見積(時間)', '実績(時間)']
          : ['Estimate (points)', 'Actual (points)', 'Estimate (hours)', 'Actual Time (hours)'],
      )
      // 作業実績は説明・コメント・履歴より下にある
      const history = await page.getByRole('heading', { name: locale === 'ja' ? '履歴' : 'History', exact: true }).boundingBox()
      expect(history).not.toBeNull()
      expect(measures[0].y).toBeGreaterThan(history!.y)
      expect(dates[0].y).toBeLessThan(history!.y)
      // スコープ境界はエージェント向けなので、履歴と作業実績のあいだに置く
      const scope = await page.getByRole('heading', { name: locale === 'ja' ? 'スコープ境界' : 'Scope boundary', exact: true }).boundingBox()
      expect(scope).not.toBeNull()
      expect(scope!.y).toBeGreaterThan(history!.y)
      expect(scope!.y).toBeLessThan(measures[0].y)
      const shot = testInfo.outputPath(`ticket-detail-${locale}-${width}.png`)
      await page.screenshot({ path: shot, fullPage: true })
      await testInfo.attach(`ticket-detail-${locale}-${width}`, { path: shot, contentType: 'image/png' })
      // 作業実績はペインの中でスクロールした先にあるので、寄せてから撮る
      await work.scrollIntoViewIfNeeded()
      const bottom = testInfo.outputPath(`ticket-detail-work-${locale}-${width}.png`)
      await page.screenshot({ path: bottom })
      await testInfo.attach(`ticket-detail-work-${locale}-${width}`, { path: bottom, contentType: 'image/png' })
    }
  }
})
