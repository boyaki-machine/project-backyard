import { expect, test, type Page, type Request, type Route } from '@playwright/test'

import { mockSession, shot } from './fixtures'

/**
 * ログイン・自分の設定・進捗分析のモバイル表示（GuiDesign.md 2.7.5）。6端末に流す。
 *
 * API は手元のモックで、送った要求を控える。**ログインはパスキーを押せる端末かで並びが変わる**
 * （WebAuthn が無い・IP アドレスで開いたときは PC と同じ並び）ので、期待値は開いた頁の
 * `passkeySupported` と同じ判定から求める。:5173 へは `localhost` で向けること（Testing.md 6.1）。
 */

const KEY = 'demo'

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** 頁の横に溢れが無いか（2.7.4。表は表の中だけで横に送る） */
async function noPageOverflow(page: Page) {
  const { doc, vw } = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }))
  expect(doc).toBeLessThanOrEqual(vw + 1)
}

// ── ログイン ────────────────────────────────────────────

test('ログインはパスキーを先頭の主ボタンにし、メールとパスワードをその下に置く', async ({ page }, testInfo) => {
  await page.route('**/api/v1/**', (route) =>
    reply(route, { error: { code: 'unauthenticated', message: 'ログインしてください' } }, 401),
  )
  await page.goto('/login')
  const form = page.locator('form.card')
  await expect(form.locator('input[name="email"]')).toBeVisible()

  const usable = await page.evaluate(
    () =>
      typeof window.PublicKeyCredential === 'function' &&
      typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function' &&
      typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' &&
      !/^\d{1,3}(\.\d{1,3}){3}$/.test(location.hostname) &&
      !location.hostname.includes(':'),
  )
  testInfo.annotations.push({ type: 'passkey', description: usable ? '押せる' : '押せない' })

  // 入力欄は 16px・高さ 44px（2.7.4。iOS は 16px 未満の欄に触れると画面を拡大する）
  const email = form.locator('input[name="email"]')
  if (usable) {
    const passkey = form.getByTestId('passkey-login')
    await expect(passkey).toHaveCount(1)
    await expect(passkey).toHaveClass(/primary/)
    // 置き場の順（読み上げとフォーカスの順）でも、見た目の上下でも、パスキーがメールより先
    const order = await form.evaluate((f) => {
      const all = [...f.querySelectorAll('button, input')]
      return { passkey: all.findIndex((e) => e.getAttribute('data-testid') === 'passkey-login'), email: all.findIndex((e) => e.getAttribute('name') === 'email') }
    })
    expect(order.passkey).toBeLessThan(order.email)
    const pk = (await passkey.boundingBox())!
    const em = (await email.boundingBox())!
    expect(pk.y + pk.height).toBeLessThanOrEqual(em.y)
    expect(Math.round(pk.height)).toBeGreaterThanOrEqual(44)
    // パスワードの送信は一段控えめ（主ボタンは1つ）
    await expect(form.locator('button[type="submit"]')).toHaveClass(/secondary/)
    // 鍵盤が主ボタンを覆わないよう、メールの欄にフォーカスを置かない
    await expect(email).not.toBeFocused()
    expect(await email.evaluate((e) => getComputedStyle(e).fontSize)).toBe('16px')
    expect(Math.round((await email.boundingBox())!.height)).toBeGreaterThanOrEqual(44)
  } else {
    // 押せないときは PC と同じ並び（パスキーを主ボタンにしない）
    await expect(form.locator('.passkey.primary')).toHaveCount(0)
    await expect(form.locator('button[type="submit"]')).not.toHaveClass(/secondary/)
  }
  // カードの上端（題名）が画面の外へ切れない。横持ちで高さが足りなければスクロールで届く
  const brand = page.locator('.brand')
  await brand.scrollIntoViewIfNeeded()
  expect((await brand.boundingBox())!.y).toBeGreaterThanOrEqual(0)
  // 主ボタンの文字は中央（ボタンは flex で描かれる）
  if (usable) {
    const centered = await form.getByTestId('passkey-login').evaluate((e) => {
      const r = e.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(e)
      const t = range.getBoundingClientRect()
      return Math.abs(t.left - r.left - (r.right - t.right))
    })
    expect(centered).toBeLessThanOrEqual(2)
  }
  await noPageOverflow(page)
  await shot(page, testInfo, 'login')
})

