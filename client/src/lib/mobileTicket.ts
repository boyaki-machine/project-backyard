/**
 * モバイル表示のチケット詳細の判定（`GuiDesign.md` 2.7.5「チケット詳細」）。
 *
 * 画面の部品（`MobileTicketDetail`）から判定だけを抜き出し、単体テストで確かめる。
 */
import type { StatusCategory, TicketTransitionOption } from '../api/tickets'

const RANK: Record<StatusCategory, number> = { todo: 0, in_progress: 1, review: 2, done: 3 }

/**
 * 隣の `◯◯へ` に出す遷移。**いまより先の分類のうち、いちばん近いもの**を選ぶ
 * （未着手→進行中→レビュー中）。同じ近さに複数あれば、サーバが返した順の先頭。
 *
 * - **完了へは出さない。** 完了は人が確かめてから行う操作で、1回で進める入口を置かない
 *   （状態のボタンのシートからは選べる）
 * - **許されない遷移（`allowed: false`）は選ばない。** 理由はシートに出る
 * - 候補が無ければ `null`（ボタンを出さない）
 */
export function nextTransition(
  current: StatusCategory,
  options: readonly TicketTransitionOption[] | null,
): TicketTransitionOption | null {
  if (options === null) return null
  let best: TicketTransitionOption | null = null
  for (const o of options) {
    if (!o.allowed || o.category === 'done') continue
    if (RANK[o.category] <= RANK[current]) continue
    if (best === null || RANK[o.category] < RANK[best.category]) best = o
  }
  return best
}

/** 完了条件の見出しに添える `満たした数/全数` */
export function dodProgress(items: readonly { is_satisfied: boolean }[]): string {
  return `${items.filter((d) => d.is_satisfied).length}/${items.length}`
}

/**
 * 投稿欄の本文を送ってよいか。**空白だけの本文は送らない**（サーバも 422 で弾く）。
 * IME の変換中に押された送信は、呼び出し側が止める。
 */
export function canSendComment(draft: string): boolean {
  return draft.trim() !== ''
}

/**
 * 全画面のエディタで直した題名と説明から、`PATCH` の本文を作る。**変わった欄だけを送る**
 * （5.5。変わっていない欄まで送ると `version` が無駄に進む）。何も変わっていなければ `null`。
 *
 * - 題名は前後の空白を落とす。**空の題名は送らず `error` を返す**（サーバも 422 で弾く）
 * - 説明の空は `null`（未設定）として送る
 */
export function editorPatch(
  before: { title: string; body_md: string | null },
  after: { title: string; body_md: string },
): { patch: { title?: string; body_md?: string | null } | null; error: 'empty_title' | null } {
  const title = after.title.trim()
  if (title === '') return { patch: null, error: 'empty_title' }
  const patch: { title?: string; body_md?: string | null } = {}
  if (title !== before.title) patch.title = title
  const body = after.body_md === '' ? null : after.body_md
  if (body !== (before.body_md === '' ? null : before.body_md)) patch.body_md = body
  return { patch: Object.keys(patch).length === 0 ? null : patch, error: null }
}
