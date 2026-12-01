import { execFileSync } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'
import { retryOn429 } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * プロジェクトそのものの入力（`Testing.md` 6.3「境界値・限界値」「特殊文字・多言語」。実サーバ）。
 *
 * - 境界：プロジェクト名 100 字・説明 1000 字（`ApiDesign.md` 5.3）、タグ名 30 字（9.11）。画面の欄は上限で止まり、
 *   上限ちょうどは保存して読み直しても残る（DB の字数でも見る）。＋1 字は API を直に叩くと 422
 * - 特殊文字：HTML の特殊文字・絵文字（結合文字を含む）・全角空白・長い1語を保存して読み直し、一覧・切替メニュー・設定で
 *   文字のまま出て（HTML にならない）、頁が横に溢れない
 *
 * ワークフローの名前は画面で変えられない（プロジェクト設定の「ワークフロー（参照のみ）」）ので対象外。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const LIMIT = { name: 100, description: 1000, tag: 30 }
const PREFIX = 'e2e-pinput-'

let admin: Page
let key = ''

function psql(sql: string): string {
  return execFileSync('make', ['-s', 'psql'], { cwd: process.env.PB_DEV_ROOT ?? '..', input: `\\pset footer off\n\\pset tuples_only on\n${sql}\n`, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()
}

async function call(method: 'get' | 'post' | 'patch' | 'delete', path: string, data?: unknown, headers: Record<string, string> = {}) {
  const h = { 'X-PB-CSRF': (await admin.context().cookies()).find((c) => c.name === 'pb_csrf')!.value, ...headers }
  return retryOn429(() => admin.request[method](`/api/v1${path}`, { headers: h, data }))
}

async function version(): Promise<number> {
  return ((await (await call('get', `/projects/${key}`)).json()) as { version: number }).version
}

/** 多バイトの文字を n 字（コードポイントでなく UTF-16 で数えると絵文字が2になるので、ここは BMP の字だけで作る） */
const jp = (n: number) => 'あいうえおかきくけこ'.repeat(Math.ceil(n / 10)).slice(0, n)

/** 頁が横に溢れていない */
async function noPageOverflow(p: Page): Promise<void> {
  const { doc, vw } = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }))
  expect(doc).toBeLessThanOrEqual(vw + 1)
}

async function openSettings(): Promise<void> {
  await admin.goto(`/p/${key}/settings`)
  await expect(admin.locator('input[name="name"]')).not.toHaveValue('')
}

async function saveGeneral(): Promise<void> {
  const save = admin.locator('form').filter({ has: admin.locator('input[name="name"]') }).getByRole('button', { name: '保存', exact: true })
  await save.click()
  await expect(admin.getByText('✓ 保存しました').first()).toBeVisible()
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
  key = `pin${Date.now().toString(36)}${test.info().workerIndex}`
  const r = await call('post', '/projects', { key, name: `${PREFIX}初期`, workflow_template: 'simple' })
  expect(r.status(), await r.text()).toBe(201)
})

test.afterAll(async () => {
  if (!admin || key === '') return
  await call('post', `/projects/${key}/archive`)
  const r = await call('delete', `/projects/${key}`, { confirm_key: key })
  expect(r.status(), await r.text()).toBe(204)
  expect(psql(`SELECT count(*) FROM project WHERE key = '${key}';`)).toBe('0')
  await admin.context().close()
})

// ── 境界 ───────────────────────────────────────────────────────

for (const [field, limit, selector] of [
  ['name', LIMIT.name, 'input[name="name"]'],
  ['description', LIMIT.description, 'textarea[name="description"]'],
] as const) {
  test(`${field}：画面の欄は ${limit} 字で止まり、${limit} 字は保存して読み直しても残る。${limit + 1} 字は API が 422`, async () => {
    await openSettings()
    const input = admin.locator(selector)
    await input.fill(jp(limit + 1))
    await expect(input).toHaveValue(jp(limit))
    await saveGeneral()
    await admin.reload()
    await expect(admin.locator(selector)).toHaveValue(jp(limit))
    expect(psql(`SELECT char_length(${field}) FROM project WHERE key = '${key}';`)).toBe(String(limit))

    const r = await call('patch', `/projects/${key}`, { [field]: jp(limit + 1) }, { 'If-Match': `"${await version()}"` })
    expect(r.status(), await r.text()).toBe(422)
    expect(((await r.json()) as { error: { details: { field: string }[] } }).error.details.map((d) => d.field)).toContain(field)
  })
}

test(`タグ名：欄は ${LIMIT.tag} 字で止まり、${LIMIT.tag} 字は作れて読み直しても残る。${LIMIT.tag + 1} 字は API が 422`, async () => {
  await openSettings()
  await admin.getByRole('tab', { name: 'タグ', exact: true }).click()
  await admin.getByRole('tabpanel').getByRole('button', { name: '+ 追加' }).first().click()
  const input = admin.getByRole('textbox', { name: '新しいタグの名前' })
  await input.fill(jp(LIMIT.tag + 1))
  await expect(input).toHaveValue(jp(LIMIT.tag))
  await input.press('Enter')
  await expect(admin.getByText(`✓ タグ「${jp(LIMIT.tag)}」を追加しました`)).toBeVisible()
  await admin.reload()
  await admin.getByRole('tab', { name: 'タグ', exact: true }).click()
  await expect(admin.getByRole('tabpanel').getByText(jp(LIMIT.tag), { exact: true })).toBeVisible()
  expect(psql(`SELECT max(char_length(t.name)) FROM tag t JOIN project p ON p.id = t.project_id WHERE p.key = '${key}';`)).toBe(String(LIMIT.tag))

  const r = await call('post', `/projects/${key}/tags`, { name: `${jp(LIMIT.tag)}x` })
  expect(r.status(), await r.text()).toBe(422)
})