test('ログインのパスキーの主ボタンを押すと、パスキーの確認を始める', async ({ page }) => {
  const started: Request[] = []
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/v1/auth/passkey')) {
      started.push(route.request())
      return reply(route, { error: { code: 'internal_error', message: '検証用に止めました' } }, 500)
    }
    return reply(route, { error: { code: 'unauthenticated', message: 'ログインしてください' } }, 401)
  })
  await page.goto('/login')
  const passkey = page.locator('form.card .passkey.primary')
  test.skip((await passkey.count()) === 0, 'この端末のブラウザではパスキーを押せない（PC と同じ並び。上の試験が確かめる）')
  await passkey.click()
  await expect.poll(() => started.length).toBeGreaterThan(0)
  expect(started[0].method()).toBe('POST')
  await expect(page.getByRole('alert')).toContainText('検証用に止めました')
})

// ── 自分の設定 ──────────────────────────────────────────

test('自分の設定は、表示モード・テーマ・色相を先頭に置き、テーマを変えると保存する', async ({ page }, testInfo) => {
  await mockSession(page)
  const patches: unknown[] = []
  await page.route('**/api/v1/me', async (route) => {
    if (route.request().method() === 'PATCH') patches.push(route.request().postDataJSON())
    return route.fallback()
  })
  await page.goto('/me')

  const blocks = page.locator('.blocks')
  const design = page.getByTestId('design-block')
  await expect(design).toBeVisible()
  // 置き場の順でも先頭（Teleport で移す。CSS の order では並べ替えない）
  const first = blocks.locator(':scope > .design-top > .block, :scope > .block').first()
  await expect(first).toHaveAttribute('data-testid', 'design-block')
  await expect(design.getByTestId('view-mode')).toBeVisible()
  await expect(design.getByText('テーマ', { exact: true })).toBeVisible()
  await expect(design.getByText('色相', { exact: true })).toBeVisible()
  // 画面名は上部バーが出す。PC の見出しは二重に出さない（2.7.3）
  await expect(page.locator('.page-header')).toHaveCount(0)

  // テーマを変えると見た目が変わり、保存を送る
  await design.getByRole('radio', { name: 'ダーク' }).check()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => patches).toContainEqual({ theme: 'dark' })
  await design.getByRole('radio', { name: 'グリーン' }).check()
  await expect.poll(() => patches).toContainEqual({ hue: 'green' })

  // 押せる大きさ（2.7.4）と、入力欄の 16px
  const label = design.locator('.choices label').first()
  expect(Math.round((await label.boundingBox())!.height)).toBeGreaterThanOrEqual(44)
  const name = page.locator('.blocks input[type="text"]').first()
  expect(await name.evaluate((e) => getComputedStyle(e).fontSize)).toBe('16px')
  await noPageOverflow(page)
  await shot(page, testInfo, 'me')
})

test('自分の設定で表示モードを PC にすると、PC のシェルに切り替わる', async ({ page }) => {
  await mockSession(page)
  await page.goto('/me')
  await expect(page.getByTestId('mobile-shell')).toBeVisible()
  await page.getByTestId('view-mode').getByRole('radio', { name: 'PC' }).check()
  await expect(page.getByTestId('mobile-shell')).toHaveCount(0)
  // PC の画面では「デザイン」は元の位置（基本情報の後）
  await expect(page.locator('.page-header')).toHaveCount(1)
  await expect(page.locator('.blocks > .block').first()).not.toHaveAttribute('data-testid', 'design-block')
})

// ── 進捗分析 ────────────────────────────────────────────

