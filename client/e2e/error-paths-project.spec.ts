import { expect, test, type Page, type Route } from '@playwright/test'

import { LIST, mockBacklogWorld, openBacklog, row, rowOf } from './fixtures/backlog-world'
import { FAULTS, faults, messageFor, SERVER_ERROR, type Faults } from './fixtures/faults'
import { mockWorld, openDetail, pane, tk } from './fixtures/ticket-detail-world'
import { mockTimelineWorld, openTimeline, T, tk as tlTicket } from './fixtures/timeline-world'

/**
 * 異常系（`Testing.md` 6.3）：プロジェクトの画面（バックログ・チケット詳細・ガント・検索・文書・
 * プロジェクト設定・エージェント設定・タイムライン）が、**読み込みと保存の失敗**（500・HTML のエラー頁・通信断）と
 * **遅い応答**をどう受けるか。API はモックする。
 *
 * 既にある異常系（バックログの一覧の 500・通信断、チケット詳細の取得の 500、区画ごとの保存の失敗、
 * タイムラインの取得・定期取得・記録の失敗）は各画面の spec にある。ここは**残りの種類と、二度押しの数**を埋める。
 */

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/**
 * 遅い保存の間に二度押す → **送った数は1件** → その1件が 500 で返る → 文言が出る。
 * `press` は「押す」操作（ダブルクリック・Enter 2回など、その画面で二度押しにあたるもの）。
 */
async function pressTwiceThenFail(page: Page, f: Faults, method: string, path: RegExp, press: () => Promise<void>): Promise<void> {
  const release = f.hold(method, path)
  f.failNext(method, path, '500')
  await press()
  await expect.poll(() => f.count(method, path)).toBe(1)
  // 2回目が遅れて出ていく作りなら、ここで数が増える
  await page.waitForTimeout(300)
  expect(f.count(method, path)).toBe(1)
  release()
  await expect(page.getByText(SERVER_ERROR).first()).toBeVisible()
}

// ── バックログ ─────────────────────────────────────────────────

test.describe('バックログ', () => {
  test('一覧の取得が HTML のエラー頁で返っても、理由と［再試行］を出し、再試行で出る', async ({ page }) => {
    await mockBacklogWorld(page, { items: [row(1, 'いちの仕事'), row(2, 'にの仕事')] })
    const f = await faults(page)
    f.failNext('GET', LIST(), 'html')
    await openBacklog(page)
    await expect(page.getByText(messageFor('html'))).toBeVisible()
    await page.getByRole('button', { name: '再試行' }).click()
    await expect(rowOf(page, 'いちの仕事')).toBeVisible()
  })

  test('オンステージへの移動：遅い間に二度選んでも1件、失敗したら理由を出し、行はバックログに残る', async ({ page }) => {
    await mockBacklogWorld(page, { items: [row(1, 'いちの仕事'), row(2, 'にの仕事')] })
    const f = await faults(page)
    await openBacklog(page)
    const MOVE = /\/tickets\/1\/move$/
    const stage = async () => {
      await page.getByRole('button', { name: 'demo-1の移動操作', exact: true }).click()
      await page.getByRole('menuitem', { name: 'オンステージへ', exact: true }).click()
    }
    await pressTwiceThenFail(page, f, 'POST', MOVE, async () => {
      await stage()
      // 送っている間にもう一度選ぼうとしても、項目は押せない
      await page.getByRole('button', { name: 'demo-1の移動操作', exact: true }).click()
      await expect(page.getByRole('menuitem', { name: 'オンステージへ', exact: true })).toBeDisabled()
      await page.keyboard.press('Escape')
    })
    await expect(page.getByText(/残り1件は未処理です/)).toBeVisible()
    await expect(page.locator('.group-section').last()).toContainText('いちの仕事')
    // もう一度で移る
    await stage()
    await expect(page.getByText('1件をオンステージへ移動しました')).toBeVisible()
    expect(f.count('POST', MOVE)).toBe(2)
  })

  test('遅い読み込みの間に別の頁へ移っても、前の頁の失敗を出さない', async ({ page }) => {
    await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')] })
    const f = await faults(page)
    const release = f.hold('GET', LIST())
    f.failNext('GET', LIST(), '500')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/backlog')
    await expect.poll(() => f.count('GET', LIST())).toBe(1)
    await page.locator('nav.menu a[href="/notifications"]').first().click()
    await expect(page).toHaveURL(/\/notifications$/)
    release()
    await page.waitForTimeout(300)
    await expect(page.getByText(SERVER_ERROR)).toHaveCount(0)
    await expect(page.getByText('チケットを取得できませんでした')).toHaveCount(0)
  })
})

