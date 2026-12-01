import { expect, test, type Locator, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * ユーザー詳細の編集（`/admin/users/:id`、`GuiDesign.md` 5.6.2、`ApiDesign.md` 6.4・6.4.1・6.8。実サーバ）。
 *
 * - 境界：表示名は 60 字で止まり、61 字目は打てない。60 字は保存して読み直しても残る。空白だけでは保存できない。API は 61 字を 422
 * - 操作：基本情報の編集 → キャンセルで元に戻る、メールの変更と重複（409 の理由が出てブロックが閉じない）、
 *   システムロールの変更が読み直しても残る、プロジェクトの権限の追加 → 変更 → 削除
 *
 * 一覧からの作成・無効化・特殊文字は `admin-users`、ロールの出し分けは `system-roles` が見ている。
 * 使い捨てのユーザとプロジェクトを作り、最後に消して数える。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-udetail-'
let admin: Page
let userId = ''
let otherEmail = ''
let key = ''

async function csrf(p: Page) {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

interface User { display_name: string; email: string; system_role: string | null; project_memberships: { project_key: string; roles: string[] }[] }
async function readUser(): Promise<User> {
  return (await (await api(admin).get(`/api/v1/admin/users/${userId}`)).json()) as User
}

const jp = (n: number) => 'あいうえおかきくけこ'.repeat(Math.ceil(n / 10)).slice(0, n)

function basic(): Locator {
  return admin.locator('section.block').filter({ has: admin.getByRole('heading', { name: '基本情報' }) })
}

async function openDetail(): Promise<void> {
  await admin.goto(`/admin/users/${userId}`)
  await expect(basic()).toBeVisible()
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
  const h = await csrf(admin)
  const stamp = Date.now()
  const u = await api(admin).post('/api/v1/admin/users', { headers: h, data: { display_name: `${PREFIX}本人`, email: `${PREFIX}${stamp}@example.com`, password_mode: 'generate' } })
  expect(u.status(), await u.text()).toBe(201)
  userId = ((await u.json()) as { id: string }).id
  // 重複の相手
  otherEmail = `${PREFIX}other-${stamp}@example.com`
  expect((await api(admin).post('/api/v1/admin/users', { headers: h, data: { display_name: `${PREFIX}相手`, email: otherEmail, password_mode: 'generate' } })).status()).toBe(201)
  key = `udt${stamp.toString(36)}${test.info().workerIndex}`
  expect((await api(admin).post('/api/v1/projects', { headers: h, data: { key, name: `${PREFIX}権限の付け先`, workflow_template: 'simple' } })).status()).toBe(201)
})

test.afterAll(async () => {
  if (!admin) return
  test.setTimeout(120_000)
  const h = await csrf(admin)
  const found = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}&per_page=100`)).json()) as { items: { id: string }[] }
  for (const u of found.items) expect((await api(admin).delete(`/api/v1/admin/users/${u.id}`, { headers: h })).status()).toBe(204)
  const left = (await (await api(admin).get(`/api/v1/admin/users?kind=user&q=${PREFIX}`)).json()) as { items: unknown[] }
  expect(left.items).toHaveLength(0)
  if (key) {
    await api(admin).post(`/api/v1/projects/${key}/archive`, { headers: h })
    expect((await api(admin).delete(`/api/v1/projects/${key}`, { headers: h, data: { confirm_key: key } })).status()).toBe(204)
    expect((await api(admin).get(`/api/v1/projects/${key}`)).status()).toBe(404)
  }
  await admin.context().close()
})

test('境界：表示名は 60 字で止まり 61 字目は打てず、60 字は保存して読み直しても残る。空白だけでは保存できず、API は 61 字を 422', async () => {
  await openDetail()
  await basic().getByRole('button', { name: '編集' }).click()
  const name = basic().locator('input[name="display_name"]')
  const save = basic().getByRole('button', { name: '保存', exact: true })

  await name.fill('　 ')
  await expect(save).toBeDisabled()
  await expect(basic().locator('.detail')).toContainText('表示名を入力してください')

  await name.fill(jp(61))
  await expect(name).toHaveValue(jp(60))
  await save.click()
  await expect(basic().getByRole('status')).toHaveText('✓ 保存しました')
  await admin.reload()
  // dd には頭文字のアバターも入るので「含む」で見る。字数の厳密な比較はサーバの値で行う
  await expect(basic().locator('dd').first()).toContainText(jp(60))
  expect((await readUser()).display_name).toBe(jp(60))

  // 画面を迂回しても 61 字は通らない
  const cur = (await (await api(admin).get(`/api/v1/admin/users/${userId}`)).json()) as { version: number }
  const r = await api(admin).patch(`/api/v1/admin/users/${userId}`, { headers: { ...(await csrf(admin)), 'If-Match': `"${cur.version}"` }, data: { display_name: jp(61) } })
  expect(r.status()).toBe(422)
  expect((await readUser()).display_name).toBe(jp(60))
})

test('操作：編集 → キャンセルで元の表示に戻り、何も送らない', async () => {
  await openDetail()
  const before = await readUser()
  await basic().getByRole('button', { name: '編集' }).click()
  await basic().locator('input[name="display_name"]').fill(`${PREFIX}送らない名前`)
  await basic().locator('input[name="email"]').fill(`${PREFIX}not-sent@example.com`)
  let sent = 0
  admin.on('request', (req) => { if (req.method() === 'PATCH' && req.url().includes(`/admin/users/${userId}`)) sent++ })
  await basic().getByRole('button', { name: 'キャンセル' }).click()
  await expect(basic().locator('input[name="display_name"]')).toHaveCount(0)
  await expect(basic().locator('dd').nth(0)).toContainText(before.display_name)
  await expect(basic().locator('dd').nth(1)).toHaveText(before.email)
  // もう一度開くと、入力欄は保存済みの値から始まる
  await basic().getByRole('button', { name: '編集' }).click()
  await expect(basic().locator('input[name="display_name"]')).toHaveValue(before.display_name)
  await basic().getByRole('button', { name: 'キャンセル' }).click()
  expect(sent).toBe(0)
  expect(await readUser()).toMatchObject({ display_name: before.display_name, email: before.email })
})

test('操作：メールの重複は 409 の理由が出て編集のまま残り、別のアドレスなら保存され読み直しても残る', async () => {
  await openDetail()
  await basic().getByRole('button', { name: '編集' }).click()
  const email = basic().locator('input[name="email"]')
  await email.fill(otherEmail)
  const res = admin.waitForResponse((r) => r.url().endsWith(`/api/v1/admin/users/${userId}`) && r.request().method() === 'PATCH')
  await basic().getByRole('button', { name: '保存', exact: true }).click()
  expect((await res).status()).toBe(409)
  await expect(email).toBeVisible()
  await expect(basic().locator('.detail, [role="alert"]').first()).toBeVisible()
  expect((await readUser()).email).not.toBe(otherEmail)

  const next = `${PREFIX}changed-${Date.now()}@example.com`
  await email.fill(next)
  await basic().getByRole('button', { name: '保存', exact: true }).click()
  await expect(basic().getByRole('status')).toHaveText('✓ 保存しました')
  await admin.reload()
  await expect(basic().locator('dd').nth(1)).toHaveText(next)
  expect((await readUser()).email).toBe(next)
})

test('操作：システムロールを変えて保存すると、読み直しても残る。なしへ戻せる', async () => {
  await openDetail()
  const block = admin.locator('section.block').filter({ has: admin.getByRole('heading', { name: 'システムロール' }) })
  const save = block.getByRole('button', { name: '保存', exact: true })
  await expect(save).toBeDisabled() // 変えていない間は押せない
  await block.locator('input[name="system_role"][value="pb_operator"]').check()
  await save.click()
  await expect(block.getByRole('status')).toHaveText('✓ 保存しました')
  await admin.reload()
  await expect(block.locator('input[name="system_role"][value="pb_operator"]')).toBeChecked()
  expect((await readUser()).system_role).toBe('pb_operator')

  // 「なし」は value を持たない radio（:value="null"）
  await block.locator('input[name="system_role"]').first().check()
  await save.click()
  await expect(block.getByRole('status')).toHaveText('✓ 保存しました')
  expect((await readUser()).system_role).toBeNull()
})

test('操作：プロジェクトの権限を追加 → ロールを変更 → 削除。どれも読み直しても残る', async () => {
  await openDetail()
  const block = admin.locator('section.block').filter({ has: admin.getByRole('heading', { name: 'プロジェクトごとの権限' }) })
  const row = block.locator('tbody tr').filter({ hasText: key })
  await expect(row).toHaveCount(0)

  // 追加：プロジェクトとロールを選ぶまで押せない
  await block.getByRole('button', { name: '+ 追加' }).click()
  const add = admin.getByRole('dialog', { name: 'プロジェクトの権限を追加' })
  const submit = add.getByRole('button', { name: '追加', exact: true })
  await expect(submit).toBeDisabled()
  await add.locator('select[name="project_key"]').selectOption(key)
  await add.locator('input[name="roles"][value="project_member"]').check()
  await submit.click()
  await expect(add).toHaveCount(0)
  await expect(block.getByRole('status')).toContainText(`${key} の権限を追加しました`)
  await expect(row).toHaveCount(1)

  // 変更：ロールのモーダルで丸ごと選び直す。全部外すと保存できない
  await row.getByRole('button', { name: `${key} のロール` }).click()
  const edit = admin.getByRole('dialog', { name: `${key} のロール` })
  await edit.locator('input[name="roles"][value="project_member"]').uncheck()
  await expect(edit.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
  await edit.locator('input[name="roles"][value="project_viewer"]').check()
  await edit.locator('input[name="roles"][value="project_manager"]').check()
  await edit.getByRole('button', { name: '保存', exact: true }).click()
  await expect(block.getByRole('status')).toContainText(`${key} のロールを`)
  await admin.reload()
  await expect(row.locator('.role-names')).not.toHaveText('')
  const mine = (await readUser()).project_memberships.find((m) => m.project_key === key)
  expect(mine?.roles.sort()).toEqual(['project_manager', 'project_viewer'])

  // 削除
  await row.getByRole('button', { name: '削除' }).click()
  await expect(block.getByRole('status')).toContainText(`${key} の権限を削除しました`)
  await expect(row).toHaveCount(0)
  await admin.reload()
  await expect(block.locator('tbody tr').filter({ hasText: key })).toHaveCount(0)
})
