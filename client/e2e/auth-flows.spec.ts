import { createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test'
import { hasPassword, login, submitLogin } from './fixtures/session'
import { api, retryOn429 } from './fixtures/api'

/**
 * ログイン・ログアウト・パスワード変更の強制・第2要素・セッション切れ（PC、実サーバ）。
 *
 * **使い捨てのアカウントだけでログイン・ログアウトする。** 共有のアカウント（admin・pm）で
 * ログアウトすると、`fixtures/session.ts` が他の spec のために置いた Cookie が失効する。
 * アカウントは admin の API で作り、最後に消して、残っていないことを数える。
 *
 * **ログインは IP あたり 10回/分**（`ApiDesign.md` 2.9）。全件の実行では他の spec の
 * ログインと分け合うので、429 を受けたら `Retry-After` だけ待って打ち直す（`fixtures/session.ts` の `submitLogin`）。
 */

test.describe.configure({ mode: 'serial' })

const PREFIX = 'e2e-auth-'
const INVALID = 'メールアドレスまたはパスワードが正しくありません'
/** 前後の空白・記号・全角・絵文字・HTML の特殊文字を含むパスワード */
const TRICKY = '  pässwörd　全角<>&"\'🎉 x  '
/** 長いパスワード。上限を持たないので、ブラウザから送れる長さで1回通す */
const LONG = 'long-' + 'あ'.repeat(500) + '-end'

interface TempUser {
  id: string
  email: string
  password: string
}

let adminPage: Page
const created: TempUser[] = []

async function csrf(page: Page): Promise<Record<string, string>> {
  const token = (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value
  return { 'X-PB-CSRF': token }
}

async function createUser(name: string, password: string, mustChange = false): Promise<TempUser> {
  const email = `${PREFIX}${name}-${Date.now()}@example.com`
  const res = await api(adminPage).post('/api/v1/admin/users', {
    headers: await csrf(adminPage),
    data: { display_name: `${PREFIX}${name}`, email, system_role: null, password_mode: 'manual', password, must_change_password: mustChange },
  })
  expect(res.status(), await res.text()).toBe(201)
  const user = { id: ((await res.json()) as { id: string }).id, email, password }
  created.push(user)
  return user
}

function psql(sql: string): string {
  return execFileSync('make', ['-s', 'psql'], { cwd: process.env.PB_DEV_ROOT ?? '..', input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()
}

/** RFC 6238 の TOTP（SHA1・6桁・30秒）。`at` の時刻のコードを返す */
function totp(secretBase32: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of secretBase32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const h = createHmac('sha1', key).update(counter).digest()
  const o = h[h.length - 1] & 0xf
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/** 第2要素の送信。**同じく 429 なら待って押し直す** */
async function submitCode(page: Page, code: string): Promise<number> {
  await page.locator('input[name="code"]').fill(code)
  for (let i = 0; i < 4; i++) {
    const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/login/mfa'))
    await page.getByRole('button', { name: '確認', exact: true }).click()
    const res = await sent
    if (res.status() !== 429) return res.status()
    test.info().setTimeout(test.info().timeout + 70_000)
    await page.waitForTimeout((Number(res.headers()['retry-after'] ?? '60') + 1) * 1000)
  }
  throw new Error('429 が続いた')
}

async function freshPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage()
}

test.beforeAll(async ({ browser }) => {
  test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
  adminPage = await freshPage(browser)
  await login(adminPage, 'admin')
})

test.afterAll(async () => {
  if (!adminPage) return
  for (const u of created) {
    const res = await api(adminPage).delete(`/api/v1/admin/users/${u.id}`, { headers: await csrf(adminPage) })
    expect([204, 404]).toContain(res.status())
  }
  // **片付いたことを数える**（Testing.md 7章）
  const left = await api(adminPage).get(`/api/v1/admin/users?kind=user&q=${encodeURIComponent(PREFIX)}`)
  expect(((await left.json()) as { items: unknown[] }).items).toHaveLength(0)
  await adminPage.context().close()
})

test.describe('ログインとログアウト', () => {
  test('メールとパスワードで入るとプロジェクト一覧。ログアウトでログイン画面へ戻り、戻るでも保護された頁は出ない', async ({ browser }) => {
    test.slow()
    const u = await createUser('basic', 'correct-horse-battery-1')
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, u.email, u.password)).toBe(200)
    await expect(page).toHaveURL(/\/projects$/)

    await page.goto('/me')
    await expect(page.locator('input[name="current_password"]')).toBeVisible()
    await page.getByRole('button', { name: new RegExp(`${PREFIX}basic`) }).first().click()
    await page.getByRole('button', { name: /ログアウト/ }).click()
    await expect(page).toHaveURL(/\/login$/)
    // セッションは本当に切れている（Cookie を消しただけではない）
    expect((await api(page).get('/api/v1/me')).status()).toBe(401)

    // 戻ると1つ前の保護された頁（ログアウトは履歴を置き換える）。中身は出さず、ログインへ送る
    await page.goBack()
    await expect(page).toHaveURL(/\/login\?redirect=(\/|%2F)projects$/)
    await expect(page.locator('input[name="password"]')).toBeVisible()
    await expect(page.getByText('現在のパスワード')).toHaveCount(0)
    await page.context().close()
  })

  test('誤ったパスワードと存在しないメールは同じ文言で、どちらが誤りかを漏らさない', async ({ browser }) => {
    test.slow()
    const u = await createUser('wrong', 'correct-horse-battery-2')
    const page = await freshPage(browser)
    await page.goto('/login')

    expect(await submitLogin(page, u.email, 'not-the-password-1')).toBe(401)
    await expect(page.getByRole('alert')).toHaveText(INVALID)
    await expect(page).toHaveURL(/\/login/)

    expect(await submitLogin(page, `${PREFIX}nobody-${Date.now()}@example.com`, 'not-the-password-1')).toBe(401)
    await expect(page.getByRole('alert')).toHaveText(INVALID)
    await page.context().close()
  })

  test('空欄のまま送ると欄の下に理由を出し、ログインしない', async ({ browser }) => {
    const page = await freshPage(browser)
    await page.goto('/login')
    const status = await submitLogin(page, '', '')
    // 送らない（ブラウザ・画面で止める）か、サーバの 422 を欄の下に出すかのどちらか
    if (status !== null) expect(status).toBe(422)
    await expect(page).toHaveURL(/\/login/)
    await expect(page.locator('.field .detail').first()).toBeVisible()
    await page.context().close()
  })

  test('5回目の失敗でロックし、ロックしたと出す（誤りの文言とは別）。正しいパスワードでも入れない', async ({ browser }) => {
    test.slow()
    const u = await createUser('lock', 'correct-horse-battery-3')
    // **失敗を4回ぶんサーバ側で寄せる**（ログインの回数を節約する。閾値を跨ぐ1回は画面から送る）
    psql(`UPDATE local_credential SET failed_attempts = 4 WHERE identity_id IN (SELECT id FROM user_identity WHERE user_id = '${u.id}');\n`)
    const page = await freshPage(browser)
    await page.goto('/login')

    expect(await submitLogin(page, u.email, 'not-the-password-5')).toBe(423)
    const alert = page.getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(alert).not.toHaveText(INVALID)
    await expect(alert).toContainText('ロック')

    expect(await submitLogin(page, u.email, u.password)).toBe(423)
    await expect(page).toHaveURL(/\/login/)
    await page.context().close()
  })
})

test.describe('境界値と特殊文字', () => {
  test('前後の空白・記号・全角・絵文字を含むパスワードはそのまま照合し、空白を落とすと通らない', async ({ browser }) => {
    test.slow()
    const u = await createUser('tricky', TRICKY)
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, u.email, TRICKY.trim())).toBe(401)
    expect(await submitLogin(page, u.email, TRICKY)).toBe(200)
    await expect(page).toHaveURL(/\/projects$/)
    await page.context().close()
  })

  test('長いパスワード（500字の多バイトを含む）で入れる', async ({ browser }) => {
    test.slow()
    const u = await createUser('long', LONG)
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, u.email, LONG)).toBe(200)
    await expect(page).toHaveURL(/\/projects$/)
    await page.context().close()
  })

  test('メールアドレスの前後の空白と大文字は、同じアカウントとして入れる', async ({ browser }) => {
    test.slow()
    const u = await createUser('case', 'correct-horse-battery-4')
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, `  ${u.email.toUpperCase()}  `, u.password)).toBe(200)
    await expect(page).toHaveURL(/\/projects$/)
    await page.context().close()
  })
})