// ── チケット詳細 ───────────────────────────────────────────────

test.describe('チケット詳細', () => {
  for (const fault of ['abort', 'html'] as const) {
    test(`詳細の取得の ${fault}：理由と［再試行］を出し、再試行で開く`, async ({ page }) => {
      await mockWorld(page, { tickets: [tk(620, '詳細の仕事')] })
      const f = await faults(page)
      f.failNext('GET', /\/tickets\/620$/, fault)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/p/demo/tickets/620')
      await expect(pane(page).getByText(messageFor(fault))).toBeVisible()
      await pane(page).getByRole('button', { name: '再試行' }).click()
      await expect(pane(page).locator('.title-view')).toHaveText('詳細の仕事')
    })
  }

  test('タイトルの保存：遅い間に Enter を2回押しても1件、失敗したら下書きを残し、もう一度で保存できる', async ({ page }) => {
    const w = await mockWorld(page, { tickets: [tk(620, '詳細の仕事')] })
    const f = await faults(page)
    await openDetail(page, 620, '詳細の仕事')
    await pane(page).locator('.title-view').click()
    const input = pane(page).getByRole('textbox', { name: 'タイトル' })
    await input.fill('直した題名')
    const PATCH = /\/tickets\/620$/
    await pressTwiceThenFail(page, f, 'PATCH', PATCH, async () => { await input.press('Enter'); await input.press('Enter') })
    await expect(input).toHaveValue('直した題名')
    await input.press('Enter')
    await expect(pane(page).locator('.title-view')).toHaveText('直した題名')
    expect(f.count('PATCH', PATCH)).toBe(2)
    expect(w.writes()).toHaveLength(1)
  })
})

// ── ガント ─────────────────────────────────────────────────────

const JST = 9 * 3600_000
const GD = (m: number, d: number) => Date.UTC(2026, m - 1, d) - JST
const statuses = [{ key: 'todo', name: '未着手', category: 'todo', sort_order: 1 }]

function ganttTicket(seq: number, title: string, s: number, e: number, version = 1) {
  return {
    id: `01K0000000000000000000${String(seq).padStart(4, '0')}`, seq, type: 'task', title, status: statuses[0], priority: null,
    assignee: null, reporter: null, working_agent: null, parent_seq: null, has_children: false, sort_key: `0|${String(seq).padStart(6, '0')}:`,
    staged_at: null, tags: [], sprint: null, estimate_point: null, estimate_hours: null, actual_hours: null, actual_point: null,
    actual_point_version: null, start_at: s, due_at: e, all_day: true, closed_at: null, version, created_at: GD(9, 1), updated_at: GD(9, 1),
  }
}

async function mockGantt(page: Page): Promise<Faults> {
  const tickets = [ganttTicket(301, '要件を固める', GD(9, 24), GD(9, 26)), ganttTicket(302, '設計を書く', GD(9, 28), GD(10, 2))]
  await page.clock.install({ time: GD(9, 29) + 13 * 3600_000 })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: '01K00000000000000000000000', kind: 'user', display_name: '検証 太郎', email: 'e2e@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [], projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: ['project.view', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view', 'ticket.edit'] }],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') return reply(route, { key: 'demo', name: 'Demo', timezone: 'Asia/Tokyo', members: [], workflow: { statuses }, version: 1, settings: {} })
    if (path === '/api/v1/projects/demo/tickets') {
      if (url.searchParams.get('type') === 'epic') return reply(route, { items: [], total: 0, page: 1, per_page: 200, total_pages: 0 })
      return reply(route, { items: tickets, links: [], total: tickets.length, page: 1, per_page: 5000, total_pages: 1 })
    }
    const one = /^\/api\/v1\/projects\/demo\/tickets\/(\d+)$/.exec(path)
    if (one) {
      const t = tickets.find((x) => x.seq === Number(one[1]))!
      if (req.method() === 'PATCH') Object.assign(t, req.postDataJSON(), { version: t.version + 1 })
      return reply(route, { ...t, body_md: '', parent: null, epic: null, children: [], dod: [], links: [], references: [], comment_count: 0, execution_mode: 'agent_draft', readiness: null, readiness_note: null, scope: {} })
    }
    if (path.endsWith('/calendar/days')) return reply(route, { days: [] })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  return faults(page)
}

