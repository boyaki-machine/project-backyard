import { expect, test, type Page } from '@playwright/test'

/**
 * プロジェクト設定「ロールと権限」タブ（`GuiDesign.md` 5.9.7、`ApiDesign.md` 5.9）。API はモックする。
 *
 * 列と段階は応答（`columns`）から組む。選べない段階（付与の上限・組み合わせ）は選択肢を無効にし、
 * 既定から変えたマスに印を付ける。
 */

const browserErrors = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  browserErrors.set(page, errors)
  page.on('pageerror', (error) => errors.push(error.message))
})
test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page) ?? []).toEqual([])
})

const ticketEdit = ['ticket.view', 'ticket.edit', 'ticket.transition', 'ticket.self_edit', 'ticket.reference.edit', 'comment.create', 'comment.edit_own']
const columns = [
  { key: 'ticket', label: 'チケット', requires_ticket_view: false, levels: [
    { key: 'none', label: 'なし', permissions: [] }, { key: 'view', label: '見る', permissions: ['ticket.view'] },
    { key: 'edit', label: '編集', permissions: ticketEdit }] },
  { key: 'ticket_create', label: '起票', requires_ticket_view: true, levels: [
    { key: 'off', label: '不可', permissions: [] }, { key: 'on', label: '可', permissions: ['ticket.create'] }] },
  { key: 'plan', label: '予定・計画', requires_ticket_view: true, levels: [
    { key: 'none', label: 'なし', permissions: [] }, { key: 'view', label: '見る', permissions: ['plan.view'] },
    { key: 'edit', label: '編集', permissions: ['plan.view', 'ticket.plan.edit', 'schedule_baseline.create'] }] },
  { key: 'analytics', label: '進捗分析', requires_ticket_view: false, levels: [
    { key: 'none', label: 'なし', permissions: [] }, { key: 'view', label: '見る', permissions: ['analytics.view'] }] },
  { key: 'activity', label: '活動履歴', requires_ticket_view: true, levels: [
    { key: 'none', label: 'なし', permissions: [] }, { key: 'view', label: '見る', permissions: ['activity.view'] }] },
  { key: 'doc', label: '文書', requires_ticket_view: false, levels: [
    { key: 'none', label: 'なし', permissions: [] }, { key: 'view', label: '見る', permissions: ['doc.view'] },
    { key: 'edit', label: '編集', permissions: ['doc.view', 'doc.edit'] }] },
  { key: 'agent', label: 'エージェントを使う', requires_ticket_view: true, levels: [
    { key: 'off', label: '不可', permissions: [] }, { key: 'on', label: '可', permissions: ['agent.run'] }] },
]
const full = { ticket: 'edit', ticket_create: 'on', plan: 'edit', analytics: 'view', activity: 'view', doc: 'edit', agent: 'on' }
const defaults: Record<string, Record<string, string>> = {
  project_owner: { ...full },
  project_manager: { ...full },
  project_member: { ...full, plan: 'view' },
  project_viewer: { ticket: 'view', ticket_create: 'off', plan: 'view', analytics: 'view', activity: 'view', doc: 'view', agent: 'off' },
}
const names: Record<string, string> = {
  project_owner: 'プロジェクトオーナー', project_manager: 'プロジェクトマネージャ', project_member: 'メンバー', project_viewer: '閲覧者',
}
const ownerPerms = [
  'project.view', 'project.edit', 'role.manage', 'plan.view', 'analytics.view', 'activity.view', ...ticketEdit,
  'ticket.create', 'ticket.plan.edit', 'schedule_baseline.create', 'doc.view', 'doc.edit', 'agent.run',
]
// PM は project.edit を持たない（オーナーの行に触れない）。ここでは doc.edit も外されている
const pmPerms = ownerPerms.filter((p) => p !== 'project.edit' && p !== 'doc.edit')

