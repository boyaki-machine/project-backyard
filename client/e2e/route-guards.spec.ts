import { expect, test, type Page } from '@playwright/test'
import { EDIT_PERMS, mockBacklogWorld, row, titles, type BacklogWorld } from './fixtures/backlog-world'

/**
 * ルートガード（`client/src/router/guards.ts`、`GuiDesign.md` 7.2）と、画面の往復・再読み込み。
 *
 * **ガードの判定は `/me` の応答だけで決まる**ので、API はモックで足りる（`Testing.md` 6.3）。
 * ログインを挟む遷移（深いリンク→ログイン→元の頁）は実サーバの `deep-link-login.spec.ts`。
 *
 * 分岐ごとに**通る側と弾かれる側**を1件ずつ置く。
 */

interface MeShape {
  /** システム全体の権限（管理の画面） */
  system?: string[]
  /** プロジェクトごとの権限。ここに無いプロジェクトは「到達できない」 */
  projects?: Record<string, string[]>
  mustChange?: boolean
}

/** `/me` を差し替える。**`mockBacklogWorld` の後に呼ぶ**（後から足した route が先に当たる） */
async function meAs(page: Page, me: MeShape): Promise<void> {
  const projects = me.projects ?? { demo: EDIT_PERMS }
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        actor: {
          id: '01K00000000000000000000000', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null,
          locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: me.mustChange === true,
        },
        permissions: me.system ?? [],
        projects: Object.entries(projects).map(([key, permissions]) => ({ key, name: `${key} の計画`, roles: ['project_member'], permissions })),
        features: { delegation: false },
        expires_at: 4070908800000,
      }),
    }),
  )
}

/** Docs の口（`doc-classification.spec.ts` と同じ形） */
async function mockDocs(page: Page): Promise<void> {
  const doc = { id: 'id-rules', path: 'rules', slug: 'rules', title: '規約', pack_mode: 'full', classification: 'general', version: 1, sort_order: 10, updated_at: 1787976720000, children: [] }
  await page.route('**/api/v1/projects/demo/docs**', (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname)
    if (path === '/api/v1/projects/demo/docs') {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ classifications: [{ key: 'general', label: '一般', editable: true, hidden_from: [] }], default_classification: 'general', items: [doc] }) })
    }
    if (path === '/api/v1/projects/demo/docs/rules') {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...doc, parent_path: null, body_md: '規約の本文', outline: [], created_by: null, updated_by: null, created_at: 1787976720000 }) })
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_found', message: '文書が見つかりません', details: [] } }) })
  })
}

async function world(page: Page, n = 4): Promise<BacklogWorld> {
  return mockBacklogWorld(page, { items: Array.from({ length: n }, (_, i) => row(i + 1, `行${i + 1}`)) })
}

/** 一覧の行を縦に送っている要素の scrollTop（行から上へ辿って最初にスクロールできる要素） */
async function listScroll(page: Page): Promise<number> {
  return page.locator('.row', { has: page.locator('.title-text', { hasText: /^行1$/ }) }).evaluate((row) => {
    for (let e: HTMLElement | null = row.parentElement; e; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY
      if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e.scrollTop
    }
    return document.scrollingElement?.scrollTop ?? 0
  })
}

/** チケット検索（PC）の行と題名のリンク。入れ物は `.page-body`（SearchPage.vue） */
const searchRows = (page: Page) => page.locator('a.search-title')
const searchLink = (page: Page, title: string) => page.locator('a.search-title', { hasText: new RegExp(`^${title}$`) })

/** チケット検索の結果を縦に送っている要素の scrollTop（行から上へ辿って最初にスクロールできる要素） */
async function searchScroll(page: Page): Promise<number> {
  return searchLink(page, '行1').evaluate((row) => {
    for (let e: HTMLElement | null = row.parentElement; e; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY
      if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e.scrollTop
    }
    return document.scrollingElement?.scrollTop ?? 0
  })
}