/** 帯の左端の x（`gantt-edit.spec.ts` の barOf と同じ読み方。帯の右の ID の文字から行を引く） */
async function barX(page: Page, seq: number): Promise<{ x0: number; x1: number; y: number }> {
  return page.evaluate((id) => {
    const svg = document.querySelector('.gantt-svg') as SVGSVGElement
    const r = svg.getBoundingClientRect()
    const lbl = [...svg.querySelectorAll('text.lbl')].find((t) => t.querySelector('.lid')?.textContent === id)!
    const cy = Number(lbl.getAttribute('y')) - 3.5
    const bar = [...svg.querySelectorAll('g.bar:not(.ghost g) rect.b')].find((b) => Math.abs(Number(b.getAttribute('y')) + 6 - cy) < 0.6)!
    const x = Number(bar.getAttribute('x'))
    return { x0: r.left + x, x1: r.left + x + Number(bar.getAttribute('width')), y: r.top + cy }
  }, `demo-${seq}`)
}

const GANTT_LIST = /\/projects\/demo\/tickets\?(?!.*type=epic)/

test.describe('ガント', () => {
  for (const fault of FAULTS) {
    test(`チケットの取得の ${fault}：理由と［再試行］を出し、再試行で描く`, async ({ page }) => {
      const f = await mockGantt(page)
      f.failNext('GET', GANTT_LIST, fault)
      await page.setViewportSize({ width: 1800, height: 900 })
      await page.goto('/p/demo/gantt')
      await expect(page.getByText('チケットを取得できませんでした')).toBeVisible()
      await expect(page.getByText(messageFor(fault))).toBeVisible()
      await page.getByRole('button', { name: '再試行' }).click()
      await expect(page.locator('.gantt-svg rect.b').first()).toBeAttached()
      await expect(page.getByText('チケットを取得できませんでした')).toHaveCount(0)
    })
  }

  test('帯を動かした保存が 500 なら、理由を出し、帯を元の位置へ戻す', async ({ page }) => {
    const f = await mockGantt(page)
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto('/p/demo/gantt')
    await expect(page.locator('.gantt-svg rect.b').first()).toBeAttached()
    const b = await barX(page, 302)
    f.failNext('PATCH', /\/tickets\/302$/, '500')
    const mid = (b.x0 + b.x1) / 2
    await page.mouse.move(mid, b.y)
    await page.mouse.down()
    await page.mouse.move(mid + 50, b.y, { steps: 4 })
    await page.mouse.move(mid + 2 * 44 + 9, b.y, { steps: 4 })
    await page.mouse.up()
    await expect.poll(() => f.count('PATCH', /\/tickets\/302$/)).toBe(1)
    await expect(page.locator('.gantt-edit-notice')).toContainText(SERVER_ERROR)
    await expect.poll(async () => (await barX(page, 302)).x0).toBeCloseTo(b.x0, 0)
  })
})

// ── 検索 ───────────────────────────────────────────────────────

const SEARCH = /\/projects\/demo\/tickets\?(?!.*search_mode=backlog)(?!.*type=epic)/

test.describe('検索', () => {
  for (const fault of FAULTS) {
    test(`結果の取得の ${fault}：理由を出し、［再試行］で取り直す`, async ({ page }) => {
      await mockBacklogWorld(page, { items: [row(1, 'いちの仕事')] })
      const f = await faults(page)
      f.failNext('GET', SEARCH, fault)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/p/demo/search?q=いち')
      await expect(page.getByRole('alert')).toContainText(messageFor(fault))
      const retry = page.getByRole('button', { name: '再試行' })
      await expect(retry).toBeVisible({ timeout: 2000 })
      await retry.click()
      await expect(page.getByText('いちの仕事').first()).toBeVisible()
    })
  }
})

// ── 文書 ───────────────────────────────────────────────────────

async function mockDocs(page: Page): Promise<Faults> {
  const doc = { path: 'rules', slug: 'rules', title: '規約', pack_mode: 'full', classification: 'general', version: 1, body_md: '規約の本文' }
  const item = () => ({ id: 'id-rules', ...doc, sort_order: 10, updated_at: 1787976720000, children: [] })
  const perms = ['project.view', 'ticket.view', 'doc.view', 'doc.edit']
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: 'u1', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [], projects: [{ key: 'demo', name: 'Demo', roles: ['project_member'], permissions: perms }], expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo/docs') {
      return reply(route, { classifications: [{ key: 'general', label: '一般', editable: true, hidden_from: [] }], default_classification: 'general', items: [item()] })
    }
    if (path === '/api/v1/projects/demo/docs/rules') {
      if (req.method() === 'PATCH') Object.assign(doc, req.postDataJSON(), { version: doc.version + 1 })
      return reply(route, { ...item(), parent_path: null, outline: [], created_by: null, updated_by: null, created_at: 1787976720000 })
    }
    if (path === '/api/v1/projects/demo') return reply(route, { key: 'demo', name: 'Demo', timezone: 'Asia/Tokyo', members: [], workflow: { statuses }, version: 1, settings: {} })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0 })
  })
  return faults(page)
}

