import { expect, test, type Page, type Route } from '@playwright/test'

import { mockSession, shot } from './fixtures'

/**
 * エージェント連携のモバイル表示（GuiDesign.md 2.7.5）。6端末に流す。
 *
 * **置き場所は自分のエージェント（`/me/agents`）。** 接続の状態（最終利用の時刻）を確かめ、無効化（停止）
 * だけができる。登録・トークンの発行と失効・接続の手順・評価と実行監視は PC の画面で行うので出さない。
 * 入口は「その他」の `自分` にある `エージェント連携`。
 */

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const project = { key: 'demo', name: 'デモの計画' }

function agent(id: string, name: string, extra: Record<string, unknown>) {
  return {
    id, display_name: name, client_kind: 'claude_code', model_name: 'claude', model_version: null, project,
    token_env_suffix: null, token_env_name: 'PB_TOKEN', trust_level: 1, capabilities: [], is_active: true,
    created_at: 1788080592000, token: null, ...extra,
  }
}

async function setup(page: Page) {
  await mockSession(page)
  const patches: { id: string; body: Record<string, unknown> }[] = []
  const agents = [
    agent('a1', 'Claude Code 4', {
      token: { id: 't1', token_prefix: 'pb_a1', issued_at: 1788080592000, last_used_at: Date.UTC(2026, 10, 25, 10, 18), expires_at: null, status: 'active' },
    }),
    agent('a2', 'Claude Code 2', {
      token: { id: 't2', token_prefix: 'pb_a2', issued_at: 1788080592000, last_used_at: null, expires_at: null, status: 'active' },
    }),
    agent('a3', '登録だけ', {}),
  ]
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/api/v1/me/agents') return reply(route, { items: agents })
    if (path === '/api/v1/agent-client-kinds') return reply(route, { items: [{ key: 'claude_code', display_name: 'Claude Code', sort_order: 0 }] })
    const one = /^\/api\/v1\/me\/agents\/([^/]+)$/.exec(path)
    if (one && req.method() === 'PATCH') {
      const body = req.postDataJSON()
      patches.push({ id: one[1], body })
      const a = agents.find((x) => x.id === one[1])!
      Object.assign(a, body)
      if (body.is_active === false) a.token = null
      return reply(route, a)
    }
    return route.fallback()
  })
  return patches
}

async function noPageOverflow(page: Page) {
  const { doc, vw } = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }))
  expect(doc).toBeLessThanOrEqual(vw + 1)
}

test('入口は「その他」の「自分」にあり、自分のエージェントを開く', async ({ page }) => {
  await setup(page)
  await page.goto('/p/demo')
  await page.goto('/more')
  const row = page.getByTestId('mobile-more').locator('[data-item="agents"]')
  await expect(row).toHaveAttribute('href', '/me/agents')
  await row.click()
  await expect(page).toHaveURL(/\/me\/agents$/)
})

test('接続の状態だけを出し、PC で行う操作は出さずに案内する', async ({ page }, testInfo) => {
  await setup(page)
  await page.goto('/me/agents')

  const cards = page.locator('article.card')
  await expect(cards).toHaveCount(3)
  await expect(cards.nth(0)).toContainText('接続済み')
  await expect(cards.nth(1)).toContainText('未接続')
  await expect(cards.nth(2)).toContainText('未発行')
  await expect(page.getByTestId('m-agents-pc-hint')).toContainText('PC の画面で行います')

  // PC で行う操作は出さない：登録・発行・`[⋯]`（再発行・失効・編集・削除）・接続の手順・評価と実行監視
  await expect(page.getByRole('button', { name: '+ 登録' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'トークンを発行' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /の操作メニュー$/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /接続の手順/ })).toHaveCount(0)
  await expect(page.getByText('評価と実行監視')).toHaveCount(0)
  await expect(page.locator('.page-header')).toHaveCount(0)

  // 操作は無効化だけで、押せる大きさ
  const stop = page.getByRole('button', { name: 'Claude Code 4 を無効化', exact: true })
  const h = await stop.evaluate((e) => e.getBoundingClientRect().height)
  expect(h).toBeGreaterThanOrEqual(44)
  await noPageOverflow(page)
  await shot(page, testInfo, 'my-agents')
})

test('無効化は確認を挟んでから送り、取りやめれば送らない', async ({ page }, testInfo) => {
  const patches = await setup(page)
  await page.goto('/me/agents')

  await page.getByRole('button', { name: 'Claude Code 4 を無効化', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('トークンも同時に失効')
  await shot(page, testInfo, 'my-agents-confirm')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expect(dialog).toHaveCount(0)
  expect(patches).toEqual([])

  await page.getByRole('button', { name: 'Claude Code 4 を無効化', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '無効化する', exact: true }).click()
  await expect.poll(() => patches).toEqual([{ id: 'a1', body: { is_active: false } }])
  // 無効にしたものは「無効」と出し、もう無効化のボタンは出さない
  const card = page.locator('article.card', { hasText: 'Claude Code 4' })
  await expect(card).toContainText('無効')
  await expect(page.getByRole('button', { name: 'Claude Code 4 を無効化', exact: true })).toHaveCount(0)
  await noPageOverflow(page)
})