async function setup(page: Page, myPermissions: string[]) {
  const server = {
    cells: JSON.parse(JSON.stringify(defaults)) as Record<string, Record<string, string>>,
    puts: [] as { role: string; cells: Record<string, string> }[],
  }
  const table = () => ({
    columns,
    rows: Object.keys(defaults).map((role) => ({
      role_key: role, display_name: names[role],
      editable: role !== 'project_owner' || myPermissions.includes('project.edit'),
      cells: server.cells[role], defaults: defaults[role],
    })),
  })
  const project = () => ({
    key: 'demo', name: 'Demo', description: null, status: 'active', timezone: 'Asia/Tokyo', version: 1,
    settings: {}, members: [], my_permissions: myPermissions,
    workflow: { key: 'simple', name: 'シンプル', statuses: [] },
  })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === '/api/v1/me') {
      return reply({
        actor: { id: 'u1', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null,
          locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [],
        projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: myPermissions }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') return reply(project())
    if (path === '/api/v1/projects/demo/role-table') return reply(table())
    const m = path.match(/^\/api\/v1\/projects\/demo\/role-table\/(\w+)$/)
    if (m && req.method() === 'PUT') {
      const body = req.postDataJSON() as { cells: Record<string, string> }
      server.puts.push({ role: m[1], cells: body.cells })
      server.cells[m[1]] = { ...defaults[m[1]], ...body.cells }
      return reply(table())
    }
    if (path === '/api/v1/roles') return reply({ items: [] })
    return reply({ items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  await page.goto('/p/demo/settings')
  await page.getByRole('tab', { name: 'ロールと権限' }).click()
  await expect(page.locator('.role-table')).toBeVisible()
  return server
}

const cell = (page: Page, role: string, col: string) =>
  page.locator(`.role-table tr[data-role="${role}"] td[data-col="${col}"]`)

test('列と行を応答から組み、マスを変えると印が付き、保存で変えた行だけを送る', async ({ page }) => {
  const server = await setup(page, ownerPerms)
  await expect(page.locator('.role-table thead th')).toHaveText(
    ['ロール', 'チケット', '起票', '予定・計画', '進捗分析', '活動履歴', '文書', 'エージェントを使う', '操作'])
  await expect(page.locator('.role-table tbody tr')).toHaveCount(4)
  await expect(page.locator('.role-table tbody tr[data-role="project_evaluator"]')).toHaveCount(0)

  const agent = cell(page, 'project_viewer', 'agent')
  await expect(agent.locator('.mark.on')).toHaveCount(0)
  await agent.locator('select').selectOption('on')
  await expect(agent.locator('.mark.on')).toHaveCount(1)
  const resetButton = page.locator('tr[data-role="project_viewer"]').getByRole('button', { name: '既定に戻す' })
  await expect(resetButton).toBeVisible()

  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '保存しました' })).toBeVisible()
  expect(server.puts).toHaveLength(1)
  expect(server.puts[0]).toMatchObject({ role: 'project_viewer', cells: { agent: 'on' } })

  // 既定に戻して保存すると、行は既定に戻り、印が消える
  await resetButton.click()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(agent.locator('.mark.on')).toHaveCount(0)
  expect(server.puts[1]).toMatchObject({ role: 'project_viewer', cells: defaults.project_viewer })
})

test('PM にはオーナーの行を選ばせず、自分が持たない権限の段階を無効にする', async ({ page }) => {
  await setup(page, pmPerms)
  await expect(cell(page, 'project_owner', 'doc').locator('select')).toHaveCount(0)
  await expect(cell(page, 'project_owner', 'doc')).toContainText('編集')
  // メンバーの文書（今は編集）：見る・なしへ下げると doc.edit を外すことになり、PM は持たない
  const doc = cell(page, 'project_member', 'doc').locator('select')
  await expect(doc.locator('option[value="view"]')).toBeDisabled()
  await expect(doc.locator('option[value="none"]')).toBeDisabled()
  // 持つ権限の列は選べる
  await expect(cell(page, 'project_viewer', 'agent').locator('option[value="on"]')).toBeEnabled()
})

test('チケットを「なし」にすると、依存する列も下がり、上の段階を選べなくなる', async ({ page }) => {
  await setup(page, ownerPerms)
  await cell(page, 'project_viewer', 'ticket').locator('select').selectOption('none')
  for (const col of ['plan', 'activity']) {
    await expect(cell(page, 'project_viewer', col).locator('select')).toHaveValue('none')
    await expect(cell(page, 'project_viewer', col).locator('option[value="view"]')).toBeDisabled()
  }
  await expect(cell(page, 'project_viewer', 'agent').locator('option[value="on"]')).toBeDisabled()
  // 進捗分析と文書は独立
  await expect(cell(page, 'project_viewer', 'analytics').locator('select')).toHaveValue('view')
  await expect(cell(page, 'project_viewer', 'doc').locator('select')).toHaveValue('view')
  await expect(page.getByRole('status').filter({ hasText: 'チケットを見られないロールは' })).toBeVisible()
})

test('role.manage を持たない人にはタブを出さない', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const reply = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    const perms = ['project.view', 'project.edit', 'ticket.view']
    if (path === '/api/v1/me') {
      return reply({
        actor: { id: 'u1', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null,
          locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [], projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: perms }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') {
      return reply({ key: 'demo', name: 'Demo', description: null, status: 'active', timezone: 'Asia/Tokyo', version: 1,
        settings: {}, members: [], my_permissions: perms, workflow: { key: 'simple', name: 'シンプル', statuses: [] } })
    }
    return reply({ items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  await page.goto('/p/demo/settings')
  await expect(page.getByRole('tab', { name: '一般' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'ロールと権限' })).toHaveCount(0)
})

for (const width of [1440, 390]) {
  test(`狭い窓でもページは横に溢れず、表だけが横にスクロールする（${width}px）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await setup(page, ownerPerms)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    await page.locator('.role-table').screenshot({ path: test.info().outputPath(`role-table-${width}.png`) })
    await page.screenshot({ path: test.info().outputPath(`role-table-page-${width}.png`) })
  })
}
