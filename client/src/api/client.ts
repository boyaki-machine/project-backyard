/**
 * REST API の呼び出し口（`ApiDesign.md` 2章）。
 *
 * 型は `docs/design/openapi.yaml` から生成する（`npm run gen:api`。`Design.md` 3.3 が
 * 「コード生成は TypeScript クライアントのみ」と定める）。**生成するのは型だけ**で、
 * 呼び出しそのものはこの薄いラッパが持つ。2.4 の CSRF・2.5 のエラー形式・
 * Cookie の送出といった共通規約を1か所に集めるため。
 *
 * フィールドは snake_case のまま扱う（2.2）。変換層を挟まない。
 */
import type { components } from './schema'
import { uiLocaleTag, uiText } from '../locales/ui'

/**
 * API のベースパス（`ApiDesign.md` 2.1）。
 *
 * **`export` してあるのは、JSON を返さない口が1つあるため**（手順28a）。
 * `agent-setup.zip` は `<a download href>` に URL を渡して落とすので `api` を
 * 通れない。**写しを置かず、ここを引かせる。**
 */
export const BASE_PATH = '/api/v1'

/** CSRF の Cookie とヘッダ（`ApiDesign.md` 2.4） */
const CSRF_COOKIE = 'pb_csrf'
const CSRF_HEADER = 'X-PB-CSRF'

/** 安全なメソッド。これ以外は CSRF トークンを付ける（サーバ側 5b と同じ裏返しの判定） */
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS', 'TRACE']

export type ErrorCode = components['schemas']['ErrorCode']
export type ErrorDetail = components['schemas']['ErrorDetail']

/**
 * 2.5 のエラー形式を載せた例外。
 *
 * **`message` はサーバが返した日本語をそのまま使う。** フロントで文言を
 * 組み立てない（`ApiDesign.md` 2.5、`CLAUDE.md` の命名・形式の規約）。
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCode | 'network_error'
  readonly details: ErrorDetail[]
  readonly retryAfterSec?: number
  readonly requestId?: string

  constructor(init: {
    status: number
    code: ErrorCode | 'network_error'
    message: string
    details?: ErrorDetail[]
    retryAfterSec?: number
    requestId?: string
  }) {
    super(init.message)
    this.name = 'ApiError'
    this.status = init.status
    this.code = init.code
    this.details = init.details ?? []
    this.retryAfterSec = init.retryAfterSec
    this.requestId = init.requestId
  }

  /** 入力欄に紐づけるための索引（2.5 の details） */
  detailFor(field: string): ErrorDetail | undefined {
    return this.details.find((d) => d.field === field)
  }
}

/**
 * 401 を受けたときに呼ぶ処理。セッションの失効を1か所で扱うために置く。
 *
 * ストアやルータをこのモジュールから import すると循環するため、
 * 起動時に `main.ts` から登録する。
 */
type UnauthorizedHandler = () => void
let onUnauthorized: UnauthorizedHandler = () => {}

export function setUnauthorizedHandler(handler: UnauthorizedHandler): void {
  onUnauthorized = handler
}

export interface RequestOptions {
  /**
   * 401 を「セッション失効」として扱わない。
   *
   * 起動時の `GET /me`（未ログインなら 401 が正常）で使う。ここで共通処理を
   * 走らせると、ログイン画面へ来ただけで失効の扱いになる。
   */
  allowUnauthenticated?: boolean

  /**
   * このリクエストにだけ載せるヘッダ。
   *
   * 今の用途は楽観ロックの `If-Match`（`ApiDesign.md` 2.8）ひとつである。
   * **`Content-Type` と `X-PB-CSRF` は共通処理が決めるので、ここで上書きしない**
   * （呼び出し側ごとに CSRF の付け方が変わると 2.4 の規約が崩れる）。
   */
  headers?: Record<string, string>
}

/** Cookie を読む。`pb_csrf` は HttpOnly ではない（2.4 の double submit のため） */
function readCookie(name: string): string | null {
  const prefix = `${name}=`
  for (const part of document.cookie.split('; ')) {
    if (part.startsWith(prefix)) return decodeURIComponent(part.slice(prefix.length))
  }
  return null
}

/** 応答本文から 2.5 のエラーを取り出す。形が違えばコードだけ埋めた既定を返す */
async function toApiError(res: Response): Promise<ApiError> {
  let body: components['schemas']['Error'] | undefined
  try {
    body = (await res.json()) as components['schemas']['Error']
  } catch {
    body = undefined
  }

  const err = body?.error
  if (!err || typeof err.message !== 'string') {
    // サーバが 2.5 の形式で返せなかった場合（プロキシが挟まる等）。
    // ここでしか文言を作らない。
    return new ApiError({
      status: res.status,
      code: 'internal_error',
      message: uiText('サーバでエラーが発生しました（HTTP {status}）', { status: res.status }),
    })
  }
  return new ApiError({
    status: res.status,
    code: err.code,
    message: localizedErrorMessage(err.code, err.message),
    details: err.details?.map((detail) => ({
      ...detail,
      message: localizedDetailMessage(detail.code, detail.message),
    })),
    retryAfterSec: err.retry_after_sec,
    requestId: err.request_id,
  })
}

