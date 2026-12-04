import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { hasPassword, login } from './fixtures/session'
import { constIn } from './fixtures/backlog-world'
import { retryOn429 } from './fixtures/api'

/**
 * チケットの入力欄の境界値・特殊文字と、それを表示する画面の崩れ（実サーバ）。
 *
 * - 題名の 200/201 字・ずらし・URL などの上限は `ticket-detail-server.spec.ts` が既に見ている。ここは
 *   **空・空白だけ・前後の空白・1字・サロゲートの数え方・見積り・予定の前後関係**を足す
 * - 特殊文字は**保存して読み戻した値**を、バックログ・詳細・検索・ガント・タイムライン・ダッシュボードで出す。
 *   通知はサーバの外から作る口が無い（`DbDesign.md` 6.33）ので、`notifications.spec.ts` と同じモックで出す
 * - `document.title` とパンくずに題名を出す画面は無い（どの画面も題名を載せない）ので対象にしない
 *
 * **プロジェクトはこの spec で作って最後に消す**（`Development.md` 8.8）。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

const MAX_TITLE = constIn('components/NewTicketModal.vue', 'MAX_TITLE')
const HOUR = 3_600_000

/** 特殊文字の題名。**先頭の札（T1- など）で画面の中から探す** */
const TRICKY = [
  // **長い1語を先頭（期限が一番早い）に置く**——ダッシュボードの一覧は5件までで、期限の早い順に出る
  { tag: 'T6', title: 'T6-' + 'W'.repeat(MAX_TITLE - 3) },
  { tag: 'T1', title: 'T1-<script>window.__pwned=1</script>' },
  { tag: 'T2', title: 'T2-<img src=x onerror="window.__pwned=2">' },
  { tag: 'T3', title: `T3-<>&"' &amp; &lt;b&gt;太字&lt;/b&gt;` },
  { tag: 'T4', title: 'T4-👨‍👩‍👧‍👦家族 ☺️ 🇯🇵 𠮷野家' },
  { tag: 'T5', title: 'T5-עברית العربية mixed 右から左' },
  { tag: 'T7', title: 'T7-タブ\tを\t含む' },
] as const

interface Ctx { page: Page; key: string; headers: Record<string, string>; me: string; seqs: Record<string, number> }
let c: Ctx

async function api(method: 'get' | 'post' | 'patch' | 'delete', path: string, data?: unknown, ifMatch?: number) {
  const headers = ifMatch === undefined ? c.headers : { ...c.headers, 'If-Match': `"${ifMatch}"` }
  return retryOn429(() => c.page.request[method](`/api/v1/projects/${c.key}${path}`, { headers, data }))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 応答の形は呼ぶ側が読む
async function ok(method: 'get' | 'post' | 'patch', path: string, data?: unknown, ifMatch?: number): Promise<any> {
  const r = await api(method, path, data, ifMatch)
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBe(true)
  return r.json()
}

test.beforeAll(async ({ browser }) => {
  const page = await (await browser.newContext()).newPage()
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page)
  const headers = { 'X-PB-CSRF': (await page.context().cookies()).find((x) => x.name === 'pb_csrf')!.value }
  const me = ((await (await retryOn429(() => page.request.get('/api/v1/me'))).json()) as { actor: { id: string } }).actor.id
  const key = `text${Date.now().toString(36)}${test.info().workerIndex}`
  const made = await retryOn429(() => page.request.post('/api/v1/projects', { headers, data: { key, name: '文字の実サーバ', workflow_template: 'simple' } }))
  expect(made.status(), await made.text()).toBe(201)
  c = { page, key, headers, me, seqs: {} }

  // タイムラインに出すためのエピック（タイムライン対象）。題名にも特殊文字を入れる
  const epic = await ok('post', '/tickets', { type: 'epic', title: 'E-<b>エピック</b>&"' })
  const project = await ok('get', '')
  await ok('patch', '', { settings: { ...project.settings, views: { ...(project.settings?.views ?? {}), timeline: true }, timeline_epics: [epic.seq] } }, project.version)

  const t0 = Math.ceil(Date.now() / HOUR) * HOUR + HOUR
  for (const [i, t] of TRICKY.entries()) {
    // 自分の担当・期限が近い（ダッシュボード）、時刻付きの予定（ガント・タイムライン）
    const made = await ok('post', '/tickets', {
      type: 'task', title: t.title, parent_seq: epic.seq, assignee_id: me,
      all_day: false, start_at: t0 + i * HOUR, due_at: t0 + (i + 1) * HOUR - 60_000,
    })
    c.seqs[t.tag] = made.seq
  }
})

