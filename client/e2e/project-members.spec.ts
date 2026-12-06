import { expect, test, type Page } from '@playwright/test'

// メンバータブ（GuiDesign.md 5.9.2。pb-386）：プロジェクト側の口（ApiDesign.md 6.8.1）で、
// 1人に複数のロールを付ける。付与の上限（Design.md 6.4.3）で付けられないロールは disabled。

const browserErrors = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  browserErrors.set(page, errors)
  page.on('pageerror', error => errors.push(error.message))
})
test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page) ?? []).toEqual([])
})

const ROLE_KEYS = ['project_owner', 'project_manager', 'project_member', 'project_viewer', 'project_evaluator']
const ROLE_NAMES = ['プロジェクトオーナー', 'プロジェクトマネージャ', 'メンバー', '閲覧者', '評価者']
const PM_PERMS = ['project.view', 'project.membership.manage', 'project.planning.manage', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit', 'doc.view']
const ROLE_PERMS: Record<string, string[]> = {
  project_owner: [...PM_PERMS, 'project.edit'],
  project_manager: PM_PERMS,
  project_member: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit', 'doc.view'],
  project_viewer: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'doc.view'],
  project_evaluator: ['contribution.view'],
}

/** 見る人のロール（'pm' は PM、'member' は管理できないメンバー） */
async function setup(page: Page, as: 'pm' | 'member' = 'pm', fail = false) {
  const requests: { method: string; path: string; body?: any }[] = []
  const myRoles = as === 'pm' ? ['project_manager'] : ['project_member']
  const myPerms = as === 'pm' ? PM_PERMS : ROLE_PERMS.project_member
  let members = [
    { actor_id: 'owner', kind: 'user', display_name: 'オーナー', email: 'owner@example.com', roles: ['project_owner', 'project_evaluator'], joined_at: 1788080592000 },
    { actor_id: 'existing', kind: 'user', display_name: '既存メンバー', email: 'existing@example.com', roles: ['project_member'], joined_at: 1788080592000 },
  ]
  const roles = ROLE_KEYS.map((key, i) => ({ key, scope: 'project', display_name: ROLE_NAMES[i], description: '', is_builtin: false, sort_order: i, permissions: ROLE_PERMS[key] }))
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname, method = route.request().method()
    let body: unknown = { items: [] }, status = 200
    if (path === '/api/v1/me') body = { actor: { id: 'me', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false }, permissions: [], projects: [{ key: 'demo', name: 'Demo', roles: myRoles, permissions: myPerms }], expires_at: 4070908800000 }
    if (path === '/api/v1/projects/demo') body = { key: 'demo', name: 'Demo', status: 'active', timezone: 'Asia/Tokyo', members, workflow: { id: 'workflow', name: '検証', statuses: [] }, settings: {}, my_roles: myRoles, my_permissions: myPerms, version: 1 }
    if (path === '/api/v1/roles') body = { items: roles }
    if (path === '/api/v1/projects/demo/member-candidates') {
      requests.push({ method, path })
      body = { items: [{ id: 'new', display_name: '追加メンバー', email: 'new@example.com' }] }
    }
    const member = /\/projects\/demo\/members\/([^/]+)$/.exec(path)
    if (member) {
      const request = method === 'PUT' ? route.request().postDataJSON() : undefined
      requests.push({ method, path, body: request })
      if (fail) { status = 403; body = { error: { code: 'forbidden', message: '変更できません', details: [] } } }
      else if (method === 'DELETE') { members = members.filter(m => m.actor_id !== member[1]); status = 204; body = undefined }
      else {
        const found = members.find(m => m.actor_id === member[1])
        if (found) found.roles = request.roles
        else members.push({ actor_id: 'new', kind: 'user', display_name: '追加メンバー', email: 'new@example.com', roles: request.roles, joined_at: 1788080592000 })
        body = {}
      }
    }
    await route.fulfill({ status, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body) })
  })
  await page.goto('/p/demo/settings')
  if (as === 'member') return requests
  await page.getByRole('tab', { name: 'メンバー', exact: true }).click()
  return requests
}