/**
 * サーバの**既定文言**（`server/internal/httpapi/apierr` の `messages`）の写し。
 *
 * **英語表示で、届いた文面がこの既定文言と一致したときだけ訳す**（`GuiDesign.md`「表示言語」）。
 * サーバが `WithMessage` で上書きした具体的な理由（環境変数名・件数入りの 409、
 * 委任の段階を載せた 403 など）は一致しないので、原文のまま出す——訳すために
 * 「どこを直せばよいか」を捨てない。**日本語表示では照合せず、いつもサーバの文面を出す。**
 *
 * サーバ側の既定文言を直したら、ここも直す。ずれても、英語表示で日本語の原文が出るだけで
 * 情報は失われない。
 */
const errorMessageSources: Partial<Record<ErrorCode, string>> = {
  bad_request: 'リクエストの形式が正しくありません',
  unauthenticated: 'ログインしてください',
  invalid_credentials: 'メールアドレスまたはパスワードが正しくありません',
  forbidden: 'この操作を行う権限がありません',
  csrf_failed: 'セッションが無効です。画面を再読み込みしてからやり直してください',
  not_found: '対象が見つかりません',
  method_not_allowed: 'この操作は許可されていません',
  conflict: '他の変更と競合しました。最新の状態を読み込んでからやり直してください',
  already_exists: 'その値は既に使われています。別の値を指定してください',
  last_administrator: '最後のアドミニストレータのため、この操作はできません',
  self_modification_forbidden: '自分自身に対してこの操作はできません',
  validation_failed: '入力内容に誤りがあります',
  account_locked: 'ログインの失敗が続いたため、アカウントを一時的にロックしました。しばらくしてからやり直してください',
  rate_limited: 'リクエストが多すぎます。しばらくしてからやり直してください',
  internal_error: 'サーバ内部でエラーが発生しました',
}

const detailMessageSources: Record<string, string> = {
  already_exists: 'すでに登録されています',
  attempts_exceeded: '試行回数の上限を超えました',
  cycle: '循環する関係は指定できません',
  duplicated: '値が重複しています',
  expired: '有効期限が切れています',
  immutable_field: 'この項目は変更できません',
  invalid: '値が正しくありません',
  invalid_format: '形式が正しくありません',
  mismatch: '値が一致しません',
  not_a_member: 'プロジェクトのメンバーではありません',
  not_allowed: '指定できない値です',
  not_found: '対象が見つかりません',
  not_stageable: 'オンステージに移動できません',
  out_of_range: '指定できる範囲を超えています',
  parent_cycle: '親子関係が循環します',
  required: '入力してください',
  reserved: '予約されているため使用できません',
  self_link: '同じ対象は指定できません',
  too_long: '入力が長すぎます',
  too_short: '入力が短すぎます',
  unknown: '不明な値です',
  unknown_field: '不明な項目です',
  unknown_status: '不明な状態です',
  unsupported: '対応していない値です',
  use_move_endpoint: '移動操作を使用してください',
  use_sprint_endpoint: 'スプリント操作を使用してください',
  use_transition_endpoint: '状態変更操作を使用してください',
}

/** 日本語表示か。サーバの文面は日本語なので、日本語表示では訳さずにそのまま出す */
function serverTextIsDisplayLanguage(): boolean {
  return uiLocaleTag() === 'ja-JP'
}

function localizedErrorMessage(code: ErrorCode, serverMessage: string): string {
  if (serverTextIsDisplayLanguage()) return serverMessage
  const source = errorMessageSources[code]
  return source === serverMessage ? uiText(source) : serverMessage
}

/**
 * `details[].message` は既定文言を持たず、いつもサーバが書いた具体的な文面である。
 * 日本語表示ではそのまま出し、英語表示ではコードから意味を訳す。
 */
function localizedDetailMessage(code: string, serverMessage: string): string {
  if (serverTextIsDisplayLanguage()) return serverMessage
  const source = detailMessageSources[code]
  return source ? uiText(source) : serverMessage
}

/**
 * API を1回呼ぶ。
 *
 * - Cookie を必ず送る（同一オリジン。`ApiDesign.md` 2.3）
 * - 状態変更系には `pb_csrf` の値を `X-PB-CSRF` に載せる（2.4）
 * - 失敗は必ず `ApiError` になる。呼び出し側で `res.ok` を見ない
 */