test.describe('パスワードの変更を強制されたアカウント', () => {
  test('自分の設定から動けず、変更すると他の画面へ移れる。直 URL も自分の設定へ戻る', async ({ browser }) => {
    test.slow()
    const u = await createUser('must', 'initial-password-1', true)
    const page = await freshPage(browser)
    await page.goto('/projects')
    await expect(page).toHaveURL(/\/login\?redirect=(\/|%2F)projects$/)
    expect(await submitLogin(page, u.email, u.password)).toBe(200)
    await expect(page).toHaveURL(/\/me$/)
    await expect(page.getByText('パスワードの変更が必要です')).toBeVisible()

    await page.goto('/projects')
    await expect(page).toHaveURL(/\/me$/)
    await page.goto('/admin/users')
    await expect(page).toHaveURL(/\/me$/)

    // 12文字未満（境界の 11字）はサーバの 422 を欄の下に出し、変更しない
    await page.locator('input[name="current_password"]').fill(u.password)
    await page.locator('input[name="new_password"]').fill('a'.repeat(11))
    await page.getByRole('button', { name: '変更', exact: true }).click()
    await expect(page.locator('input[name="new_password"]')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.locator('.field .detail')).toContainText('12文字以上')
    await expect(page.getByText('パスワードの変更が必要です')).toBeVisible()

    await page.locator('input[name="new_password"]').fill('changed-password-1')
    await page.getByRole('button', { name: '変更', exact: true }).click()
    await expect(page.getByRole('status')).toHaveText(/パスワードを変更しました/)
    await expect(page.getByText('パスワードの変更が必要です')).toHaveCount(0)
    await page.goto('/projects')
    await expect(page).toHaveURL(/\/projects$/)
    u.password = 'changed-password-1'
    await page.context().close()
  })

  test('現在のパスワードを誤ると理由を出し、変更しない', async ({ browser }) => {
    test.slow()
    const u = await createUser('mustwrong', 'initial-password-2', true)
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, u.email, u.password)).toBe(200)
    await expect(page).toHaveURL(/\/me$/)
    await page.locator('input[name="current_password"]').fill('not-the-password-9')
    await page.locator('input[name="new_password"]').fill('changed-password-2')
    await page.getByRole('button', { name: '変更', exact: true }).click()
    await expect(page.getByText(/パスワード/).and(page.locator('.alert, .detail')).first()).toBeVisible()
    await page.goto('/projects')
    await expect(page).toHaveURL(/\/me$/)
    await page.context().close()
  })
})

