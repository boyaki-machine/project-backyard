import type { Ref } from 'vue'

import type { ApiError } from '../api/client'
import type { TicketDetail } from '../api/tickets'

/**
 * `TicketDetailPane` が区画の部品（`TicketReferences` / `TicketDoD` / `TicketLinks` /
 * `TicketChildren`）へ渡す文脈（pb-429）。
 *
 * **区画は詳細の状態を共有している。** 書き込み中の印（`busy`）は区画をまたいで1つで、
 * 完了条件を送っている間は関連の保存も止まる（二重送信の防ぎ）。手元の詳細（`ticket`）は
 * 区画が応答の1件を差し込んで直し、`updated` で一覧へ知らせる。応答を待つ間に別の
 * チケットへ移っていたら（`movedAway`）、切り替え先に前の結果を出さない（pb-435）。
 */
export interface TicketDetailContext {
  ticket: Ref<TicketDetail | null>
  busy: Ref<boolean>
  /** 詳細を取り直す（子の追加・逆向きの関連など、応答を手元へ入れられないとき） */
  load: () => Promise<void>
  movedAway: (seq: number) => boolean
  toApiError: (e: unknown) => ApiError
  /** 詳細の中のリンクの行き先（`linkQuery` を載せる） */
  ticketTo: (seq: number) => { path: string; query: Record<string, string> }
  updated: (t: TicketDetail) => void
  created: (t: TicketDetail) => void
  /** 詳細の欄の失敗（`fieldError`）に出す。区画の外に出すもの（子の作成）もここを通す */
  fail: (field: string, message: string) => void
  /** 詳細の欄の失敗を消す（書き込みを送る前に） */
  clearFail: () => void
  errorFor: (field: string) => string
  /**
   * 区画が自分の失敗の文言を出した。移る前の片付け（`finishEditing`）が、待っている間に
   * 失敗したかを数えるのに使う（pb-436）
   */
  countFailure: () => void
}

/**
 * `Enter` で確定する（5.5「編集の単位」）。**IME の変換確定を確定と読み違えない。**
 *
 * 日本語入力では、変換候補を確定する `Enter` も `keydown` として飛んでくる。
 * その keydown は `isComposing: true`（`keyCode` は 229）で来るが、**Vue の
 * `.enter` 修飾子はこれを区別しない**。素直に書くと、**変換を確定したつもりの
 * `Enter` が欄の確定として処理され、変換前の文字列のまま編集モードを抜ける。**
 *
 * **`.prevent` を修飾子で付けてはいけない。** あちらはハンドラより先に
 * `preventDefault()` を呼ぶので、**変換確定そのものを止めてしまう**。
 * 変換中でないと分かってから止める。
 *
 * `keyCode === 229` も見るのは、`isComposing` を立てない実装が残っているため
 * （古い WebKit）。**どちらか一方でも真なら変換中として扱う。**
 */
export function onEnterCommit(e: KeyboardEvent, commit: () => void): void {
  if (e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  commit()
}