// ── 特殊文字 ───────────────────────────────────────────────────

/** HTML の特殊文字・絵文字（家族の結合文字と肌色の修飾）・全角空白・長い1語 */
const TRICKY_NAME = `${PREFIX}<b>太字</b>&amp;"'　😀👨‍👩‍👧👍🏽 Pneumonoultramicroscopicsilicovolcanoconiosis`
const TRICKY_DESC = `<script>alert(1)</script>\n&lt;改行の後&gt;　全角空白　😀\n${'長い1語'.repeat(1)}Supercalifragilisticexpialidocious${'x'.repeat(80)}`
const TRICKY_TAG = `<i>&"'😀　タグ`

test('特殊文字の名前・説明・タグ名を保存して読み直すと同じ値で、どの画面でも文字のまま出て頁が溢れない', async () => {
  expect([...TRICKY_NAME].length).toBeLessThanOrEqual(LIMIT.name)
  await openSettings()
  await admin.locator('input[name="name"]').fill(TRICKY_NAME)
  await admin.locator('textarea[name="description"]').fill(TRICKY_DESC)
  await saveGeneral()
  await admin.getByRole('tab', { name: 'タグ', exact: true }).click()
  await admin.getByRole('tabpanel').getByRole('button', { name: '+ 追加' }).first().click()
  await admin.getByRole('textbox', { name: '新しいタグの名前' }).fill(TRICKY_TAG)
  await admin.getByRole('textbox', { name: '新しいタグの名前' }).press('Enter')
  await expect(admin.getByText(`✓ タグ「${TRICKY_TAG}」を追加しました`)).toBeVisible()

  // 読み直し：設定の欄と DB の値が送った値と同じ
  await admin.reload()
  await expect(admin.locator('input[name="name"]')).toHaveValue(TRICKY_NAME)
  await expect(admin.locator('textarea[name="description"]')).toHaveValue(TRICKY_DESC)
  const got = (await (await call('get', `/projects/${key}`)).json()) as { name: string; description: string }
  expect(got).toMatchObject({ name: TRICKY_NAME, description: TRICKY_DESC })
  await noPageOverflow(admin)

  // HTML にならない：名前に入れた <b> も <script> も要素として現れない
  // 設定の画面は名前を欄の値としてだけ出す（上で見た）。文字として出るのは一覧とダッシュボード
  for (const url of ['/projects', `/p/${key}`]) {
    await admin.goto(url)
    await expect(admin.getByText('<b>太字</b>', { exact: false }).first()).toBeVisible()
    expect(await admin.locator('main b, main script, nav b').count(), url).toBe(0)
    await noPageOverflow(admin)
    await admin.screenshot({ path: test.info().outputPath(`tricky-${url.split('/').filter(Boolean).join('-') || 'root'}.png`), fullPage: true })
  }

  // 切替メニュー：名前が文字のまま出て、メニューの外へはみ出さない
  await admin.goto(`/p/${key}`)
  await admin.locator('nav.menu').getByRole('button', { name: key }).click()
  // 切替の候補はボタンで並ぶ。名前は文字のまま（<b> も &amp; も字として）出る
  const option = admin.locator('nav.menu').getByRole('button', { name: TRICKY_NAME, exact: true })
  await expect(option).toBeVisible()
  expect(await option.evaluate((e) => {
    const r = e.getBoundingClientRect()
    return r.right <= innerWidth + 1
  })).toBe(true)
  await admin.screenshot({ path: test.info().outputPath('tricky-switcher.png') })
  await admin.keyboard.press('Escape')

  // タグ：バックログの絞り込みの選択肢に文字のまま出る
  await admin.goto(`/p/${key}/backlog`)
  await expect(admin.getByRole('combobox', { name: 'タグ' }).locator('option', { hasText: TRICKY_TAG })).toHaveCount(1)
})

test('切替メニュー：長い1語を含む名前でも、候補の中身が箱からはみ出さない（切るなら … で切る）', async () => {
  test.fail(true, '長い1語が折り返されず、候補の箱の右端で途中から切れて読めない（起票済み）')
  await admin.goto(`/p/${key}`)
  await admin.locator('nav.menu').getByRole('button', { name: key }).click()
  const option = admin.locator('nav.menu').getByRole('button', { name: TRICKY_NAME, exact: true })
  await expect(option).toBeVisible()
  // 中身の幅が箱の幅を超えない（はみ出した分が overflow で隠れて読めなくなっていない）。… で切るなら text-overflow を使う
  const clippedIn = (loc: typeof option) => loc.evaluate((e) => {
    const nodes = [e, ...e.querySelectorAll<HTMLElement>('*')]
    return nodes.some((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).textOverflow !== 'ellipsis')
  })
  // 判定が空振りしていない：同じメニューの短いボタン（キーの切替）では false になる
  expect(await clippedIn(admin.locator('nav.menu').getByRole('button', { name: key, exact: true }))).toBe(false)
  expect(await clippedIn(option), '候補の文字が箱からはみ出して隠れている').toBe(false)
  await admin.keyboard.press('Escape')
})
