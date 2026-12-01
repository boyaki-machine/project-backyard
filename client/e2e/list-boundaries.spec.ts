import { execFileSync } from 'node:child_process'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { api, retryOn429 } from './fixtures/api'
import { hasPassword, login } from './fixtures/session'

/**
 * 一覧の件数の境界（`Testing.md` 6.3「境界値・限界値」。実サーバ）。
 *
 * **期待値は DB の実測から作る**（`Testing.md` 3章）。画面の件数と、`make psql` で数えた件数を突き合わせる。
 *
 * - バックログと検索：0・1・200・201 件。一覧の取得の上限は 200 件（`ApiDesign.md` 2.6 の `per_page` の上限）で、
 *   超えたら「全N件中200件」と出して絞り込みを促す。出る行の数・件数の表示・重複が無いこと、201 件目が絞り込みで辿れること
 * - プロジェクト一覧：1頁 25 件（5.1 の既定）。26 件で頁の境目を作り、頁を送って重複も抜けも無いこと
 * - 監査ログ：1頁 50 件（6.11 の既定）。実行者で絞って件数を固定し、頁を送って重複も抜けも無いこと
 *
 * 作ったチケットの持ち主は使い捨てのユーザにする——監査ログを「実行者」で絞ったとき、ほかの spec の操作が混ざらない。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const PREFIX = 'e2e-limits-'
const PASSWORD = 'limits-password-1'
/** 一覧の取得の上限（`ApiDesign.md` 2.6）。画面はこの件数で切る */
const LIST_CAP = 200
/** プロジェクト一覧の1頁（`ApiDesign.md` 5.1 の既定） */
const PROJECTS_PER_PAGE = 25
/** 監査ログの1頁（`ApiDesign.md` 6.11 の既定） */
const AUDIT_PER_PAGE = 50

let admin: Page
let owner: Page
let ownerId = ''
let ownerName = ''
let key = ''
let made = 0
const extraProjects: string[] = []

function psql(sql: string): string {
  return execFileSync('make', ['-s', 'psql'], { cwd: process.env.PB_DEV_ROOT ?? '..', input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()
}
/** 1つの数を返す SQL を流して、その数を読む */
function psqlCount(sql: string): number {
  const m = /^\s*(\d+)\s*$/m.exec(psql(`\\pset footer off\n${sql}\n`).split('\n').slice(2).join('\n'))
  if (!m) throw new Error(`数が読めない：${sql}`)
  return Number(m[1])
}

async function csrf(p: Page): Promise<Record<string, string>> {
  return { 'X-PB-CSRF': (await p.context().cookies()).find((c) => c.name === 'pb_csrf')!.value }
}
async function call(p: Page, method: 'get' | 'post' | 'put' | 'delete', path: string, data?: unknown) {
  const h = await csrf(p)
  return retryOn429(() => p.request[method](`/api/v1${path}`, { headers: h, data }))
}

async function signedIn(browser: Browser, email: string): Promise<Page> {
  const p = await (await browser.newContext()).newPage()
  await p.setViewportSize({ width: 1440, height: 900 })
  const r = await api(p).post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.status(), await r.text()).toBe(200)
  return p
}

/** チケットを `n` 件まで足す。題名は番号を3桁で埋め、題名で一意に引けるようにする */
async function fillTo(n: number): Promise<void> {
  test.info().setTimeout(test.info().timeout + n * 500)
  for (; made < n; made++) {
    const r = await call(owner, 'post', `/projects/${key}/tickets`, { type: 'task', title: `境界の仕事 ${String(made + 1).padStart(3, '0')}` })
    expect(r.status(), await r.text()).toBe(201)
  }
}

const ticketsInDb = () => psqlCount(`SELECT count(*) FROM ticket t JOIN project p ON p.id = t.project_id WHERE p.key = '${key}';`)

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000)
  admin = await (await browser.newContext()).newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
  key = `lim${Date.now().toString(36)}${test.info().workerIndex}`
  const p = await call(admin, 'post', '/projects', { key, name: `${PREFIX}境界`, workflow_template: 'simple' })
  expect(p.status(), await p.text()).toBe(201)
  ownerName = `${PREFIX}${Date.now()}`
  const email = `${ownerName}@example.com`
  const u = await call(admin, 'post', '/admin/users', { display_name: ownerName, email, password_mode: 'manual', password: PASSWORD, must_change_password: false })
  expect(u.status(), await u.text()).toBe(201)
  ownerId = ((await u.json()) as { id: string }).id
  expect((await call(admin, 'put', `/projects/${key}/members/${ownerId}`, { roles: ['project_member'] })).ok()).toBe(true)
  owner = await signedIn(browser, email)
})