test.describe('文書', () => {
  for (const [what, get] of [['目次', /\/projects\/demo\/docs$/], ['本文', /\/projects\/demo\/docs\/rules$/]] as const) {
    for (const fault of FAULTS) {
      test(`${what}の取得の ${fault}：理由を出し、［再試行］で取り直す`, async ({ page }) => {
        const f = await mockDocs(page)
        f.failNext('GET', get, fault)
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto('/p/demo/docs/rules')
        await expect(page.getByText(messageFor(fault)).first()).toBeVisible()
        // 取れていないのに「無い」と言い切らない（`GuiDesign.md` 6.2）。目次だけが落ちたなら本文は出る
        await expect(page.getByText('文書がありません')).toHaveCount(0)
        if (what === '目次') await expect(page.getByText('規約の本文')).toBeVisible()
        // 本文の失敗の文言も、目次と同じ危険色（同じ書き方で比べるため、見本の要素に塗って読む）
        if (what === '本文') {
          const [got, want] = await page.getByRole('alert').filter({ hasText: messageFor(fault) }).first().evaluate((e) => {
            const probe = document.createElement('span')
            probe.style.color = 'var(--pb-danger-text)'
            e.parentElement!.appendChild(probe)
            const pair = [getComputedStyle(e).color, getComputedStyle(probe).color]
            probe.remove()
            return pair
          })
          expect(got).toBe(want)
        }
        const retry = page.getByRole('button', { name: '再試行' })
        await expect(retry).toBeVisible({ timeout: 2000 })
        await retry.click()
        await expect(page.getByText('規約の本文')).toBeVisible()
      })
    }
  }

  test('本文の保存：遅い間に二度押しても1件、失敗したら編集中の本文を残し、もう一度で保存できる', async ({ page }) => {
    const f = await mockDocs(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/docs/rules')
    await expect(page.getByText('規約の本文')).toBeVisible()
    await page.getByRole('button', { name: '編集', exact: true }).click()
    const editor = page.locator('.cm-content').first()
    await editor.click()
    await page.keyboard.press('ControlOrMeta+a')
    await editor.pressSequentially('直した本文')
    const save = page.getByRole('button', { name: '保存', exact: true })
    const PATCH = /\/projects\/demo\/docs\/rules$/
    await pressTwiceThenFail(page, f, 'PATCH', PATCH, () => save.dblclick())
    await expect(editor).toHaveText('直した本文')
    await save.click()
    await expect(page.locator('.cm-content')).toHaveCount(0)
    await expect(page.getByText('直した本文')).toBeVisible()
    expect(f.count('PATCH', PATCH)).toBe(2)
  })
})

// ── プロジェクト設定 ───────────────────────────────────────────

async function mockSettings(page: Page): Promise<Faults> {
  const server = { name: 'Demo', version: 1 }
  const perms = ['project.view', 'project.edit', 'ticket.view', 'plan.view', 'analytics.view', 'activity.view']
  const project = () => ({
    key: 'demo', name: server.name, description: null, status: 'active', timezone: 'Asia/Tokyo', version: server.version, settings: {},
    members: [], my_permissions: perms, workflow: { key: 'simple', name: 'シンプル', statuses },
  })
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (path === '/api/v1/me') {
      return reply(route, {
        actor: { id: 'admin', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
        permissions: [], projects: [{ key: 'demo', name: server.name, roles: ['project_owner'], permissions: perms }], expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/projects/demo') {
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON() as { name?: string }
        if (body.name !== undefined) server.name = body.name
        server.version++
      }
      return reply(route, project())
    }
    if (path === '/api/v1/roles') return reply(route, { items: [] })
    return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0, next_cursor: null })
  })
  return faults(page)
}