test.afterAll(async () => {
  if (!c) return
  test.setTimeout(120_000)
  await retryOn429(() => c.page.request.post(`/api/v1/projects/${c.key}/archive`, { headers: c.headers }))
  const removed = await retryOn429(() => c.page.request.delete(`/api/v1/projects/${c.key}`, { headers: c.headers, data: { confirm_key: c.key } }))
  expect(removed.status(), await removed.text()).toBe(204)
  expect((await retryOn429(() => c.page.request.get(`/api/v1/projects/${c.key}`))).status()).toBe(404)
  await c.page.context().close()
})

// ── 境界値 ─────────────────────────────────────────────

test.describe('題名の境界値', () => {
  test('API：空・空白だけ・全角空白だけ・改行を含む題名は 422 で、message をそのまま返す。1字は通り、前後の空白は落とす', async () => {
    for (const title of ['', '   ', '　　', '\n']) {
      const r = await api('post', '/tickets', { type: 'task', title })
      expect(r.status(), JSON.stringify(title)).toBe(422)
      const body = (await r.json()) as { error: { code: string; message: string; details: { field: string }[] } }
      expect(body.error.code).toBe('validation_failed')
      expect(body.error.details.some((d) => d.field === 'title')).toBe(true)
    }
    const one = await ok('post', '/tickets', { type: 'task', title: 'a' })
    expect(one.title).toBe('a')
    const padded = await ok('post', '/tickets', { type: 'task', title: '  前後の空白  ' })
    expect(padded.title).toBe('前後の空白')
  })

  test('API：サロゲートペアの絵文字は1字と数え、上限ちょうどは通り、上限＋1は 422', async () => {
    const at = await ok('post', '/tickets', { type: 'task', title: '😀'.repeat(MAX_TITLE) })
    expect([...at.title]).toHaveLength(MAX_TITLE)
    expect((await api('post', '/tickets', { type: 'task', title: '😀'.repeat(MAX_TITLE + 1) })).status()).toBe(422)
  })

  test('新規チケット：空白だけ・全角空白だけは作れず理由を出す。前後の空白は落として作る', async () => {
    const page = c.page
    await page.goto(`/p/${c.key}/backlog`)
    await page.getByRole('button', { name: /新規チケット/ }).first().click()
    const dialog = page.getByRole('dialog')
    const title = dialog.getByRole('textbox', { name: /タイトル/ })
    for (const v of ['   ', '　　']) {
      await title.fill(v)
      await title.blur()
      await expect(dialog.locator('.detail')).toContainText('タイトルを入力してください')
      await expect(dialog.getByRole('button', { name: '作成', exact: true })).toBeDisabled()
    }
    await title.fill('　全角で囲んだ題名　')
    const created = page.waitForResponse((r) => r.url().endsWith(`/projects/${c.key}/tickets`) && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: '作成', exact: true }).click()
    const res = await created
    expect(res.status()).toBe(201)
    expect(((await res.json()) as { title: string }).title).toBe('全角で囲んだ題名')
  })

  test('新規チケット：絵文字だけの題名を、サーバと同じく上限ちょうど（200字）まで打て、201字目は止まり、作れる', async () => {
    // 画面の上限はサーバ（utf8.RuneCountInString）と同じくコードポイントで数える（v-max-chars）。
    // maxlength は UTF-16 の単位で数え、サロゲートの絵文字を 100字で止めていた
    const page = c.page
    await page.goto(`/p/${c.key}/backlog`)
    await page.getByRole('button', { name: /新規チケット/ }).first().click()
    const dialog = page.getByRole('dialog')
    const title = dialog.getByRole('textbox', { name: /タイトル/ })
    await title.fill('😀'.repeat(MAX_TITLE))
    expect([...(await title.inputValue())]).toHaveLength(MAX_TITLE)
    await title.press('End')
    await title.pressSequentially('😀')
    expect([...(await title.inputValue())]).toHaveLength(MAX_TITLE)
    // 一度に上限＋1字を入れても、上限で止まる
    await title.fill('😀'.repeat(MAX_TITLE + 1))
    expect([...(await title.inputValue())]).toHaveLength(MAX_TITLE)
    await expect(dialog.locator('.detail')).toHaveCount(0)
    const created = page.waitForResponse((r) => r.url().endsWith(`/projects/${c.key}/tickets`) && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: '作成', exact: true }).click()
    const res = await created
    expect(res.status()).toBe(201)
    expect([...((await res.json()) as { title: string }).title]).toHaveLength(MAX_TITLE)
  })
})