test.afterAll(async () => {
  if (!admin) return
  test.setTimeout(240_000)
  await owner?.context().close()
  for (const k of [key, ...extraProjects].filter(Boolean)) {
    await call(admin, 'post', `/projects/${k}/archive`)
    const r = await call(admin, 'delete', `/projects/${k}`, { confirm_key: k })
    expect(r.status(), `${k}：${await r.text()}`).toBe(204)
  }
  if (ownerId) expect((await call(admin, 'delete', `/admin/users/${ownerId}`)).status()).toBe(204)
  expect(psqlCount(`SELECT count(*) FROM project WHERE name LIKE '${PREFIX}%' OR name LIKE '0000-${PREFIX}%';`)).toBe(0)
  expect(psqlCount(`SELECT count(*) FROM app_user WHERE email LIKE '${PREFIX}%';`)).toBe(0)
  await admin.context().close()
})

// ── バックログと検索 ───────────────────────────────────────────

async function backlogTitles(p: Page): Promise<string[]> {
  await p.goto(`/p/${key}/backlog`)
  await expect(p.getByRole('heading', { level: 1, name: 'バックログ' })).toBeVisible()
  await p.waitForLoadState('networkidle')
  return p.locator('.row .title-text').allTextContents()
}

async function searchTitles(p: Page, q = ''): Promise<string[]> {
  await p.goto(`/p/${key}/search${q ? `?q=${encodeURIComponent(q)}` : ''}`)
  await p.waitForLoadState('networkidle')
  return p.locator('a.search-title').allTextContents()
}

for (const n of [0, 1, LIST_CAP, LIST_CAP + 1]) {
  test(`${n} 件：バックログと検索に min(件数, ${LIST_CAP}) 行が重複なく出て、件数の表示が DB と合う`, async () => {
    await fillTo(n)
    const inDb = ticketsInDb()
    expect(inDb).toBe(n)
    const shown = Math.min(inDb, LIST_CAP)

    const b = await backlogTitles(owner)
    expect(b).toHaveLength(shown)
    expect(new Set(b).size).toBe(shown)
    const s = await searchTitles(owner)
    expect(s).toHaveLength(shown)
    expect(new Set(s).size).toBe(shown)

    if (inDb === 0) {
      await expect(owner.getByText('境界の仕事')).toHaveCount(0)
    }
    if (inDb > LIST_CAP) {
      // 切ったことを知らせ、全体の件数は DB の数を出す
      await expect(owner.getByText(`${inDb.toLocaleString('en-US')}件中`)).toBeVisible()
      await backlogTitles(owner)
      await expect(owner.getByText(`全${inDb.toLocaleString('en-US')}件中${LIST_CAP}件を表示しています`)).toBeVisible()
      // 出なかった1件は絞り込みで辿れる
      const missing = Array.from({ length: inDb }, (_, i) => `境界の仕事 ${String(i + 1).padStart(3, '0')}`).filter((t) => !b.includes(t))
      expect(missing).toHaveLength(inDb - LIST_CAP)
      expect(await searchTitles(owner, missing[0]!)).toEqual([missing[0]])
    } else {
      await expect(owner.getByText(/件中.*件を表示しています/)).toHaveCount(0)
    }
  })
}

// ── 監査ログ ───────────────────────────────────────────────────

