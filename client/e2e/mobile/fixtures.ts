import type { Page, Route, TestInfo } from '@playwright/test'

/**
 * モバイル表示の spec の共通部品（Testing.md 6.1）。
 *
 * **同じ spec を6つの端末で走らせる**（`playwright.config.ts` の projects）。端末ごとの違いは
 * spec の分岐ではなく、ここで画面の大きさから求めた期待値（`layoutOf`）で吸収する。
 * 判定の規則は `GuiDesign.md` 2.7.1（短辺 600px 未満はスマホ、それ以上は向きで縦と横）。
 */

export type Layout = 'phone' | 'tablet-portrait' | 'tablet-landscape'

/** いまの画面の大きさで、シェルがどの構成になるべきか */
export function layoutOf(page: Page): Layout {
  const { width, height } = page.viewportSize()!
  if (Math.min(width, height) < 600) return 'phone'
  return width > height ? 'tablet-landscape' : 'tablet-portrait'
}

export function isLandscape(page: Page): boolean {
  const { width, height } = page.viewportSize()!
  return width > height
}

/** 下部タブを出す構成か（iPad 横はレール） */
export function hasTabbar(page: Page): boolean {
  return layoutOf(page) !== 'tablet-landscape'
}

/** 向きを変える（幅と高さを入れ替える） */
export async function rotate(page: Page): Promise<void> {
  const { width, height } = page.viewportSize()!
  await page.setViewportSize({ width: height, height: width })
}

const PROJECT_PERMS = ['project.view', 'ticket.view', 'plan.view', 'doc.view', 'analytics.view']

async function reply(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

export interface MockOptions {
  /** 管理の権限（アカウント・監査ログ・アプリケーション設定）を持つか */
  admin?: boolean
  /** 管理の権限を差し替える（既定は `user.manage` `auditlog.view` `system.settings`）。`admin` のときだけ効く */
  adminPermissions?: string[]
  /** 未読の通知の数 */
  unread?: number
  /** 自分の設定のテーマ（既定はライト） */
  theme?: 'light' | 'dark'
  /** プロジェクトの権限に足すもの（既定は閲覧だけ。例：`ticket.create`） */
  projectPermissions?: string[]
  /** プロジェクトの権限から外すもの（例：`analytics.view`。権限の無い項目が出ないことを確かめる） */
  withoutProjectPermissions?: string[]
}

/**
 * ログイン済みの利用者と、プロジェクト2つ（`demo` `beta`）を返すモック。
 * **シェルを確かめるためのもの**で、画面の中身の取得は空の一覧を返す。画面の spec は、
 * これを呼んだ後で自分の口を `page.route` で上書きする（後から登録した route が先に当たる）。
 */
export async function mockSession(page: Page, opts: MockOptions = {}): Promise<void> {
  const perms = [...PROJECT_PERMS, ...(opts.projectPermissions ?? [])].filter(
    (p) => !(opts.withoutProjectPermissions ?? []).includes(p),
  )
  // 自分の設定の変更（`PATCH /me`）は覚えて次の応答に載せる。実サーバと同じく、変えた値が返る
  const design: Record<string, unknown> = { theme: opts.theme ?? 'light', hue: 'blue' }
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/me') {
      if (route.request().method() === 'PATCH') Object.assign(design, route.request().postDataJSON())
      return reply(route, {
        actor: {
          id: '01K00000000000000000000000', kind: 'user', display_name: '検証 花子', email: 'e2e@example.com',
          system_role: opts.admin ? 'pb_administrator' : 'operator', locale: 'ja', timezone: 'Asia/Tokyo',
          ...design, must_change_password: false,
        },
        permissions: opts.admin ? (opts.adminPermissions ?? ['user.manage', 'auditlog.view', 'system.settings']) : [],
        projects: [
          { key: 'demo', name: 'デモの計画', roles: ['project_member'], permissions: perms },
          { key: 'beta', name: '別の計画', roles: ['project_member'], permissions: perms },
        ],
        expires_at: 4070908800000,
      })
    }
    if (path === '/api/v1/me/notifications/unread-count') return reply(route, { count: opts.unread ?? 0 })
    const project = /^\/api\/v1\/projects\/([^/]+)$/.exec(path)
    if (project) {
      return reply(route, { key: project[1], name: project[1], timezone: 'Asia/Tokyo', members: [], workflow: { statuses: [] }, settings: {}, version: 1 })
    }
    return reply(route, { items: [], page: 1, per_page: 25, total: 0, total_pages: 0 })
  })
}

/**
 * 目で確かめるためのスクリーンショット（Testing.md 6.1「複数の画面幅で撮って見る」）。
 *
 * **`PB_E2E_SHOTS=1` のときだけ撮る**——普段の回帰では撮らない。撮ったものは
 * `test-results/shots/<端末>/<名前>.png` に置き、HTML レポートにも添付する。
 */
export async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (process.env.PB_E2E_SHOTS !== '1') return
  // 下部タブ・上部バーの遷移（0.15秒）が終わってから撮る
  await page.waitForTimeout(300)
  const body = await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/${name}.png` })
  await testInfo.attach(name, { body, contentType: 'image/png' })
}