test.describe('数値と予定の境界値', () => {
  test('見積り：0 と小数は通り、負数は 422。上限は持たない（ApiDesign.md 9.3「0以上」）ので巨大な値も通り、詳細の欄をはみ出さない', async () => {
    const t = await ok('post', '/tickets', { type: 'task', title: '見積りの境界' })
    let version = t.version as number
    for (const [field, value, status] of [
      ['estimate_point', 0, 200], ['estimate_hours', 0, 200], ['estimate_point', 1.5, 200], ['estimate_hours', 0.25, 200],
      ['estimate_point', -1, 422], ['estimate_hours', -0.5, 422], ['estimate_point', 1e20, 200], ['estimate_hours', 99999999.99, 200],
    ] as const) {
      const r = await api('patch', `/tickets/${t.seq}`, { [field]: value }, version)
      expect(r.status(), `${field}=${value}: ${await r.text()}`).toBe(status)
      if (r.ok()) version = ((await r.json()) as { version: number }).version
    }
    for (const width of [1440, 390]) {
      await c.page.setViewportSize({ width, height: 900 })
      await c.page.goto(`/p/${c.key}/tickets/${t.seq}`)
      await expect(c.page.locator('.title-view')).toHaveText('見積りの境界')
      const wide = await c.page.evaluate(() => {
        const out: number[] = []
        for (const el of document.querySelectorAll<HTMLElement>('body *')) {
          const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('')
          if (!/pt|h/.test(own) || !/\d{6,}|e\+/.test(own)) continue
          const r = el.getBoundingClientRect()
          const b = (el.closest('section') ?? el.parentElement!).getBoundingClientRect()
          out.push(Math.round(r.right - b.right))
        }
        return out
      })
      expect(wide.length, '巨大な見積りが詳細に出る').toBeGreaterThan(0)
      for (const o of wide) expect(o).toBeLessThanOrEqual(1)
    }
    await c.page.setViewportSize({ width: 1440, height: 900 })
  })

  test('予定：開始が期限より後は 422。うるう日・年をまたぐ終日は、その日付のまま詳細に出る', async () => {
    const t = await ok('post', '/tickets', { type: 'task', title: '予定の境界' })
    const bad = await api('patch', `/tickets/${t.seq}`, { all_day: false, start_at: Date.UTC(2028, 0, 2), due_at: Date.UTC(2028, 0, 1) }, t.version)
    expect(bad.status()).toBe(422)

    // 基準のタイムゾーン（Asia/Tokyo）の 2028-02-29 0時〜3月1日0時＝うるう日の終日
    const leap = await ok('patch', `/tickets/${t.seq}`, { all_day: true, start_at: Date.UTC(2028, 1, 28, 15), due_at: Date.UTC(2028, 1, 29, 15) }, t.version)
    await c.page.goto(`/p/${c.key}/tickets/${t.seq}`)
    await expect(c.page.locator('.detail-body')).toContainText(/2028[/-]0?2[/-]29/)

    // 12/31〜1/1 の2日間（年をまたぐ）
    await ok('patch', `/tickets/${t.seq}`, { all_day: true, start_at: Date.UTC(2028, 11, 30, 15), due_at: Date.UTC(2029, 0, 1, 15) }, leap.version)
    await c.page.reload()
    await expect(c.page.locator('.detail-body')).toContainText(/2028[/-]12[/-]31/)
    await expect(c.page.locator('.detail-body')).toContainText(/2029[/-]0?1[/-]0?1/)
  })
})

