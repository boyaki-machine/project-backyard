import { expect, test, type Page, type Route } from '@playwright/test'

import { layoutOf, mockSession, rotate, shot } from './fixtures'

/**
 * プロジェクト設定のモバイル表示（GuiDesign.md 2.7.5）。6端末に流す。
 *
 * **入口は項目のリストで、押すとその項目の画面へ進む**（項目の画面は URL を持たない。5.9）。
 * iPad 横はリストと項目を並べる。中身は PC のタブのまま使うので、ここでは「開ける・主な設定を
 * 変えられる・権限の無い項目が出ない・頁が横に溢れない」を確かめる。中身の規則は PC の spec が持つ。
 */

const KEY = 'demo'
const OWNER = [
  'project.view', 'project.edit', 'project.membership.manage', 'project.planning.manage', 'role.manage',
  'ticket.view', 'plan.view', 'doc.view', 'analytics.view',
]

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

interface Sent {
  patches: Record<string, unknown>[]
  memberPuts: { id: string; roles: string[] }[]
  tagPosts: Record<string, unknown>[]
}

/**
 * 共通のモック（シェル）の上に、プロジェクト設定の口を重ねる。**変更は覚えて次の応答に載せる**
 * （実サーバと同じく、変えた値が返る）。`without` は自分の権限から外すもの。
 */
async function setup(page: Page, without: string[] = []): Promise<Sent> {
  const perms = OWNER.filter((p) => !without.includes(p))
  await mockSession(page, { projectPermissions: perms, withoutProjectPermissions: without })
  const sent: Sent = { patches: [], memberPuts: [], tagPosts: [] }
  const project = {
    key: KEY, name: 'デモの計画', description: '', status: 'active', timezone: 'Asia/Tokyo',
    default_doc_classification: 'general', settings: {}, version: 1,
    workflow: { id: 'wf', name: '標準', statuses: [] },
    my_roles: ['project_owner'], my_permissions: perms,
    members: [
      { actor_id: 'me', kind: 'user', display_name: '検証 花子', email: 'e2e@example.com', roles: ['project_owner'], joined_at: 1788080592000 },
      { actor_id: 'm1', kind: 'user', display_name: '山田 太郎', email: 'm1@example.com', roles: ['project_member'], joined_at: 1788080592000 },
    ],
  }
  const tags: { id: string; name: string; ticket_count: number }[] = []
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === `/api/v1/projects/${KEY}`) {
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON()
        sent.patches.push(body)
        Object.assign(project, body, { version: project.version + 1 })
      }
      return reply(route, project)
    }
    const member = new RegExp(`^/api/v1/projects/${KEY}/members/([^/]+)$`).exec(path)
    if (member && req.method() === 'PUT') {
      const roles: string[] = req.postDataJSON().roles
      sent.memberPuts.push({ id: member[1], roles })
      const m = project.members.find((x) => x.actor_id === member[1])
      if (m) m.roles = roles
      return reply(route, {})
    }
    if (path === `/api/v1/projects/${KEY}/tags`) {
      if (req.method() === 'POST') {
        const body = req.postDataJSON()
        sent.tagPosts.push(body)
        const tag = { id: `t${tags.length + 1}`, name: body.name, ticket_count: 0 }
        tags.push(tag)
        return reply(route, tag, 201)
      }
      return reply(route, { items: tags })
    }
    // 表を出すために1件置く（空だと表が無く、見出しの `.sr-only` が頁を横に溢れさせる崩れを拾えない）
    if (path === `/api/v1/projects/${KEY}/sprints`) {
      return reply(route, {
        items: [{ id: 's1', name: 'Sprint 3', goal: 'チケットを扱えるようにする', start_at: 1787065200000, end_at: 1788274800000, all_day: true, status: 'planned', ticket_count: 4, closed_count: 0 }],
      })
    }
    if (path === '/api/v1/roles') {
      const keys = ['project_owner', 'project_manager', 'project_member', 'project_viewer']
      const names = ['プロジェクトオーナー', 'プロジェクトマネージャ', 'メンバー', '閲覧者']
      return reply(route, {
        items: keys.map((key, i) => ({ key, scope: 'project', display_name: names[i], description: '', is_builtin: true, sort_order: i, permissions: i === 0 ? perms : ['project.view'] })),
      })
    }
    return route.fallback()
  })
  return sent
}

const list = (page: Page) => page.getByTestId('mobile-settings-list')
const panel = (page: Page) => page.getByTestId('settings-panel')
const sideBySide = (page: Page) => layoutOf(page) === 'tablet-landscape'

/** 頁の横に溢れが無いか（2.7.4。表は表の中だけで横に送る） */
async function noPageOverflow(page: Page) {
  const { doc, vw } = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }))
  expect(doc).toBeLessThanOrEqual(vw + 1)
}

/** 項目を開く。スマホ・iPad 縦はリストが隠れ、上部バーが項目の名前と `‹ プロジェクト設定` になる */
async function openItem(page: Page, label: string) {
  await list(page).getByRole('button', { name: new RegExp(`^${label}`) }).click()
  await expect(panel(page)).toBeVisible()
  if (sideBySide(page)) {
    await expect(list(page)).toBeVisible()
    await expect(list(page).locator('[aria-current="page"]')).toContainText(label)
  } else {
    await expect(list(page)).toHaveCount(0)
    await expect(page.getByTestId('mobile-topbar')).toContainText(label)
    await expect(page.getByTestId('mobile-back')).toContainText('プロジェクト設定')
  }
}

