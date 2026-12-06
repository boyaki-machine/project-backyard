import { expect, test, type Page } from '@playwright/test'
import { api } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * エージェント連携セットアップ（`/p/:key/settings/agents`、系統A。`GuiDesign.md` 5.11、`ApiDesign.md` 5.7。実サーバ）。
 *
 * - 正常：種別を選ぶと接続先と配置ファイルが並び、札（新規・追記・統合）が `mode` に従う。zip は追記のファイルを別名で入れる
 * - 準正常：選択を全部外すと空の表示に戻る。API は client の欠け・未知・テンプレートの無い種別を 422
 * - 境界：0種と、テンプレートを持つ全種。共通の `.gitignore` は何種選んでも1件
 * - 操作：全文を見る／畳む、コピー、プロジェクト設定へ戻る
 *
 * 文字は対象外（`E2eCoverage.md`）。この画面と生成物に利用者の入力が出ない——キーは英数字だけで、
 * 系統A のテンプレートはプロジェクト名を差し込まない（`internal/agentsetup/templates` のうち名前を使うのは系統B の connect だけ）。
 * 権限の出し分けは `agents-setup` が見ている。使い捨てのプロジェクトを作り、最後に消す。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

interface Kind { key: string; display_name: string; has_setup_template: boolean }
/** 共通のファイルの client_kind は空文字 ""（`ApiDesign.md` 5.7.1）。`null` にはならない */
interface SetupFile { path: string; client_kind: string; mode: string; content: string }

let admin: Page
let key = ''
let kinds: Kind[] = []

async function csrf(p: Page) {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}

/** zip の中央ディレクトリからエントリ名だけを読む（中身は `agent_setup_test.go` が見ている） */
function zipNames(buf: Buffer): string[] {
  const names: string[] = []
  for (let i = 0; i + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(i) !== 0x02014b50) continue
    const len = buf.readUInt16LE(i + 28)
    names.push(buf.subarray(i + 46, i + 46 + len).toString('utf8'))
    i += 45 + len
  }
  return names
}

async function setupOf(clients: string[]): Promise<SetupFile[]> {
  const q = clients.map((c) => `client=${c}`).join('&')
  const r = await api(admin).get(`/api/v1/projects/${key}/agent-setup?${q}`)
  expect(r.status(), await r.text()).toBe(200)
  return ((await r.json()) as { files: SetupFile[] }).files
}

const kindBox = (name: string) => admin.locator('label.kind').filter({ hasText: name }).locator('input[type="checkbox"]')

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
  admin = await ctx.newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
  key = `ags${Date.now().toString(36)}${test.info().workerIndex}`
  const r = await api(admin).post('/api/v1/projects', { headers: await csrf(admin), data: { key, name: 'e2e-agent-setup', workflow_template: 'simple' } })
  expect(r.status(), await r.text()).toBe(201)
  kinds = ((await (await api(admin).get('/api/v1/agent-client-kinds')).json()) as { items: Kind[] }).items
})

test.afterAll(async () => {
  if (!admin || key === '') return
  const h = await csrf(admin)
  await api(admin).post(`/api/v1/projects/${key}/archive`, { headers: h })
  expect((await api(admin).delete(`/api/v1/projects/${key}`, { headers: h, data: { confirm_key: key } })).status()).toBe(204)
  expect((await api(admin).get(`/api/v1/projects/${key}`)).status()).toBe(404)
  await admin.context().close()
})