const counts = (over: Record<string, number> = {}) => ({
  runs_count: 3, failed_count: 0, abandoned_count: 0, tickets_count: 2, evaluation_count: 1,
  run_tokens: 12000, run_tokens_missing: 0, evaluation_tokens: 3000, evaluation_tokens_missing: 0,
  wall_clock_min: 40, wall_clock_min_missing: 0, turns: 30, turns_missing: 0, ...over,
})

async function mockUsage(page: Page) {
  const daily = ['2026-11-24', '2026-11-25', '2026-11-26'].map((date, i) =>
    ({ ...counts({ run_tokens: 4000 * (i + 1), evaluation_tokens: 1000 * i }), date }))
  const usage = {
    from_date: '2026-11-24', to_date: '2026-11-26', timezone: 'Asia/Tokyo', totals: counts(), daily,
    models: [
      { ...counts(), client_kind: 'claude_code', model_name: 'claude', model_version: 'opus' },
      { ...counts({ run_tokens_missing: 1 }), client_kind: null, model_name: null, model_version: null },
    ],
  }
  const runs = {
    items: [
      { run_id: 'R1', seq: 12, submitted_at: Date.UTC(2026, 10, 26, 3), status: 'completed', ticket_status_category: 'done', client_kind: 'claude_code', model_name: 'claude', model_version: 'opus', tokens: 8000, turns: 20, wall_clock_min: 25 },
      { run_id: 'R2', seq: 14, submitted_at: Date.UTC(2026, 10, 25, 3), status: 'partial', ticket_status_category: 'in_progress', client_kind: null, model_name: null, model_version: null, tokens: null, turns: null, wall_clock_min: null },
    ],
    page: 1, per_page: 50, total: 2, total_pages: 1,
  }
  await page.route(`**/api/v1/projects/${KEY}/agent-usage**`, (route) => {
    const path = new URL(route.request().url()).pathname
    return reply(route, path.endsWith('/runs') ? runs : usage)
  })
}