async function backToList(page: Page) {
  if (sideBySide(page)) return
  await page.getByTestId('mobile-back').click()
  await expect(list(page)).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/settings$`))
}

test('入口は項目のリストで、押すと項目の画面へ進み、戻るでリストへ戻る', async ({ page }, testInfo) => {
  await setup(page)
  await page.goto(`/p/${KEY}/settings`)

  await expect(list(page)).toBeVisible()
  const items = await list(page).locator('[data-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-item')))
  expect(items).toEqual(['general', 'members', 'roles', 'tags', 'sprints', 'calendar'])
  await expect(list(page).locator('[data-item="members"]')).toContainText('2人')
  // PC の見出しとタブ列は出さない（上部バーと二重になる・リストが切替を担う）
  await expect(page.locator('.page-header')).toHaveCount(0)
  await expect(page.getByRole('tablist')).toHaveCount(0)
  // iPad 横は最初から一般を並べる。スマホ・iPad 縦はリストだけ
  if (sideBySide(page)) await expect(panel(page)).toBeVisible()
  else await expect(panel(page)).toHaveCount(0)
  // 行は押せる大きさ（44px 以上）
  const h = await list(page).locator('[data-item="general"]').evaluate((e) => e.getBoundingClientRect().height)
  expect(h).toBeGreaterThanOrEqual(44)
  await noPageOverflow(page)
  await shot(page, testInfo, 'project-settings-list')

  for (const label of ['一般', 'メンバー', 'ロールと権限', 'タグ', 'スプリント', 'カレンダー']) {
    await openItem(page, label)
    if (label === 'スプリント') await expect(panel(page).locator('table.sprints tbody tr')).toHaveCount(1)
    await noPageOverflow(page)
    await shot(page, testInfo, `project-settings-${label}`)
    await backToList(page)
  }
})

test('一般の名前を変えて保存できる。入力欄は 16px・44px', async ({ page }, testInfo) => {
  const sent = await setup(page)
  await page.goto(`/p/${KEY}/settings`)
  await openItem(page, '一般')

  const name = panel(page).locator('input[name="name"]')
  await expect(name).toHaveValue('デモの計画')
  const box = await name.evaluate((e) => ({ h: e.getBoundingClientRect().height, f: getComputedStyle(e).fontSize }))
  expect(box.f).toBe('16px')
  expect(box.h).toBeGreaterThanOrEqual(44)

  await name.fill('デモの計画（改）')
  await panel(page).getByRole('button', { name: '保存', exact: true }).first().click()
  await expect.poll(() => sent.patches.length).toBe(1)
  expect(sent.patches[0].name).toBe('デモの計画（改）')
  await shot(page, testInfo, 'project-settings-general-saved')
})

test('メンバーのロールを変えられる', async ({ page }) => {
  const sent = await setup(page)
  await page.goto(`/p/${KEY}/settings`)
  await openItem(page, 'メンバー')

  await panel(page).getByRole('button', { name: '山田 太郎 のロールを変更', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: /^閲覧者/ }).check()
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => sent.memberPuts).toEqual([{ id: 'm1', roles: ['project_member', 'project_viewer'] }])
  await expect(panel(page).getByRole('row', { name: /山田 太郎/ })).toContainText('閲覧者')
  await noPageOverflow(page)
})

test('タグを足せる', async ({ page }) => {
  const sent = await setup(page)
  await page.goto(`/p/${KEY}/settings`)
  await openItem(page, 'タグ')

  await panel(page).getByRole('button', { name: '+ 追加', exact: true }).click()
  const input = panel(page).locator('.new-row input[type="text"]')
  await expect(input).toHaveCSS('font-size', '16px')
  await input.fill('UI')
  await panel(page).locator('.new-row').getByRole('button', { name: '追加', exact: true }).click()
  await expect.poll(() => sent.tagPosts.length).toBe(1)
  await expect(panel(page)).toContainText('UI')
})

test('権限の無い項目は出さない。一般は読むだけになる', async ({ page }) => {
  await setup(page, ['role.manage', 'project.edit'])
  await page.goto(`/p/${KEY}/settings`)
  await expect(list(page)).toBeVisible()
  await expect(list(page).locator('[data-item="roles"]')).toHaveCount(0)
  await expect(list(page).locator('[data-item="agents"]')).toHaveCount(0)
  await expect(list(page).locator('[data-item]')).toHaveCount(5)

  await openItem(page, '一般')
  await expect(panel(page).locator('input[name="name"]')).toBeDisabled()
})

test('向きを変えても開いている項目を保つ', async ({ page }) => {
  await setup(page)
  await page.goto(`/p/${KEY}/settings`)
  await openItem(page, 'タグ')
  await rotate(page)
  await expect(panel(page)).toBeVisible()
  await expect(panel(page)).toContainText('タグ')
  await noPageOverflow(page)
})