const forbidden = (page: Page) => page.getByText('このページを表示する権限がありません')
const notFound = (page: Page) => page.getByText('ページが見つかりません')

test.describe('ガードの分岐', () => {
  test('ログイン済みで /login を開くとプロジェクト一覧へ送る', async ({ page }) => {
    await world(page)
    await page.goto('/login?redirect=/p/demo/backlog')
    await expect(page).toHaveURL(/\/projects$/)
  })

  test('/ はプロジェクト一覧へ送る', async ({ page }) => {
    await world(page)
    await page.goto('/')
    await expect(page).toHaveURL(/\/projects$/)
  })

  test('到達できないプロジェクト（無い・メンバーでない）は 404。メンバーなら開ける', async ({ page }) => {
    await world(page)
    await meAs(page, { projects: { demo: EDIT_PERMS } })
    // alt はモックの世界にはあるが、/me に無い＝メンバーでない
    for (const path of ['/p/nope/backlog', '/p/alt/backlog', '/p/alt']) {
      await page.goto(path)
      await expect(page, path).toHaveURL(/\/404$/)
      await expect(notFound(page)).toBeVisible()
    }
    await page.goto('/p/demo/backlog')
    await expect(page).toHaveURL(/\/p\/demo\/backlog$/)
  })

  test('メンバーでも権限が無ければ 403。無いプロジェクトは権限より先に 404（存在を漏らさない）', async ({ page }) => {
    await world(page)
    await meAs(page, { projects: { demo: ['project.view'] } })
    await page.goto('/p/demo/backlog')
    await expect(page).toHaveURL(/\/403$/)
    await expect(forbidden(page)).toBeVisible()
    // project.view だけでホームは開ける
    await page.goto('/p/demo')
    await expect(page).toHaveURL(/\/p\/demo$/)
    // 無いプロジェクトは、権限より先に 404
    await page.goto('/p/nope/settings')
    await expect(page).toHaveURL(/\/404$/)
  })

  for (const c of [
    { path: '/admin/users', system: ['user.manage'] },
    { path: '/admin/settings', system: ['system.settings'] },
    { path: '/admin/audit', system: ['auditlog.view'] },
    { path: '/p/demo/settings', project: ['project.view', 'project.edit'] },
    { path: '/p/demo/settings/agents', project: ['project.view', 'agent.setup'] },
    { path: '/p/demo/insights', project: ['project.view', 'analytics.view'] },
    { path: '/p/demo/gantt', project: ['project.view', 'plan.view', 'ticket.view'] },
    { path: '/p/demo/docs', project: ['project.view', 'doc.view'] },
    { path: '/p/demo/search', project: ['project.view', 'ticket.view'] },
  ]) {
    test(`${c.path}：権限が無ければ直に開いても 403、あれば開ける`, async ({ page }) => {
      await world(page)
      await mockDocs(page)
      await meAs(page, { system: [], projects: { demo: ['project.view'] } })
      await page.goto(c.path)
      await expect(page).toHaveURL(/\/403$/)
      await expect(forbidden(page)).toBeVisible()

      await meAs(page, { system: c.system ?? [], projects: { demo: c.project ?? ['project.view'] } })
      await page.goto(c.path)
      await expect(page).toHaveURL(new RegExp(`${c.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
      await expect(forbidden(page)).toHaveCount(0)
    })
  }

  test('自分の設定（/me・/me/tokens・/me/agents）は、権限を1つも持たなくても直に開ける', async ({ page }) => {
    await world(page)
    await meAs(page, { system: [], projects: {} })
    for (const path of ['/me', '/me/tokens', '/me/agents']) {
      await page.goto(path)
      await expect(page, path).toHaveURL(new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
      await expect(forbidden(page)).toHaveCount(0)
      await expect(notFound(page)).toHaveCount(0)
    }
  })

  test('403 と 404 の頁から、プロジェクト一覧へ戻れる', async ({ page }) => {
    await world(page)
    await meAs(page, { projects: { demo: ['project.view'] } })
    for (const path of ['/p/demo/backlog', '/p/nope']) {
      await page.goto(path)
      await page.getByRole('link', { name: 'プロジェクト一覧へ戻る' }).click()
      await expect(page).toHaveURL(/\/projects$/)
    }
  })
})

test.describe('旧ルートと未知のパス', () => {
  test('旧ルート /p/:key/tickets は、クエリを保ってバックログへ移る', async ({ page }) => {
    const w = await world(page)
    await page.goto('/p/demo/tickets?q=%E8%A1%8C&assignee=me')
    await expect(page).toHaveURL(/\/p\/demo\/backlog\?q=%E8%A1%8C&assignee=me$/)
    await expect.poll(() => w.lists().at(-1)?.query.get('q')).toBe('行')
  })

  test('未知のパスは見つからないと出し、URL はそのまま残す', async ({ page }) => {
    await world(page)
    for (const path of ['/p/demo/unknown', '/no/such/page']) {
      await page.goto(path)
      await expect(notFound(page), path).toBeVisible()
      await expect(page).toHaveURL(new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
    }
  })

  test('末尾のスラッシュと大文字小文字の違いは、同じ画面として開く', async ({ page }) => {
    await world(page)
    await page.goto('/p/demo/backlog/')
    await expect.poll(() => titles(page.locator('body'))).toHaveLength(4)
    await page.goto('/PROJECTS')
    await expect(notFound(page)).toHaveCount(0)
    await expect(page.getByRole('heading', { name: /プロジェクト/ }).first()).toBeVisible()
  })
})

test.describe('往復と再読み込み', () => {
  test('一覧 → 詳細 → 文書 → 戻る → 戻る → 進む で、頁と検索語と一覧の位置が戻る。詳細を開いている間は一覧の位置を保つ', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: Array.from({ length: 80 }, (_, i) => row(i + 1, `行${i + 1}`)) })
    await mockDocs(page)
    await meAs(page, { projects: { demo: [...EDIT_PERMS, 'doc.view'] } })
    await page.setViewportSize({ width: 1440, height: 700 })
    await page.goto('/p/demo/backlog?q=%E8%A1%8C')
    await expect.poll(() => titles(page.locator('body'))).toHaveLength(80)

    // 一覧を下のほうへ送る（ticket-detail-navigation と同じ測り方）。**押す行を画面に入れてから測る**——
    // 画面の外の行を押すと、Playwright が押す前にその行まで送り、離れたときの位置が変わる
    await page.getByRole('link', { name: '行40', exact: true }).scrollIntoViewIfNeeded()
    const before = await listScroll(page)
    expect(before).toBeGreaterThan(0)

    await page.getByRole('link', { name: '行40', exact: true }).click()
    await expect(page).toHaveURL(/\/p\/demo\/tickets\/40\?/)
    await expect(page.locator('.title-view')).toHaveText('行40')
    // 詳細は同じ入れ物で開くので、押した行は見えたまま（GuiDesign.md 5.4）。一覧が縮んで箱が替わるので scrollTop では比べない
    await expect(page.locator('.row', { has: page.locator('.title-text', { hasText: /^行40$/ }) })).toBeInViewport()
    await page.getByRole('link', { name: 'Docs', exact: true }).click()
    await expect(page).toHaveURL(/\/p\/demo\/docs/)

    await page.goBack()
    await expect(page).toHaveURL(/\/p\/demo\/tickets\/40\?/)
    // 別の画面を挟んで戻ったら、離れたときの位置へ戻す（GuiDesign.md 3.3）。一覧は作り直されている
    await expect(page.locator('.row', { has: page.locator('.title-text', { hasText: /^行40$/ }) })).toBeInViewport()
    await page.goBack()
    await expect(page).toHaveURL(/\/p\/demo\/backlog\?q=%E8%A1%8C$/)
    await expect(page.getByRole('searchbox').first()).toHaveValue('行')
    await expect.poll(() => w.lists().at(-1)?.query.get('q')).toBe('行')
    await expect.poll(() => titles(page.locator('body'))).toHaveLength(80)
    await expect.poll(async () => Math.abs((await listScroll(page)) - before)).toBeLessThanOrEqual(2)

    await page.goForward()
    await expect(page).toHaveURL(/\/p\/demo\/tickets\/40\?/)
    await expect(page.locator('.title-view')).toHaveText('行40')
    await expect(page.locator('.row', { has: page.locator('.title-text', { hasText: /^行40$/ }) })).toBeInViewport()
  })

  test('メニューで一覧へ来たとき（同じ URL でも）と再読み込みでは、一覧は先頭から出る', async ({ page }) => {
    await mockBacklogWorld(page, { items: Array.from({ length: 80 }, (_, i) => row(i + 1, `行${i + 1}`)) })
    await mockDocs(page)
    await meAs(page, { projects: { demo: [...EDIT_PERMS, 'doc.view'] } })
    await page.setViewportSize({ width: 1440, height: 700 })
    const backlogByMenu = async () => {
      await page.getByRole('link', { name: /^バックログ/ }).click()
      await expect(page).toHaveURL(/\/p\/demo\/backlog$/)
      await expect.poll(() => titles(page.locator('body'))).toHaveLength(80)
      // 戻すなら描き終えた後なので、少し待ってから読む
      await page.waitForTimeout(300)
    }
    await page.goto('/p/demo/docs')
    await backlogByMenu()
    await page.getByRole('link', { name: '行60', exact: true }).scrollIntoViewIfNeeded()
    expect(await listScroll(page)).toBeGreaterThan(0)

    // 戻って、同じ履歴の位置へメニューで同じ URL を開き直す。**控えはある**が、戻る／進むではないので先頭から
    await page.goBack()
    await expect(page).toHaveURL(/\/p\/demo\/docs/)
    await backlogByMenu()
    expect(await listScroll(page)).toBe(0)

    // 同じ一覧でも、戻るなら位置が戻る（来かたの違いだけを見る）
    await page.getByRole('link', { name: '行60', exact: true }).scrollIntoViewIfNeeded()
    const before = await listScroll(page)
    await page.getByRole('link', { name: 'Docs', exact: true }).click()
    await expect(page).toHaveURL(/\/p\/demo\/docs/)
    await page.goBack()
    await expect.poll(async () => Math.abs((await listScroll(page)) - before)).toBeLessThanOrEqual(2)

    await page.reload()
    await expect.poll(() => titles(page.locator('body'))).toHaveLength(80)
    await page.waitForTimeout(300)
    expect(await listScroll(page)).toBe(0)
  })

  test('チケット検索：結果を送る → 文書 → 戻る → 進む → 戻る で、離れたときの位置へ戻る（GuiDesign.md 3.3）', async ({ page }) => {
    await mockBacklogWorld(page, { items: Array.from({ length: 80 }, (_, i) => row(i + 1, `行${i + 1}`)) })
    await mockDocs(page)
    await meAs(page, { projects: { demo: [...EDIT_PERMS, 'doc.view'] } })
    await page.setViewportSize({ width: 1440, height: 700 })
    await page.goto('/p/demo/search')
    await expect(searchRows(page)).toHaveCount(80)

    // **送る行を画面に入れてから測る**（押す前に Playwright が送ると値がずれる）
    await searchLink(page, '行40').scrollIntoViewIfNeeded()
    const before = await searchScroll(page)
    expect(before).toBeGreaterThan(0)

    await page.getByRole('link', { name: 'Docs', exact: true }).click()
    await expect(page).toHaveURL(/\/p\/demo\/docs/)
    await page.goBack()
    await expect(page).toHaveURL(/\/p\/demo\/search$/)
    await expect(searchRows(page)).toHaveCount(80)
    await expect.poll(async () => Math.abs((await searchScroll(page)) - before)).toBeLessThanOrEqual(2)

    // 進むで文書へ行き、もう一度戻っても同じ位置
    await page.goForward()
    await expect(page).toHaveURL(/\/p\/demo\/docs/)
    await page.goBack()
    await expect(page).toHaveURL(/\/p\/demo\/search$/)
    await expect(searchRows(page)).toHaveCount(80)
    await expect.poll(async () => Math.abs((await searchScroll(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('チケット検索：メニューで来たとき（控えのある履歴の位置でも）は先頭から出る', async ({ page }) => {
    await mockBacklogWorld(page, { items: Array.from({ length: 80 }, (_, i) => row(i + 1, `行${i + 1}`)) })
    await mockDocs(page)
    await meAs(page, { projects: { demo: [...EDIT_PERMS, 'doc.view'] } })
    await page.setViewportSize({ width: 1440, height: 700 })
    const searchByMenu = async () => {
      await page.getByRole('link', { name: 'チケット検索', exact: true }).click()
      await expect(page).toHaveURL(/\/p\/demo\/search$/)
      await expect(searchRows(page)).toHaveCount(80)
      // 戻すなら描き終えた後なので、少し待ってから読む
      await page.waitForTimeout(300)
    }
    await page.goto('/p/demo/docs')
    await searchByMenu()
    await searchLink(page, '行20').scrollIntoViewIfNeeded()
    expect(await searchScroll(page)).toBeGreaterThan(0)

    // 戻って、同じ履歴の位置へメニューで開き直す。**控えはある**が、戻る／進むではないので先頭から
    await page.goBack()
    await expect(page).toHaveURL(/\/p\/demo\/docs/)
    await searchByMenu()
    expect(await searchScroll(page)).toBe(0)

    // 対照：同じ一覧でも、戻るなら位置が戻る（来かたの違いだけを見る）
    await searchLink(page, '行20').scrollIntoViewIfNeeded()
    const before = await searchScroll(page)
    expect(before).toBeGreaterThan(0)
    await page.getByRole('link', { name: 'Docs', exact: true }).click()
    await expect(page).toHaveURL(/\/p\/demo\/docs/)
    await page.goBack()
    await expect.poll(async () => Math.abs((await searchScroll(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('通知の「未読だけ」は URL に残り、再読み込みしても未読だけを問い合わせる', async ({ page }) => {
    const w = await world(page)
    await page.goto('/notifications?filter=unread')
    await page.reload()
    await expect(page).toHaveURL(/filter=unread/)
    await expect.poll(() => w.sent.some((s) => s.path === '/api/v1/me/notifications' && s.query.get('filter') === 'unread')).toBe(true)
  })

  test('新しいプロジェクトのダイアログ（?new=1）は再読み込みしても開いたまま', async ({ page }) => {
    await world(page)
    await meAs(page, { system: ['project.create'], projects: { demo: EDIT_PERMS } })
    await page.goto('/projects?new=1')
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('詳細を開いたまま再読み込みすると、同じ一覧の上に同じ詳細を開く', async ({ page }) => {
    const w = await world(page)
    await page.goto('/p/demo/tickets/2?from=backlog&q=%E8%A1%8C')
    await expect(page).toHaveURL(/\/tickets\/2\?/)
    await page.reload()
    await expect(page).toHaveURL(/\/p\/demo\/tickets\/2\?from=backlog&q=%E8%A1%8C$/)
    await expect.poll(() => w.lists().at(-1)?.query.get('q')).toBe('行')
    await expect.poll(() => w.sent.filter((s) => s.path === '/api/v1/projects/demo/tickets/2').length).toBeGreaterThan(0)
  })
})