async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: RequestOptions = {},
  responseKind: 'json' | 'blob' = 'json',
): Promise<T> {
  const isForm = body instanceof FormData
  const isBlob = body instanceof Blob
  const headers: Record<string, string> = { Accept: responseKind === 'blob' ? 'text/csv' : 'application/json' }
  // **FormData には Content-Type を付けない。** 付けると boundary が欠けて
  // サーバがパートを切り出せない（fetch が付けるのに任せる）。
  if (isBlob) headers['Content-Type'] = body.type
  else if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json; charset=utf-8'

  if (!SAFE_METHODS.includes(method)) {
    const csrf = readCookie(CSRF_COOKIE)
    if (csrf) headers[CSRF_HEADER] = csrf
  }

  // 呼び出し側のヘッダは最後に載せる。ただし共通規約（Content-Type・CSRF）は
  // 上で決めた値を残すため、既にあるキーは触らない。
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    if (!(k in headers)) headers[k] = v
  }

  let res: Response
  try {
    res = await fetch(BASE_PATH + path, {
      method,
      headers,
      // 同一オリジンで配信する（Design.md 3.4）。既定でも送られるが明示する。
      credentials: 'same-origin',
      body: body === undefined ? undefined : isForm || isBlob ? (body as BodyInit) : JSON.stringify(body),
    })
  } catch {
    // サーバまで届かなかった場合。2.5 の応答が無いので、ここだけは
    // 画面に出す文言をフロントが持つ。
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: uiText('サーバに接続できませんでした。ネットワークの状態を確認してください'),
    })
  }

  if (!res.ok) {
    const error = await toApiError(res)
    // **401 のうち「セッションが死んだ」のは `unauthenticated` だけである**
    // （`ApiDesign.md` 2.5.1）。`invalid_credentials` は「いま打った資格情報が
    // 違う」であって、セッションは生きている。
    //
    // 手順15 まではこの区別が要らなかった——`invalid_credentials` を返すのは
    // `POST /auth/login` だけで、そもそもセッションを持たずに叩くものだった。
    // `POST /me/password`（4.3）が**認証済みで叩いてこのコードを返す最初の
    // エンドポイント**であり、区別しないと現在のパスワードを打ち間違えた人が
    // ログイン画面へ飛ばされる。
    if (res.status === 401 && !options.allowUnauthenticated && error.code === 'unauthenticated') {
      onUnauthorized()
    }
    throw error
  }

  // 204 No Content（ログアウト）と本文なしの応答。
  if (res.status === 204 || res.headers.get('Content-Length') === '0') {
    return undefined as T
  }
  return (responseKind === 'blob' ? await res.blob() : await res.json()) as T
}

/** 条件付き GET の結果。`304` なら本文を持たない（`ApiDesign.md` 2.7 / 9.2.5） */
export type ConditionalResult<T> = { status: 304 } | { status: 200; data: T; etag: string | null }

/**
 * `If-None-Match` を付けて GET する（`ApiDesign.md` 2.7）。
 *
 * **定期取得のための口である**（`GuiDesign.md` 5.15「定期取得と他の人の変更」）。
 * 変わっていなければ `304` で本文を持たず、呼び出し側は何もしない。`ETag` は
 * 応答のヘッダから返し、次の呼び出しに渡す。`304` 以外の失敗は `get` と同じく `ApiError`。
 */
async function getConditional<T>(path: string, etag: string | null): Promise<ConditionalResult<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (etag) headers['If-None-Match'] = etag
  let res: Response
  try {
    res = await fetch(BASE_PATH + path, { method: 'GET', headers, credentials: 'same-origin', cache: 'no-store' })
  } catch {
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: uiText('サーバに接続できませんでした。ネットワークの状態を確認してください'),
    })
  }
  if (res.status === 304) return { status: 304 }
  if (!res.ok) {
    const error = await toApiError(res)
    if (res.status === 401 && error.code === 'unauthenticated') onUnauthorized()
    throw error
  }
  return { status: 200, data: (await res.json()) as T, etag: res.headers.get('ETag') }
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options),
  getConditional,
  getBlob: (path: string) => request<Blob>('GET', path, undefined, {}, 'blob'),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('POST', path, body, options),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('PATCH', path, body, options),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('PUT', path, body, options),
  putBlob: <T>(path: string, body: Blob) => request<T>('PUT', path, body),
  // `delete` は予約語なので名前を変える。呼び出し側は `api.del(...)` と書く。
  // 本文を取るのはプロジェクトの削除の確認（`ApiDesign.md` 5.6.1）だけである
  del: <T>(path: string, options?: RequestOptions, body?: unknown) =>
    request<T>('DELETE', path, body, options),
  /**
   * `multipart/form-data` で送る（`ApiDesign.md` 11.12）。
   *
   * **`FormData` の詰めた順がそのままパートの順になる。** サーバは先頭から順に
   * 読むので、**書庫を最後に詰めること**——先だと、資格情報を読む前に書庫が流れ込む。
   *
   * **`Content-Type` を自分で付けない。** `fetch` が boundary 付きで付ける。
   */
  postForm: <T>(path: string, form: FormData, options?: RequestOptions) =>
    request<T>('POST', path, form, options),
}
