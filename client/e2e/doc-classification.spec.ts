import { expect, test, type Page } from '@playwright/test'

/**
 * 文書の区分（`Design.md` 6.4.8、`GuiDesign.md` 5.9.1・5.9.7・5.10）。API はモックする。
 *
 * - Docs：区分を閲覧ペインで変え、憲章を誰かから隠すときは確認を出す。木に一般以外の札を出す
 * - 作成ダイアログ：既定の区分で始まり、見られないロールを知らせる
 * - ロールと権限：文書（内部・限定）は文書（一般）を超えられず、憲章を隠すと警告を出す
 * - 一般タブ：新しい文書の区分を保存の `PATCH` に含める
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

const ownerPerms = [
  'project.view', 'project.edit', 'role.manage', 'ticket.view',
  'doc.view', 'doc.edit', 'doc.internal.view', 'doc.internal.edit', 'doc.restricted.view', 'doc.restricted.edit',
]
const memberPerms = ['project.view', 'ticket.view', 'doc.view', 'doc.edit', 'doc.internal.view', 'doc.internal.edit']

const role = (role_key: string, display_name: string) => ({ role_key, display_name })
const classifications = (myPerms: string[]) => [
  { key: 'general', label: '一般', editable: myPerms.includes('doc.edit'), hidden_from: [] },
  { key: 'internal', label: '内部', editable: myPerms.includes('doc.internal.edit'),
    hidden_from: [role('project_viewer', '閲覧者')] },
  { key: 'restricted', label: '限定', editable: myPerms.includes('doc.restricted.edit'),
    hidden_from: [role('project_member', 'メンバー'), role('project_viewer', '閲覧者')] },
]

type DocRow = { path: string; slug: string; title: string; pack_mode: string; classification: string; version: number }

async function setupDocs(page: Page, myPerms: string[]) {
  const server = {
    docs: [
      { path: 'rules', slug: 'rules', title: '規約', pack_mode: 'full', classification: 'general', version: 1 },
      { path: 'notes', slug: 'notes', title: 'メモ', pack_mode: 'none', classification: 'general', version: 1 },
      { path: 'knowhow', slug: 'knowhow', title: 'ノウハウ', pack_mode: 'full', classification: 'internal', version: 1 },
    ] as DocRow[],
    patches: [] as { path: string; body: Record<string, unknown> }[],
    posts: [] as Record<string, unknown>[],
  }
  const item = (d: DocRow) => ({ id: `id-${d.slug}`, ...d, sort_order: 10, updated_at: 1787976720000, children: [] })
  const full = (d: DocRow) => ({
    ...item(d), parent_path: null, body_md: `${d.title}の本文`, outline: [],
    created_by: null, updated_by: null, created_at: 1787976720000,
  })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = decodeURIComponent(new URL(req.url()).pathname)
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === '/api/v1/me') {
      return reply({
        actor: { id: 'u1', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null,
          locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [],
        projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: myPerms }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo/docs' && req.method() === 'GET') {
      return reply({ classifications: classifications(myPerms), default_classification: 'internal', items: server.docs.map(item) })
    }
    if (path === '/api/v1/projects/demo/docs' && req.method() === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>
      server.posts.push(body)
      const d = { path: String(body.slug), slug: String(body.slug), title: String(body.title), pack_mode: 'outline',
        classification: String(body.classification ?? 'internal'), version: 1 }
      server.docs.push(d)
      return reply(full(d), 201)
    }
    const m = path.match(/^\/api\/v1\/projects\/demo\/docs\/([\w-]+)$/)
    if (m) {
      const d = server.docs.find((x) => x.path === m[1])
      if (!d) return reply({ error: { code: 'not_found', message: '文書が見つかりません' } }, 404)
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON() as Record<string, unknown>
        server.patches.push({ path: d.path, body })
        Object.assign(d, body, { version: d.version + 1 })
      }
      return reply(full(d))
    }
    return reply({ items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  return server
}

test('Docs：憲章を誰かから隠す区分の変更は確かめてから保存し、木に札を出す', async ({ page }) => {
  const server = await setupDocs(page, ownerPerms)
  await page.goto('/p/demo/docs/rules')
  const select = page.getByTestId('doc-classification')
  await expect(select).toHaveValue('general')
  // 木：一般以外の文書にだけ札が付く
  await expect(page.getByTestId('doc-tree-class')).toHaveText(['内部'])

  // 規約は憲章（全文）なので、限定へ移すとメンバーと閲覧者から隠れる。確認を出す
  await select.selectOption('restricted')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('メンバー・閲覧者は、この文書を見られなくなります')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  expect(server.patches).toHaveLength(0)
  await expect(select).toHaveValue('general')

  await select.selectOption('restricted')
  await page.getByRole('dialog').getByRole('button', { name: '区分を変える' }).click()
  await expect(select).toHaveValue('restricted')
  expect(server.patches).toEqual([{ path: 'rules', body: { classification: 'restricted' } }])
  await expect(page.getByTestId('doc-tree-class')).toHaveCount(2)
})

test('Docs：パックに載らない文書の区分は、確認なしで変える', async ({ page }) => {
  const server = await setupDocs(page, ownerPerms)
  await page.goto('/p/demo/docs/notes')
  await page.getByTestId('doc-classification').selectOption('restricted')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => server.patches.length).toBe(1)
})

test('Docs：編集できない区分は選べず、元の区分を編集できなければ選択そのものが無効', async ({ page }) => {
  await setupDocs(page, memberPerms)
  await page.goto('/p/demo/docs/rules')
  const select = page.getByTestId('doc-classification')
  await expect(select).toBeEnabled()
  await expect(select.locator('option[value="restricted"]')).toHaveAttribute('disabled', '')
  await expect(select.locator('option[value="internal"]')).not.toHaveAttribute('disabled', '')
})

test('作成ダイアログ：既定の区分で始まり、見られないロールを知らせて送る', async ({ page }) => {
  const server = await setupDocs(page, ownerPerms)
  await page.goto('/p/demo/docs')
  await page.getByRole('button', { name: '+ 文書を追加' }).first().click()
  const cls = page.getByTestId('doc-form-classification')
  await expect(cls).toHaveValue('internal')
  await expect(page.getByTestId('doc-form-class-warning')).toContainText('閲覧者はこの文書を見られません')
  await cls.selectOption('general')
  await expect(page.getByTestId('doc-form-class-warning')).toHaveCount(0)
  await cls.selectOption('restricted')
  await page.getByRole('dialog').locator('input').first().fill('新しい文書')
  await page.getByRole('dialog').locator('input.slug').fill('fresh')
  await page.getByRole('dialog').getByRole('button', { name: '追加', exact: true }).click()
  await expect.poll(() => server.posts.length).toBe(1)
  expect(server.posts[0]).toMatchObject({ slug: 'fresh', classification: 'restricted' })
})

// ── ロールと権限（5.9.7）──────────────────────────────────────

const docLevels = (view: string, edit: string) => [
  { key: 'none', label: 'なし', permissions: [] },
  { key: 'view', label: '見る', permissions: [view] },
  { key: 'edit', label: '編集', permissions: [view, edit] },
]
const columns = [
  { key: 'doc', label: '文書（一般）', requires_ticket_view: false, levels: docLevels('doc.view', 'doc.edit'), pack_documents: 3 },
  { key: 'doc_internal', label: '文書（内部）', requires_ticket_view: false, capped_by: 'doc',
    levels: docLevels('doc.internal.view', 'doc.internal.edit'), pack_documents: 2 },
  { key: 'doc_restricted', label: '文書（限定）', requires_ticket_view: false, capped_by: 'doc',
    levels: docLevels('doc.restricted.view', 'doc.restricted.edit'), pack_documents: 0 },
]
const defaults: Record<string, Record<string, string>> = {
  project_owner: { doc: 'edit', doc_internal: 'edit', doc_restricted: 'edit' },
  project_manager: { doc: 'edit', doc_internal: 'edit', doc_restricted: 'edit' },
  project_member: { doc: 'edit', doc_internal: 'edit', doc_restricted: 'none' },
  project_viewer: { doc: 'view', doc_internal: 'none', doc_restricted: 'none' },
}
const names: Record<string, string> = {
  project_owner: 'プロジェクトオーナー', project_manager: 'プロジェクトマネージャ', project_member: 'メンバー', project_viewer: '閲覧者',
}

async function setupSettings(page: Page) {
  const server = { patches: [] as Record<string, unknown>[] }
  const project = () => ({
    key: 'demo', name: 'Demo', description: null, status: 'active', timezone: 'Asia/Tokyo',
    default_doc_classification: 'general', version: 1, settings: {}, members: [], my_permissions: ownerPerms,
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
        projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ownerPerms }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo' && req.method() === 'PATCH') {
      const body = req.postDataJSON() as Record<string, unknown>
      server.patches.push(body)
      return reply({ ...project(), ...body, version: 2 })
    }
    if (path === '/api/v1/projects/demo') return reply(project())
    if (path === '/api/v1/projects/demo/role-table') {
      return reply({
        columns,
        rows: Object.keys(defaults).map((r) => ({
          role_key: r, display_name: names[r], editable: true, cells: defaults[r], defaults: defaults[r],
        })),
      })
    }
    if (path === '/api/v1/roles') return reply({ items: [] })
    return reply({ items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  await page.goto('/p/demo/settings')
  return server
}

const cell = (page: Page, r: string, col: string) =>
  page.locator(`.role-table tr[data-role="${r}"] td[data-col="${col}"] select`)

test('ロールと権限：内部・限定は一般を超えられず、一般を下げると一緒に下がり、憲章を隠すと警告する', async ({ page }) => {
  await setupSettings(page)
  await page.getByRole('tab', { name: 'ロールと権限' }).click()
  await expect(page.locator('.role-table')).toBeVisible()

  // 閲覧者は一般が「見る」なので、内部・限定は「編集」を選べない
  await expect(cell(page, 'project_viewer', 'doc_internal').locator('option[value="edit"]')).toBeDisabled()
  await expect(cell(page, 'project_viewer', 'doc_internal').locator('option[value="view"]')).toBeEnabled()
  await expect(page.getByTestId('charter-warning')).toHaveCount(0)

  // メンバーの一般を「見る」へ下げると、内部も「見る」へ下がる
  await cell(page, 'project_member', 'doc').selectOption('view')
  await expect(cell(page, 'project_member', 'doc_internal')).toHaveValue('view')
  await expect(page.getByTestId('charter-warning')).toHaveCount(0)

  // 内部を「なし」にすると、内部の憲章2件が見えなくなると警告する（止めない）
  await cell(page, 'project_member', 'doc_internal').selectOption('none')
  await expect(page.getByTestId('charter-warning')).toHaveText(
    ['⚠ メンバーは、文書（内部）の憲章 2 件を見られなくなります。メンバーの人のエージェントは、その規約を知らずに動きます'])
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
})

test('一般タブ：新しい文書の区分を保存の PATCH に含める', async ({ page }) => {
  const server = await setupSettings(page)
  const select = page.getByTestId('default-doc-classification')
  await expect(select).toHaveValue('general')
  await select.selectOption('internal')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => server.patches.length).toBe(1)
  expect(server.patches[0]).toEqual({ default_doc_classification: 'internal' })
})