test(`監査ログ：実行者で絞った件数が DB と合い、${AUDIT_PER_PAGE} 件ごとの頁を送っても重複も抜けも無い`, async () => {
  test.setTimeout(120_000)
  const inDb = psqlCount(`SELECT (SELECT count(*) FROM audit_log WHERE actor_id = '${ownerId}') + (SELECT count(*) FROM activity WHERE actor_id = '${ownerId}');`)
  // チケットを 201 件作っているので、頁は少なくとも5つある
  expect(inDb).toBeGreaterThan(AUDIT_PER_PAGE * 4)
  await admin.goto('/admin/audit')
  await admin.getByRole('searchbox', { name: '実行者' }).fill(ownerName)
  await admin.getByRole('button', { name: '絞り込む' }).click()
  const pages = Math.ceil(inDb / AUDIT_PER_PAGE)
  const pager = admin.locator('.pager > span').first()
  await expect(pager).toHaveText(`${inDb}件 · 1 / ${pages}`)

  const seen: string[] = []
  for (let i = 1; i <= pages; i++) {
    await expect(pager).toHaveText(`${inDb}件 · ${i} / ${pages}`)
    const rows = admin.locator('tr.record')
    await expect(rows).toHaveCount(i < pages ? AUDIT_PER_PAGE : inDb - AUDIT_PER_PAGE * (pages - 1))
    // 行を見分ける：時刻・操作・対象（チケットの作成は対象がチケットごとに違う）
    for (const r of await rows.all()) seen.push((await r.locator('td').allTextContents()).slice(0, 4).join('|'))
    if (i < pages) {
      // 頁番号は先に変わり、行は応答が来てから差し替わる。**応答を待ってから読む**（前の頁の行を読まない）
      const next = admin.waitForResponse((r) => r.url().includes('/api/v1/admin/audit?') && r.url().includes(`page=${i + 1}`))
      await admin.getByRole('button', { name: '次へ' }).click()
      await next
      await admin.waitForLoadState('networkidle')
    }
  }
  expect(seen).toHaveLength(inDb)
  const creates = seen.filter((x) => x.includes('ticket.create'))
  expect(new Set(creates).size).toBe(LIST_CAP + 1)
  await expect(admin.getByRole('button', { name: '次へ' })).toBeDisabled()
})

// ── プロジェクト一覧 ───────────────────────────────────────────

test(`プロジェクト一覧：${PROJECTS_PER_PAGE + 1} 件で頁が分かれ、頁を送っても重複も抜けも無い`, async () => {
  test.setTimeout(240_000)
  // 名前の昇順で先頭に来る名前にする（数字で始める。ほかの spec やデモのプロジェクトが間に入らない）
  for (let i = 1; i <= PROJECTS_PER_PAGE + 1; i++) {
    const k = `lp${Date.now().toString(36)}${i}`
    const r = await call(admin, 'post', '/projects', { key: k, name: `0000-${PREFIX}${String(i).padStart(2, '0')}`, workflow_template: 'simple' })
    expect(r.status(), await r.text()).toBe(201)
    extraProjects.push(k)
  }
  const total = psqlCount(`SELECT count(*) FROM project WHERE status = 'active';`)
  await admin.goto('/projects')
  // 名前の昇順へ
  const sortByName = admin.getByRole('button', { name: /^名前/ })
  await sortByName.click()
  if (!(await sortByName.textContent())?.includes('▴')) await sortByName.click()
  await expect(sortByName).toContainText('▴')

  const mine = (texts: string[]) => texts.filter((t) => t.includes(`0000-${PREFIX}`)).map((t) => new RegExp(`0000-${PREFIX}(\\d\\d)`).exec(t)![1]!)
  const rows = admin.locator('table.table tbody tr')
  await expect(rows).toHaveCount(PROJECTS_PER_PAGE)
  const first = mine(await rows.allTextContents())
  await expect(admin.locator('.pager .range')).toContainText(`全 ${total} 件`)
  const next = admin.waitForResponse((r) => r.url().includes('/api/v1/projects?') && r.url().includes('page=2'))
  await admin.getByRole('button', { name: '次 ▶' }).click()
  await next
  await expect(admin.locator('.pager .page-number')).toHaveText(/^2 \//)
  await expect(rows.locator('[aria-busy="true"]')).toHaveCount(0)
  await admin.waitForLoadState('networkidle')
  const second = mine(await rows.allTextContents())
  const all = [...first, ...second]
  expect(new Set(all).size).toBe(all.length)
  expect(all.sort()).toEqual(Array.from({ length: PROJECTS_PER_PAGE + 1 }, (_, i) => String(i + 1).padStart(2, '0')))
  expect(first).toHaveLength(PROJECTS_PER_PAGE)
})