test('正常：Claude Code を選ぶと接続先と配置ファイルが並び、札が mode に従う。zip は追記を別名で入れる', async () => {
  await admin.goto(`/p/${key}/settings/agents`)
  // 並ぶのはテンプレートを持つ種別だけ（5.11）
  const templ = kinds.filter((k) => k.has_setup_template)
  await expect(admin.locator('label.kind')).toHaveCount(templ.length)
  for (const k of kinds.filter((k) => !k.has_setup_template)) await expect(admin.locator('label.kind').filter({ hasText: k.display_name })).toHaveCount(0)

  const claude = kinds.find((k) => k.key === 'claude_code')!
  await kindBox(claude.display_name).check()
  await expect(admin.locator('.endpoint')).toHaveText(new RegExp(`/mcp/${key}$`))

  const files = await setupOf(['claude_code'])
  await expect(admin.locator('li.file')).toHaveCount(files.length)
  await expect(admin.locator('.files-head .count')).toHaveText(`${files.length}件`)
  const label: Record<string, string> = { create: '新規', append: '⚠ 追記', merge: '⚠ 統合' }
  for (const f of files) {
    const row = admin.locator('li.file').filter({ has: admin.locator('code.path', { hasText: new RegExp(`^${f.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
    await expect(row.locator('.mode'), f.path).toHaveText(label[f.mode])
    // 追記・統合の行にだけ説明が付く
    await expect(row.locator('p.hint'), f.path).toHaveCount(f.mode === 'create' ? 0 : 1)
  }

  // zip：create は元の名前、それ以外は別名（展開した瞬間に既存の CLAUDE.md を消さない。ApiDesign.md 5.7.2）
  const href = await admin.locator('a.download').getAttribute('href')
  const zip = await api(admin).get(href!)
  expect(zip.status()).toBe(200)
  expect(zip.headers()['content-disposition']).toContain(`pb-setup-${key}.zip`)
  const names = zipNames(await zip.body())
  expect(names).toHaveLength(files.length)
  for (const f of files) {
    if (f.mode === 'create') expect(names, f.path).toContain(f.path)
    else expect(names, f.path).not.toContain(f.path)
  }
  expect(names).toContain('CLAUDE.pb-block.md')
  expect(names).toContain('.gitignore.pb-block')
})

test('準正常：選択を全部外すと空の表示に戻り、ダウンロードも接続先も消える。API は client の欠け・未知・テンプレート無しを 422', async () => {
  await admin.goto(`/p/${key}/settings/agents`)
  await expect(admin.getByText('クライアントを選んでください')).toBeVisible()
  await expect(admin.locator('a.download')).toHaveCount(0)
  const claude = kinds.find((k) => k.key === 'claude_code')!
  await kindBox(claude.display_name).check()
  await expect(admin.locator('li.file').first()).toBeVisible()
  await kindBox(claude.display_name).uncheck()
  await expect(admin.getByText('クライアントを選んでください')).toBeVisible()
  await expect(admin.locator('li.file')).toHaveCount(0)
  await expect(admin.locator('a.download')).toHaveCount(0)
  await expect(admin.locator('.endpoint')).toHaveCount(0)

  const noTemplate = kinds.find((k) => !k.has_setup_template)!
  for (const q of ['', '?client=no_such_kind', `?client=${noTemplate.key}`, '?client=claude_code&client=no_such_kind']) {
    const r = await api(admin).get(`/api/v1/projects/${key}/agent-setup${q}`)
    expect(r.status(), q).toBe(422)
    expect(((await r.json()) as { error: { code: string } }).error.code, q).toBe('validation_failed')
    expect((await api(admin).get(`/api/v1/projects/${key}/agent-setup.zip${q}`)).status(), `zip ${q}`).toBe(422)
  }
})

test('境界：テンプレートを持つ全種を選ぶと、全種のファイルが並び、共通の .gitignore は1件だけ', async () => {
  const templ = kinds.filter((k) => k.has_setup_template)
  expect(templ.length).toBeGreaterThan(1)
  await admin.goto(`/p/${key}/settings/agents`)
  for (const k of templ) await kindBox(k.display_name).check()
  const files = await setupOf(templ.map((k) => k.key))
  await expect(admin.locator('li.file')).toHaveCount(files.length)
  await expect(admin.locator('code.path', { hasText: /^\.gitignore$/ })).toHaveCount(1)
  // 種別ごとのファイルの合計 + 共通1件（重ねて数えない）
  let perKind = 0
  for (const k of templ) perKind += (await setupOf([k.key])).filter((f) => f.client_kind).length
  expect(files.length).toBe(perKind + 1)
  // 種別ごとの札が付く（共通のものには付かない）
  for (const k of templ) await expect(admin.locator('.kind-tag', { hasText: k.display_name }).first()).toBeVisible()
  await expect(admin.locator('li.file').filter({ has: admin.locator('code.path', { hasText: /^\.gitignore$/ }) }).locator('.kind-tag')).toHaveCount(0)
  // 頁が横に溢れない
  expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('操作：全文を見る／畳む、コピーで中身がクリップボードに入る、プロジェクト設定へ戻る', async () => {
  await admin.goto(`/p/${key}/settings/agents`)
  await kindBox(kinds.find((k) => k.key === 'claude_code')!.display_name).check()
  const files = await setupOf(['claude_code'])
  const long = files.find((f) => f.content.split('\n').length > 3)!
  const row = admin.locator('li.file').filter({ has: admin.locator('code.path', { hasText: new RegExp(`^${long.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
  const pre = row.locator('pre.content')
  // 既定は先頭3行（5.11）
  await expect(pre).toHaveText(long.content.split('\n').slice(0, 3).join('\n'))
  await row.getByRole('button', { name: '全文を見る' }).click()
  await expect(pre).toHaveText(long.content)
  await row.getByRole('button', { name: '畳む' }).click()
  await expect(pre).toHaveText(long.content.split('\n').slice(0, 3).join('\n'))

  // 畳んだままでもコピーは全文
  await row.getByRole('button', { name: 'コピー' }).click()
  await expect(row.getByRole('status')).toHaveText('✓ コピーしました')
  expect(await admin.evaluate(() => navigator.clipboard.readText())).toBe(long.content)
  // 結果はその行にだけ出る
  await expect(admin.getByRole('status')).toHaveCount(1)

  await admin.getByRole('button', { name: '← プロジェクト設定へ' }).click()
  await expect(admin).toHaveURL(new RegExp(`/p/${key}/settings$`))
})