for (const width of [1366, 768]) {
  test(`PM が追加・ロール変更・削除をメンバータブで行う ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const requests = await setup(page)

    // 評価者は枠で目立たせ、全ロールを並べる（5.9.2）
    await expect(page.locator('.role-name.evaluator')).toHaveText('評価者')
    // PM はオーナー（自分が持たない権限を含む）を外せない
    await expect(page.getByRole('button', { name: 'オーナー をメンバーから削除', exact: true })).toBeDisabled()

    // [+ メンバーを追加] は表の上の右端に、文言の幅で置く（5.9.2）。横幅いっぱいだと見出しに見える
    const addButton = page.getByRole('button', { name: '+ メンバーを追加', exact: true })
    const [btn, block] = await Promise.all([
      addButton.boundingBox(),
      page.locator('[role="tabpanel"] .block').first().boundingBox(),
    ])
    expect(btn!.width).toBeLessThan(block!.width / 2)
    expect(block!.x + block!.width - (btn!.x + btn!.width)).toBeLessThan(40)
    const tableTop = (await page.locator('[role="tabpanel"] table').first().boundingBox())!.y
    expect(btn!.y + btn!.height).toBeLessThanOrEqual(tableTop)

    await addButton.click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox').fill('追加')
    await dialog.getByRole('button', { name: '検索', exact: true }).click()
    await dialog.getByLabel('ユーザー', { exact: true }).selectOption('new')
    // 既定はメンバー。オーナーと評価者は付けられない（付与の上限）
    await expect(dialog.getByRole('checkbox', { name: /^メンバー/ })).toBeChecked()
    await expect(dialog.getByRole('checkbox', { name: /^プロジェクトオーナー/ })).toBeDisabled()
    await expect(dialog.getByRole('checkbox', { name: /^評価者/ })).toBeDisabled()
    await expect(dialog.getByText('あなたが持たない権限を含むため付けられません').first()).toBeVisible()
    const fields = await dialog.locator('input, select').evaluateAll(els => els.map(el => { const b = el.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth }))
    expect(fields.every(Boolean)).toBe(true)
    await page.screenshot({ path: info.outputPath(`add-${width}.png`), fullPage: true })
    await dialog.getByRole('button', { name: '追加', exact: true }).click()
    await expect(page.getByRole('cell', { name: '追加メンバー', exact: true })).toBeVisible()

    // ロールを複数にする（メンバー＋閲覧者）
    await page.getByRole('button', { name: '追加メンバー のロールを変更', exact: true }).click()
    await page.getByRole('dialog').getByRole('checkbox', { name: /^閲覧者/ }).check()
    await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByRole('row', { name: /追加メンバー/ })).toContainText('閲覧者')
    await page.screenshot({ path: info.outputPath(`members-${width}.png`), fullPage: true })

    await page.getByRole('button', { name: '追加メンバー をメンバーから削除', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText('ユーザーアカウントは残ります')
    await page.getByRole('button', { name: '削除する', exact: true }).click()
    await expect(page.getByRole('cell', { name: '追加メンバー', exact: true })).toHaveCount(0)
    expect(requests.filter(r => r.method === 'PUT').map(r => r.body.roles)).toEqual([['project_member'], ['project_member', 'project_viewer']])
    expect(requests.filter(r => r.method === 'DELETE')).toHaveLength(1)
  })
}

test('所属を管理できないメンバーはプロジェクト設定に入れず、候補APIを呼ばない', async ({ page }) => {
  // プロジェクト設定はオーナーと PM の画面（routes.ts。DbDesign.md 6.36）。メンバーは 403 へ送る
  const requests: string[] = []
  page.on('request', (r) => { if (r.url().includes('/member-candidates') || r.url().includes('/members/')) requests.push(r.url()) })
  await setup(page, 'member').catch(() => undefined)
  await expect(page).toHaveURL(/\/403$/)
  expect(requests).toHaveLength(0)
})

test('更新拒否時は元のロールと一覧を保ちエラーを表示する', async ({ page }) => {
  await setup(page, 'pm', true)
  await page.getByRole('button', { name: '既存メンバー のロールを変更', exact: true }).click()
  await page.getByRole('dialog').getByRole('checkbox', { name: /^閲覧者/ }).check()
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('変更できません')
  await page.getByRole('dialog').getByRole('button', { name: 'キャンセル', exact: true }).click()
  await expect(page.getByRole('row', { name: /既存メンバー/ })).not.toContainText('閲覧者')
  await expect(page.getByText('メンバー情報を更新しました')).toHaveCount(0)
  await page.getByRole('button', { name: '既存メンバー をメンバーから削除', exact: true }).click()
  await page.getByRole('button', { name: '削除する', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('cell', { name: '既存メンバー', exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('変更できません')
})