// ── 特殊文字の表示 ─────────────────────────────────────

/**
 * 画面の中で札（T1- など）から始まる文字を持つ一番内側の要素を集め、
 * 文字がそのままか・入れ物からはみ出していないかを返す。
 */
async function inspect(page: Page, tag: string) {
  return page.evaluate((tag) => {
    const out: { text: string; overflow: number; container: string }[] = []
    const all = [...document.querySelectorAll<HTMLElement>('body *')]
    for (const el of all) {
      if (el.closest('script, style, [aria-hidden="true"]')) continue
      const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('')
      if (!own.includes(`${tag}-`)) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      const box = el.closest<HTMLElement>('tr, li, article, .row, .bar, .dash-row, .tl-row, [role="row"], .card') ?? el.parentElement!
      const b = box.getBoundingClientRect()
      // **見えている範囲で測る。** 切り取る祖先（overflow が visible でない）の外は描かれない
      let right = r.right
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (getComputedStyle(p).overflowX !== 'visible') { right = Math.min(right, p.getBoundingClientRect().right); break }
      }
      out.push({ text: el.textContent ?? '', overflow: Math.round(right - b.right), container: `${box.tagName}.${box.className}` })
    }
    return out
  }, tag)
}

/**
 * 題名から HTML が注入されていないか。**CSP がインラインの onerror を止めるので、`__pwned` だけでは注入を検知できない**
 * （対照で確かめた）。注入された要素そのものを数える
 */
async function injected(page: Page): Promise<number> {
  return page.evaluate(() =>
    document.querySelectorAll('img[src="x"]').length +
    [...document.querySelectorAll('script:not([src])')].filter((x) => x.textContent?.includes('__pwned')).length +
    [...document.querySelectorAll('b')].filter((x) => x.textContent === '太字' || x.textContent === 'エピック').length,
  )
}

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  const path = info.outputPath(`${name}.png`)
  await page.screenshot({ path, fullPage: true })
  await info.attach(name, { path, contentType: 'image/png' })
}

