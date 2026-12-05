import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Cookie, type Page } from '@playwright/test'
import { extendTimeout } from './api'

/**
 * 実サーバに繋ぐ e2e のログイン（`Development.md` 8.8）。
 *
 * **アカウントごとに1回だけ画面からログインし、Cookie を使い回す。** ログインは IP あたり
 * 10回/分（`ApiDesign.md` 2.9）で、spec ごとに画面からログインすると全件の実行が 429 で落ちる。
 * Cookie は `test-results/.auth/` に置く。Playwright が実行のたびに `test-results/` を消すので、
 * 前の実行のセッションは持ち越さない。
 *
 * パスワードは `PB_E2E_PASSWORD`（`make dev-info` の共通パスワード）。メールアドレスは
 * 既定でデモアカウントを使い、環境変数で差し替えられる。
 *
 * **admin はワーカーごとに別の人を使う**（pb-367）。要求のほとんどが admin に集まり、
 * 1人ではアクターあたり 600回/分（`ApiDesign.md` 2.9）に当たる。seed の
 * `e2e-admin-1`〜`4@example.com`（`DbDesign.md` 7.6.5）を `parallelIndex` で割り当てる。
 * `PB_E2E_EMAIL` を渡したときは、その1人を全ワーカーで使う。
 */
export type Account = 'admin' | 'pm' | 'ops' | 'manager' | 'viewer'

/** seed にある e2e 用の管理者の人数。`playwright.config.ts` の既定ワーカー数と揃える。 */
export const E2E_ADMIN_COUNT = 4

const stateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-results', '.auth')

export function accountEmail(account: Account): string {
  if (account === 'pm') return process.env.PB_E2E_PM_EMAIL || 'pm@example.com'
  // システムロール pb_operator のデモアカウント（DbDesign.md 7.6.5）
  if (account === 'ops') return process.env.PB_E2E_OPS_EMAIL || 'ops@example.com'
  // プロジェクトロールの確認用（DbDesign.md 7.6.5。demo の PM と閲覧者）
  if (account === 'manager') return 'manager@example.com'
  if (account === 'viewer') return 'viewer@example.com'
  if (process.env.PB_E2E_EMAIL) return process.env.PB_E2E_EMAIL
  return `e2e-admin-${(test.info().parallelIndex % E2E_ADMIN_COUNT) + 1}@example.com`
}

export function hasPassword(): boolean {
  return !!process.env.PB_E2E_PASSWORD
}

function savedCookies(file: string): Cookie[] | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Cookie[]
  } catch {
    return null
  }
}

/** ログインした状態で `/projects` を開く。 */
export async function login(page: Page, account: Account = 'admin'): Promise<void> {
  const password = process.env.PB_E2E_PASSWORD
  if (!password) throw new Error('PB_E2E_PASSWORD を設定してください（make dev-info の共通パスワード）')
  const email = accountEmail(account)
  // **Cookie はアカウントごとに置く。** ワーカーごとに admin が違うので、役割の名前では分けられない
  const file = join(stateDir, `${email}.json`)

  const cookies = savedCookies(file)
  if (cookies) {
    await page.context().addCookies(cookies)
    // セッションが生きているかを API で確かめる。切れていれば画面からログインし直す
    if ((await page.request.get('/api/v1/me')).ok()) {
      await page.goto('/projects')
      await expect(page).toHaveURL(/\/projects$/)
      return
    }
    await page.context().clearCookies()
  }

  await page.goto('/login')
  expect(await submitLogin(page, email, password)).toBe(200)
  await expect(page).toHaveURL(/\/projects$/)
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(file, JSON.stringify(await page.context().cookies()))
}

/**
 * ログイン画面のフォームを送る。**429 なら `Retry-After` だけ待って押し直す。**
 * 戻り値は `POST /auth/login` の状態コード（画面が送らなかったら null）。
 *
 * ログインは IP あたり 10回/分（`ApiDesign.md` 2.9）で、全件の実行では全 spec が分け合う。
 * ログイン画面そのものを試す spec（`auth-flows`）が枠を使うと、ここで 429 を受けることがある。
 */
export async function submitLogin(page: Page, email: string, password: string): Promise<number | null> {
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill(password)
  for (let i = 0; i < 4; i++) {
    const sent = page
      .waitForResponse((r) => r.url().endsWith('/api/v1/auth/login') && r.request().method() === 'POST', { timeout: 5_000 })
      .catch(() => null)
    await page.locator('button[type="submit"]').click()
    const res = await sent
    if (res === null) return null
    if (res.status() !== 429) return res.status()
    extendTimeout(70_000)
    await page.waitForTimeout((Number(res.headers()['retry-after'] ?? '60') + 1) * 1000)
  }
  throw new Error('ログインが 429 を返し続けた')
}
