import { test, type APIRequestContext, type APIResponse, type Page } from '@playwright/test'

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

export async function retryOn429(send: () => Promise<APIResponse>): Promise<APIResponse> {
  for (let i = 0; ; i++) {
    const res = await send()
    if (res.status() !== 429 || i === MAX_RETRIES) return res
    const wait = Number(res.headers()['retry-after'] ?? '5') + 1
    // 待つ分だけ試験の持ち時間を延ばす（hook の中でも test.info() は使える）
    test.info().setTimeout(test.info().timeout + wait * 1000)
    await new Promise((done) => setTimeout(done, wait * 1000))
  }
}

export function api(page: Page): Record<Method, Call> {
  const req = page.request
  const wrap = (m: Method): Call => (url, options) => retryOn429(() => req[m](url, options))
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete') }
}
