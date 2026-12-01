import type { Page, Route } from '@playwright/test'

/**
 * 異常系の e2e（`Testing.md` 6.3「異常系」）のための、**どの模擬応答の上にも被せられる層**。
 *
 * 画面ごとの模擬応答（`mockSession`・各 world・spec 内の `page.route`）を**先に**登録し、
 * その後で `faults(page)` を呼ぶ。Playwright は後から登録した route を先に当てるので、
 * ここで当たらなかった要求は `route.fallback()` で下の模擬応答へ落ちる。
 *
 * - `failNext`：次の1回だけ失敗させる（500 は `ApiDesign.md` 2.5 の形、`html` はプロキシが返す HTML のエラー頁）
 * - `hold`：次の1回の応答を止めておき、返した関数で放す（遅い応答・二度押し）
 * - `count`：送られた要求の数。**二度押しは見た目でなく、この数で判定する**
 *
 * `path` はパスとクエリ（`?…`）をつないだ文字列に当てる。
 */

export type Fault = '500' | 'html' | 'abort'

export interface Faults {
  failNext: (method: string, path: RegExp, fault: Fault) => void
  hold: (method: string, path: RegExp) => () => void
  count: (method: string, path: RegExp) => number
}

/** 2.5 の形の 500 に載せる文面。画面はサーバの文面をそのまま出す */
export const SERVER_ERROR = 'サーバ内部でエラーが発生しました'
/** 2.5 の形でない応答（HTML のエラー頁）を受けたとき、画面が作る文面（`api/client.ts`） */
export const HTML_ERROR = 'サーバでエラーが発生しました（HTTP 502）'
/** 通信断のとき、画面が作る文面（`api/client.ts`） */
export const NETWORK_ERROR = 'サーバに接続できませんでした。ネットワークの状態を確認してください'

/** 失敗の種類ごとに、画面に出るはずの文面 */
export function messageFor(fault: Fault): string {
  return fault === '500' ? SERVER_ERROR : fault === 'html' ? HTML_ERROR : NETWORK_ERROR
}

/** 3種類を表で回すための並び */
export const FAULTS: Fault[] = ['500', 'html', 'abort']

async function fail(route: Route, fault: Fault): Promise<void> {
  if (fault === 'abort') return route.abort('connectionrefused')
  if (fault === 'html') {
    return route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body><h1>502 Bad Gateway</h1></body></html>' })
  }
  return route.fulfill({
    status: 500, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'internal_error', message: SERVER_ERROR, details: [] } }),
  })
}

export async function faults(page: Page): Promise<Faults> {
  const fails: { method: string; path: RegExp; fault: Fault }[] = []
  const holds: { method: string; path: RegExp; gate: Promise<void> }[] = []
  const sent: { method: string; target: string }[] = []

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    const target = url.pathname + url.search
    sent.push({ method, target })
    const hi = holds.findIndex((h) => h.method === method && h.path.test(target))
    if (hi >= 0) {
      const [h] = holds.splice(hi, 1)
      await h!.gate
    }
    const fi = fails.findIndex((f) => f.method === method && f.path.test(target))
    if (fi >= 0) {
      const [f] = fails.splice(fi, 1)
      return fail(route, f!.fault)
    }
    return route.fallback()
  })

  return {
    failNext: (method, path, fault) => { fails.push({ method, path, fault }) },
    hold: (method, path) => {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      holds.push({ method, path, gate })
      return release
    },
    count: (method, path) => sent.filter((s) => s.method === method && path.test(s.target)).length,
  }
}