test.describe('第2要素（TOTP）', () => {
  let user: TempUser
  let secret: string
  /** 登録の確定に使ったコードの時刻。**同じ刻みはもう通らない**（`Design.md` 6.7.2） */
  let confirmedAt: number

  test.beforeAll(async ({ browser }) => {
    user = await createUser('totp', 'correct-horse-battery-5')
    // 本人として登録する。**ログインの回数を節約するため、API で1回だけ入る**
    const ctx = await browser.newContext()
    const req: APIRequestContext = ctx.request
    const res = await retryOn429(() => req.post('/api/v1/auth/login', { data: { email: user.email, password: user.password } }))
    expect(res.status()).toBe(200)
    const h = { 'X-PB-CSRF': (await ctx.cookies()).find((c) => c.name === 'pb_csrf')!.value }
    const reg = await retryOn429(() => req.post('/api/v1/me/mfa/totp', { headers: h, data: { name: 'e2e' } }))
    expect(reg.status()).toBe(201)
    const body = (await reg.json()) as { id: string; secret: string }
    secret = body.secret
    confirmedAt = Date.now()
    const ok = await req.post(`/api/v1/me/mfa/totp/${body.id}/confirm`, { headers: h, data: { code: totp(secret, confirmedAt) } })
    expect(ok.status(), await ok.text()).toBe(200)
    await ctx.close()
  })

  test('パスワードの後にコードを求め、誤ったコード・古いコード・使い済みのコードでは入れず、次の刻みのコードで入る', async ({ browser }) => {
    test.slow()
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, user.email, user.password)).toBe(200)
    await expect(page.locator('input[name="code"]')).toBeVisible()
    await expect(page).toHaveURL(/\/login/)
    // まだセッションは無い
    expect((await api(page).get('/api/v1/me')).status()).toBe(401)

    const right = totp(secret)
    const wrong = String((Number(right) + 1) % 1_000_000).padStart(6, '0')
    expect(await submitCode(page, wrong)).toBe(401)
    await expect(page.locator('input[name="code"]')).toBeVisible()

    // 前後1刻みまで許すので、3刻み（90秒）前は期限切れ
    expect(await submitCode(page, totp(secret, Date.now() - 90_000))).toBe(401)
    await expect(page.locator('input[name="code"]')).toBeVisible()

    // 登録の確定に使った刻みのコードは、時刻の窓の中でも使い回せない
    expect(await submitCode(page, totp(secret, confirmedAt))).toBe(401)
    await expect(page.locator('input[name="code"]')).toBeVisible()

    // 確定より後の刻み（前後1刻みの窓の中）なら入れる
    expect(await submitCode(page, totp(secret, Math.max(Date.now(), confirmedAt + 30_000)))).toBe(200)
    await expect(page).toHaveURL(/\/projects$/)
    await page.context().close()
  })
})

