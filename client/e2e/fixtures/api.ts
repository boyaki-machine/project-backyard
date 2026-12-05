import { test, type APIRequestContext, type APIResponse, type Page, type TestInfo } from '@playwright/test'

/**
 * `page.request` と同じ形で呼べ、**429 なら `Retry-After` だけ待って打ち直す** API の口（実サーバ向けの spec 用）。
 *
 * e2e の admin はワーカーごとに1人で、**アクターあたり 600回/分**（`ApiDesign.md` 2.9）を、そのワーカーで
 * 流れる spec 全部が分け合う。画面を何度も開く spec の後では、次の spec の準備や後始末が 429 を受けることがある。
 * 後始末が 429 で落ちると作ったプロジェクトが残る（`Development.md` 8.8）。
 *
 * 使い方：`page.request.post(url, opts)` を `api(page).post(url, opts)` に置き換える。
 * ログイン画面の 429 は `fixtures/session.ts` の `submitLogin` が受け持つ。
 */

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete'
type Call = (url: string, options?: Parameters<APIRequestContext['post']>[1]) => Promise<APIResponse>

/** 打ち直す回数の上限。1回の待ちはサーバの `Retry-After`（最大60秒） */
const MAX_RETRIES = 4

/**
 * 延ばすときの起点の下限。**e2e の spec が `test.setTimeout` に渡す最大の値以上にしておく。**
 *
 * hook（beforeAll / afterAll）の中では、`test.setTimeout(180_000)` の後も `test.info().timeout` が
 * 既定の30秒を返す（Playwright 1.63）。「`timeout`＋待ち」で上書きすると、hook の持ち時間が
 * 30秒＋待ちへ**縮む**。hook の持ち時間は読めないので、起点をこの値まで引き上げる。
 */
const EXTEND_FLOOR_MS = 240_000

const extended = new WeakMap<TestInfo, number>()

/**
 * いま走っている試験か hook の持ち時間を `ms` だけ延ばす。**待つ前に呼ぶ。**
 * 持ち時間を延ばすときは、`test.info().setTimeout(test.info().timeout + …)` と書かずにこれを使う。
 * 起点は「下限・`test.info().timeout`・これまでに延ばした値」の最大で、同じ試験の中で延ばした分は積む。
 */
export function extendTimeout(ms: number): void {
  const info = test.info()
  const next = Math.max(EXTEND_FLOOR_MS, info.timeout, extended.get(info) ?? 0) + ms
  extended.set(info, next)
  info.setTimeout(next)
}

export async function retryOn429(send: () => Promise<APIResponse>): Promise<APIResponse> {
  for (let i = 0; ; i++) {
    const res = await send()
    if (res.status() !== 429 || i === MAX_RETRIES) return res
    const wait = Number(res.headers()['retry-after'] ?? '5') + 1
    // 待つ分だけ試験の持ち時間を延ばす（hook の中で縮めないよう extendTimeout を通す）
    extendTimeout(wait * 1000)
    await new Promise((done) => setTimeout(done, wait * 1000))
  }
}

export function api(page: Page): Record<Method, Call> {
  const req = page.request
  const wrap = (m: Method): Call => (url, options) => retryOn429(() => req[m](url, options))
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete') }
}