test.describe('プロジェクト設定', () => {
  for (const fault of FAULTS) {
    test(`取得の ${fault}：理由と［再試行］を出し、再試行で開く`, async ({ page }) => {
      const f = await mockSettings(page)
      f.failNext('GET', /\/api\/v1\/projects\/demo$/, fault)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/p/demo/settings')
      await expect(page.getByText(messageFor(fault)).first()).toBeVisible()
      await page.getByRole('button', { name: '再試行' }).click()
      await expect(page.locator('input[name="name"]')).toHaveValue('Demo')
    })
  }

  test('基本情報の保存：遅い間に二度押しても1件、失敗したら入力を残し、もう一度で保存できる', async ({ page }) => {
    const f = await mockSettings(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/p/demo/settings')
    const name = page.locator('input[name="name"]')
    await expect(name).toHaveValue('Demo')
    await name.fill('Demo改')
    const PATCH = /\/api\/v1\/projects\/demo$/
    const save = page.locator('form').filter({ has: name }).getByRole('button', { name: '保存', exact: true })
    await pressTwiceThenFail(page, f, 'PATCH', PATCH, () => save.dblclick())
    await expect(name).toHaveValue('Demo改')
    await save.click()
    await expect(page.getByText('✓ 保存しました').first()).toBeVisible()
    expect(f.count('PATCH', PATCH)).toBe(2)
  })
})

// ── エージェント設定（プロジェクト）──────────────────────────────

test.describe('エージェント設定', () => {
  async function mockAgentSetup(page: Page): Promise<Faults> {
    const perms = ['project.view', 'ticket.view', 'agent.setup']
    await page.route('**/api/v1/**', async (route) => {
      const url = new URL(route.request().url())
      const path = url.pathname
      if (path === '/api/v1/me') {
        return reply(route, {
          actor: { id: 'u1', kind: 'user', display_name: '検証', email: 'test@example.com', system_role: null, locale: 'ja', timezone: 'Asia/Tokyo', theme: 'light', hue: 'blue', must_change_password: false },
          permissions: [], projects: [{ key: 'demo', name: 'Demo', roles: ['project_owner'], permissions: perms }], expires_at: 4070908800000,
        })
      }
      if (path === '/api/v1/agent-client-kinds') return reply(route, { items: [{ key: 'claude_code', display_name: 'Claude Code', has_setup_template: true }] })
      if (path === '/api/v1/projects/demo/agent-setup') {
        return reply(route, { project: { key: 'demo', name: 'Demo' }, base_url: 'http://localhost:5173', workflow_version: 5, clients: ['claude_code'], files: [{ path: 'CLAUDE.md', client_kind: 'claude_code', content: '# 手順', mode: 'create', language: 'markdown' }] })
      }
      if (path === '/api/v1/projects/demo') return reply(route, { key: 'demo', name: 'Demo', timezone: 'Asia/Tokyo', members: [], workflow: { statuses }, version: 1, settings: {} })
      return reply(route, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0 })
    })
    return faults(page)
  }

  for (const fault of FAULTS) {
    test(`種別の一覧の取得の ${fault}：理由と［再試行］を出し、再試行で選べる`, async ({ page }) => {
      const f = await mockAgentSetup(page)
      f.failNext('GET', /\/agent-client-kinds$/, fault)
      await page.goto('/p/demo/settings/agents')
      await expect(page.getByText(messageFor(fault))).toBeVisible()
      await page.getByRole('button', { name: '再試行' }).click()
      await expect(page.getByRole('checkbox', { name: /Claude Code/ })).toBeVisible()
    })
  }

  test('手順の取得の 500：理由と［再試行］を出し、再試行で出る', async ({ page }) => {
    const f = await mockAgentSetup(page)
    await page.goto('/p/demo/settings/agents')
    f.failNext('GET', /\/agent-setup\?/, '500')
    await page.getByRole('checkbox', { name: /Claude Code/ }).check()
    await expect(page.getByText(SERVER_ERROR)).toBeVisible()
    await page.getByRole('button', { name: '再試行' }).click()
    await expect(page.getByText('CLAUDE.md').first()).toBeVisible()
    await expect(page.getByText(SERVER_ERROR)).toHaveCount(0)
  })
})

// ── タイムライン ───────────────────────────────────────────────

test('タイムラインの記録：遅い間に二度押しても1件、失敗したらダイアログに理由を出して閉じない', async ({ page }) => {
  await mockTimelineWorld(page, { items: [tlTicket(411, 301, 'ダンス部', T(10, 50), T(11, 30))] })
  const f = await faults(page)
  await openTimeline(page)
  await page.getByRole('button', { name: 'タイムラインのメニュー' }).click()
  await page.getByRole('menuitem', { name: '現在のタイムラインを記録' }).click()
  const dialog = page.getByRole('dialog')
  const record = dialog.getByRole('button', { name: /記録|保存/ }).last()
  await pressTwiceThenFail(page, f, 'POST', /\/schedule-baselines$/, () => record.dblclick())
  await expect(dialog).toContainText(SERVER_ERROR)
  await expect(dialog).toBeVisible()
})
