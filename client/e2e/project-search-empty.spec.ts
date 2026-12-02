import { expect, test, type Page, type Route } from '@playwright/test'

import { mockBacklogWorld, row } from './fixtures/backlog-world'
import { mockSession } from './mobile/fixtures'

/**
 * プロジェクト一覧と検索の空状態・不正な URL（`Testing.md` 6.3「準正常系」。API はモックする）。
 *
 * - プロジェクト一覧：所属0件の案内（作れる人と作れない人で文言とボタンが違う）／アーカイブ済みだけのとき
 * - 検索：条件で0件の案内／URL の不正な値を既定へ倒して問い合わせ、画面は開く（`backlog-query-navigation` と同じ型）
 */

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const T0 = 1788080592000
const ARCHIVED = { id: '01K000000000000000000000PA', key: 'old', name: '終わった計画', description: null, status: 'archived', ticket_count: 3, closed_count: 3, progress: 1, my_roles: ['project_member'], updated_at: T0, created_at: T0 }

/** プロジェクト一覧の取得を `status` ごとに返し、送った `status` を覚える */
async function projectsList(page: Page, byStatus: { active: unknown[]; all: unknown[] }): Promise<string[]> {
  const asked: string[] = []
  await page.route(/\/api\/v1\/projects\?/, (route) => {
    const status = new URL(route.request().url()).searchParams.get('status') ?? 'active'
    asked.push(status)
    const items = status === 'all' ? byStatus.all : byStatus.active
    return reply(route, { items, page: 1, per_page: 25, total: items.length, total_pages: items.length ? 1 : 0 })
  })
  return asked
}

test.describe('プロジェクト一覧の空状態', () => {
  test('所属が0件で作れない人には「参加しているプロジェクトがありません」と招待の案内だけを出し、作るボタンを出さない', async ({ page }) => {
    await mockSession(page)
    await projectsList(page, { active: [], all: [] })
    await page.goto('/projects')
    await expect(page.getByText('参加しているプロジェクトがありません')).toBeVisible()
    await expect(page.getByText('管理者に招待を依頼してください')).toBeVisible()
    await expect(page.getByRole('link', { name: '+ 新規プロジェクト' })).toHaveCount(0)
    await expect(page.locator('table.table')).toHaveCount(0)
  })

  test('所属が0件で作れる人には「プロジェクトがありません」と、作る入口を出す', async ({ page }) => {
    await mockSession(page, { admin: true, adminPermissions: ['project.create'] })
    await projectsList(page, { active: [], all: [] })
    await page.goto('/projects')
    await expect(page.getByText('プロジェクトがありません', { exact: true })).toBeVisible()
    await page.locator('main').getByRole('link', { name: '+ 新規プロジェクト' }).last().click()
    await expect(page).toHaveURL(/\/projects\?new=1$/)
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('アーカイブ済みだけのとき：既定では空の案内を出し、「アーカイブプロジェクトも表示」で出る。外すと戻る', async ({ page }) => {
    await mockSession(page)
    const asked = await projectsList(page, { active: [], all: [ARCHIVED] })
    await page.goto('/projects')
    await expect(page.getByText('参加しているプロジェクトがありません')).toBeVisible()
    const toggle = page.getByRole('checkbox', { name: 'アーカイブプロジェクトも表示' })
    await expect(toggle).not.toBeChecked()
    await toggle.check()
    const r = page.locator('table.table tbody tr').filter({ hasText: '終わった計画' })
    await expect(r).toBeVisible()
    await expect(r.getByText('アーカイブ済み')).toBeVisible()
    await expect(page.getByText('参加しているプロジェクトがありません')).toHaveCount(0)
    expect(asked).toContain('all')
    await toggle.uncheck()
    await expect(page.getByText('参加しているプロジェクトがありません')).toBeVisible()
    expect(asked.at(-1)).toBe('active')
  })
})

// ── 検索 ───────────────────────────────────────────────────────

/** 検索の一覧の取得（バックログの取得とエピックの取得を除く）のうち、最後のもの */
function lastSearch(w: Awaited<ReturnType<typeof mockBacklogWorld>>): URLSearchParams {
  const s = w.sent.filter((x) => x.method === 'GET' && x.path === '/api/v1/projects/demo/tickets' && !x.query.has('search_mode') && x.query.get('type') !== 'epic')
  return s.at(-1)!.query
}

test.describe('検索の空状態と不正な URL', () => {
  test('条件に合うものが0件なら「条件に一致するチケットはありません」と出し、件数も0件', async ({ page }) => {
    await mockBacklogWorld(page, { items: [row(1, 'いちの仕事'), row(2, 'にの仕事')] })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/search?q=' + encodeURIComponent('どこにも無い語'))
    await expect(page.getByText('条件に一致するチケットはありません')).toBeVisible()
    await expect(page.locator('a.search-title')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('不正な値は既定へ倒して問い合わせ、画面は開く', async ({ page }) => {
    // parent=3 だけが残るので、3 の配下に1件置く（無いと結果が0件になり、画面が開いたかを行で見られない）
    const w = await mockBacklogWorld(page, { items: [row(1, 'いちの仕事'), row(3, '親の仕事', { type: 'story' }), row(4, '子の仕事', { parent_seq: 3 })] })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/search?sort=bogus&order=sideways&parent=abc,-1,0,2.5,3')
    await expect(page.locator('a.search-title').first()).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
    const sent = Object.fromEntries(lastSearch(w))
    // 並びは既定の番号へ、向きは有効な値へ（不正な sort は「番号を指定した」と同じ扱いで昇順。指定なしなら降順）。
    // エピックは正の整数だけ残す
    expect(sent).toMatchObject({ sort: 'seq', order: 'asc', parent: '3' })
    await expect(page.locator('a.search-title')).toHaveText(['子の仕事'])
  })

  test('番号・日付の範囲の値が数でなければ送らない（サーバに 422 を返させない）', async ({ page }) => {
    const w = await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')] })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/search?seq_from=abc&seq_to=-&started_since=yesterday&closed_before=NaN')
    await expect(page.locator('a.search-title').first()).toBeVisible()
    const sent = Object.fromEntries(lastSearch(w))
    for (const k of ['seq_from', 'seq_to', 'started_since', 'closed_before']) expect(sent[k], k).toBeUndefined()
    // 欄の表示も空にする
    await expect(page.getByLabel('番号の下限')).toHaveValue('')
    await expect(page.getByLabel('番号の上限')).toHaveValue('')
  })
})