test('進捗分析は、グラフを1つずつ縦に積み、表をカードに畳む', async ({ page }, testInfo) => {
  await mockSession(page)
  await mockUsage(page)
  await page.goto(`/p/${KEY}/insights`)
  const root = page.getByTestId('mobile-insights')
  await expect(root).toBeVisible()

  // 表は出さない（横に送らせない）
  await expect(root.locator('table')).toHaveCount(0)
  await expect(root.getByTestId('insights-totals').locator('.tile')).toHaveCount(8)
  await expect(root.getByTestId('insights-chart')).toHaveCount(1)
  await expect(root.getByTestId('insights-day')).toHaveCount(3)
  await expect(root.getByTestId('insights-model')).toHaveCount(2)
  await expect(root.getByTestId('insights-model').nth(1)).toContainText('不明')
  await expect(root.getByTestId('insights-run')).toHaveCount(2)
  await expect(root.getByTestId('insights-run').nth(1)).toContainText('未計測')

  // グラフ・カードは縦に積む（左端がそろい、上下に重ならない）
  const boxes = await Promise.all(
    [root.getByTestId('insights-totals'), root.getByTestId('insights-chart'), root.getByTestId('insights-model').first(), root.getByTestId('insights-run').first()]
      .map(async (l) => (await l.boundingBox())!),
  )
  for (let i = 1; i < boxes.length; i++) {
    expect(Math.abs(boxes[i].x - boxes[0].x)).toBeLessThanOrEqual(1)
    expect(boxes[i].y).toBeGreaterThanOrEqual(boxes[i - 1].y + boxes[i - 1].height)
  }
  // 最も多い日の棒が枠いっぱいになる（目盛りは実行と評価の多い方）
  const widths = await root.getByTestId('insights-day').last().locator('.track').first().evaluate((t) => ({
    track: t.getBoundingClientRect().width,
    bar: t.firstElementChild!.getBoundingClientRect().width,
  }))
  expect(Math.abs(widths.bar - widths.track)).toBeLessThanOrEqual(1)

  // 期間の入力欄は 16px
  expect(await root.locator('input[type="date"]').first().evaluate((e) => getComputedStyle(e).fontSize)).toBe('16px')
  // 期間の入力欄はカードの内側に収まる。iOS Safari は既定の見た目のままだと欄に固有の幅を持たせて
  // 枠の外へ溢れる（WebKit のエミュレーションでは再現しないため、既定の見た目が外れていることも見る）
  const period = (await root.locator('form.period').boundingBox())!
  for (const input of await root.locator('input[type="date"]').all()) {
    const box = (await input.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(period.x)
    expect(box.x + box.width).toBeLessThanOrEqual(period.x + period.width - 1)
    expect(await input.evaluate((e) => getComputedStyle(e).appearance)).toBe('none')
  }
  await noPageOverflow(page)
  await shot(page, testInfo, 'insights')
  await root.getByTestId('insights-chart').scrollIntoViewIfNeeded()
  await shot(page, testInfo, 'insights-chart')

  // 実行明細のカードを押すと、そのチケットの詳細へ進む
  await root.getByTestId('insights-run').first().click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/tickets/12`))
})

test('進捗分析の期間を変えて更新すると、その期間で取り直す', async ({ page }) => {
  await mockSession(page)
  await mockUsage(page)
  const queries: URLSearchParams[] = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname === `/api/v1/projects/${KEY}/agent-usage`) queries.push(u.searchParams)
  })
  await page.goto(`/p/${KEY}/insights`)
  const root = page.getByTestId('mobile-insights')
  await expect(root.getByTestId('insights-chart')).toBeVisible()
  await root.locator('input[type="date"]').first().fill('2026-11-01')
  await root.getByRole('button', { name: '更新', exact: true }).click()
  await expect.poll(() => queries.map((q) => q.get('from_date'))).toContain('2026-11-01')
})

test('analytics.view が無ければ「その他」に進捗分析を出さない', async ({ page }) => {
  await mockSession(page, { withoutProjectPermissions: ['analytics.view'] })
  // 「その他」のプロジェクトの項目は、開いたプロジェクトについて出す（2.7.3「タブの先のプロジェクト」）
  await page.goto(`/p/${KEY}`)
  await expect(page.getByTestId('mobile-shell')).toBeVisible()
  await page.goto('/more')
  await expect(page.getByTestId('mobile-more')).toBeVisible()
  await expect(page.locator('[data-item="docs"]')).toHaveCount(1)
  await expect(page.locator('[data-item="insights"]')).toHaveCount(0)
})

test('analytics.view があれば「その他」から進捗分析を開ける', async ({ page }) => {
  await mockSession(page)
  await mockUsage(page)
  await page.goto(`/p/${KEY}`)
  await expect(page.getByTestId('mobile-shell')).toBeVisible()
  await page.goto('/more')
  await page.locator('[data-item="insights"]').click()
  await expect(page.getByTestId('mobile-insights')).toBeVisible()
  await expect(page.getByTestId('mobile-topbar').locator('.title')).toHaveText('進捗分析')
})

// ── アクセストークン ────────────────────────────────────

test('アクセストークンの表は表の中だけで横に送り、頁を横に溢れさせない', async ({ page }, testInfo) => {
  await mockSession(page)
  await page.route('**/api/v1/me/tokens', (route) =>
    reply(route, {
      items: [{ id: 'tk1', name: 'CLI (MacBook)', token_prefix: 'pb_api_O', scopes: [], issued_at: 1795957783614, last_used_at: null, expires_at: 1796044183667, status: 'active' }],
    }),
  )
  await page.goto('/me/tokens')
  await expect(page.locator('table.tokens tbody tr')).toHaveCount(1)
  // 見出しの `.sr-only`（position: absolute）が表を基準に置かれず、頁を 318px 横に送ったことがある
  await noPageOverflow(page)
  await shot(page, testInfo, 'me-tokens')
})