for (const width of [1440, 390]) {
  test.describe(`特殊文字の題名を表示する（${width}px）`, () => {
    for (const screen of [
      { name: 'バックログ', path: () => `/p/${c.key}/backlog`, tags: TRICKY.map((t) => t.tag) },
      { name: '詳細', path: () => `/p/${c.key}/tickets/${c.seqs.T6}`, tags: ['T6'] },
      { name: '詳細（HTML）', path: () => `/p/${c.key}/tickets/${c.seqs.T2}`, tags: ['T2'] },
      { name: '検索', path: () => `/p/${c.key}/search`, tags: TRICKY.map((t) => t.tag) },
      { name: 'ガント', path: () => `/p/${c.key}/gantt`, tags: TRICKY.map((t) => t.tag) },
      { name: 'タイムライン', path: () => `/p/${c.key}/timeline`, tags: [] as string[] },
      { name: 'ダッシュボード', path: () => `/p/${c.key}`, tags: TRICKY.slice(0, 5).map((t) => t.tag) },
    ]) {
      test(`${screen.name}：実行されず、文字がそのまま出て、入れ物からはみ出さない`, async ({}, info) => {
        const page = c.page
        await page.setViewportSize({ width, height: 900 })
        await page.addInitScript(() => { (window as unknown as { __pwned: number }).__pwned = 0 })
        let dialogs = 0
        page.on('dialog', (d) => { dialogs++; void d.dismiss() })
        await page.goto(screen.path())
        // 見えている要素だけを数える（inspect は幅・高さ0を除く）。タイムラインは帯が描かれるまで待つ
        if (screen.tags.length === 0) await expect(page.locator('.bar').first()).toBeVisible({ timeout: 10_000 })
        for (const tag of screen.tags) {
          const want = TRICKY.find((t) => t.tag === tag)!.title
          await expect.poll(() => inspect(page, tag).then((xs) => xs.length), `${tag} が見える`).toBeGreaterThan(0)
          const found = await inspect(page, tag)
          // 文字が化けない：タブは HTML では空白に畳まれるが、textContent には残る
          expect(found.some((f) => f.text.includes(want)), `${tag}: ${JSON.stringify(found.map((f) => f.text))}`).toBe(true)
          for (const f of found) expect(f.overflow, `${tag} が ${f.container} からはみ出す`).toBeLessThanOrEqual(1)
        }
        // 頁が横にはみ出さない
        expect(await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
        expect(await page.evaluate(() => (window as unknown as { __pwned: number }).__pwned)).toBe(0)
        expect(await injected(page)).toBe(0)
        expect(dialogs).toBe(0)
        await shot(page, info, `${screen.name}-${width}`)
        await page.setViewportSize({ width: 1440, height: 900 })
      })
    }
  })
}

test('通知（モック）：題名と本文の特殊文字は実行されず、そのまま出て、行からはみ出さない', async ({ browser }, info) => {
  const page = await (await browser.newContext()).newPage()
  await page.addInitScript(() => { (window as unknown as { __pwned: number }).__pwned = 0 })
  const rows = TRICKY.map((t, i) => ({
    id: `n${i}`, kind: 'test.text', title: t.title, body: t.title, link: '/projects', link_label: t.title,
    project: { key: 'demo', name: 'デモ' }, source: { id: null, name: 'PB' }, created_at: Date.UTC(2026, 10, 1, i), read_at: null,
  }))
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/me') {
      return route.fulfill({ json: {
        actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: ['project.view'], projects: [], expires_at: 4070908800000,
      } })
    }
    if (path === '/api/v1/me/notifications/unread-count') return route.fulfill({ json: { count: rows.length } })
    if (path === '/api/v1/me/notifications') return route.fulfill({ json: { items: rows, page: 1, per_page: 50, total: rows.length, total_pages: 1 } })
    return route.fulfill({ json: { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 } })
  })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/notifications')
    await expect(page.locator('article.row')).toHaveCount(rows.length)
    for (const t of TRICKY) {
      const found = await inspect(page, t.tag)
      expect(found.some((f) => f.text.includes(t.title)), t.tag).toBe(true)
      for (const f of found) expect(f.overflow, `${t.tag} が ${f.container} からはみ出す`).toBeLessThanOrEqual(1)
    }
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => (window as unknown as { __pwned: number }).__pwned)).toBe(0)
    expect(await injected(page)).toBe(0)
    await shot(page, info, `通知-${width}`)
  }
  await page.context().close()
})

// ── URL に入る文字 ─────────────────────────────────────

test.describe('URL に入る文字', () => {
  const Q = '50% & #1 ?a+b c'

  test.beforeAll(async () => {
    await ok('post', '/tickets', { type: 'task', title: `記号 ${Q} の題名` })
    await ok('post', '/tickets', { type: 'task', title: '記号を含まない題名' })
  })

  for (const where of ['backlog', 'search'] as const) {
    test(`${where}：% & # ? + と空白で探すと URL に載り、再読み込みしても同じ結果`, async () => {
      const page = c.page
      await page.goto(`/p/${c.key}/${where}`)
      const box = page.getByRole('searchbox').first()
      await box.fill(Q)
      await box.press('Enter')
      await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(Q)
      await expect(page.getByText(`記号 ${Q} の題名`).first()).toBeVisible()
      await expect(page.getByText('記号を含まない題名')).toHaveCount(0)
      await page.reload()
      await expect(box).toHaveValue(Q)
      await expect(page.getByText(`記号 ${Q} の題名`).first()).toBeVisible()
      await expect(page.getByText('記号を含まない題名')).toHaveCount(0)
    })
  }
})