test.describe('セッション切れ', () => {
  test('操作中にセッションを失効させると、次の操作でログインへ送られ、ログイン後に元の頁へ戻る', async ({ browser }) => {
    test.slow()
    const u = await createUser('expire', 'correct-horse-battery-6')
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, u.email, u.password)).toBe(200)
    await page.goto('/me/tokens')
    await expect(page).toHaveURL(/\/me\/tokens$/)

    const revoked = await api(adminPage).post(`/api/v1/admin/users/${u.id}/sessions/revoke`, { headers: await csrf(adminPage) })
    expect(revoked.status()).toBe(204)

    // 次の操作（画面の移動で API を叩く）で 401 を受ける
    await page.goto('/notifications')
    await expect(page).toHaveURL(/\/login\?redirect=(\/|%2F)notifications/)
    expect(await submitLogin(page, u.email, u.password)).toBe(200)
    await expect(page).toHaveURL(/\/notifications$/)
    await page.context().close()
  })

  test('開いたままの頁で操作して 401 を受けても、ログインへ送り、元の頁へ戻す', async ({ browser }) => {
    test.slow()
    const u = await createUser('expire2', 'correct-horse-battery-7')
    const page = await freshPage(browser)
    await page.goto('/login')
    expect(await submitLogin(page, u.email, u.password)).toBe(200)
    await page.goto('/me')
    await expect(page.locator('input[name="current_password"]')).toBeVisible()

    await api(adminPage).post(`/api/v1/admin/users/${u.id}/sessions/revoke`, { headers: await csrf(adminPage) })

    // 頁を移らずに、保存の操作で API を叩く
    await page.locator('input[name="current_password"]').fill(u.password)
    await page.locator('input[name="new_password"]').fill('changed-password-7')
    await page.getByRole('button', { name: '変更', exact: true }).click()
    await expect(page).toHaveURL(/\/login\?redirect=(\/|%2F)me$/)
    expect(await submitLogin(page, u.email, u.password)).toBe(200)
    await expect(page).toHaveURL(/\/me$/)
    await page.context().close()
  })
})
