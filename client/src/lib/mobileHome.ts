/**
 * モバイル表示のホーム・プロジェクト一覧・チケット検索の判定（`GuiDesign.md` 2.7.5）。
 *
 * 画面の部品から判定だけを抜き出し、単体テストで確かめる。
 */

/** 推移の1日（`GET /projects/:key/stats/trends` の `daily[]`） */
export interface TrendDay {
  date: string
  todo: number
  in_progress: number
  done: number
}

/**
 * 未完了の推移の折れ線（ホームの「未完了の推移」）。**未完了＝未着手＋着手中（レビューを含む）**。
 * 幅 `w`・高さ `h` の箱に、左から右へ日を並べた `polyline` の点の列を返す。上端に少し余白を空け、
 * 最大値が箱の上に張り付かないようにする。日が1つも無ければ空。
 */
export function openSeries(daily: readonly TrendDay[]): number[] {
  return daily.map((d) => d.todo + d.in_progress)
}

export function sparkPoints(values: readonly number[], w: number, h: number): string {
  if (values.length === 0) return ''
  const max = Math.max(1, ...values) * 1.1
  const step = values.length === 1 ? 0 : w / (values.length - 1)
  return values.map((v, i) => `${round(i * step)},${round(h - (v / max) * h)}`).join(' ')
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}

/** プロジェクト一覧のカードに出す「全体の未完了」（`ticket_count - closed_count`。負にしない） */
export function openCount(p: { ticket_count: number; closed_count: number }): number {
  return Math.max(0, p.ticket_count - p.closed_count)
}

/**
 * チケット検索の条件のうち、チップで出すもの（`GuiDesign.md` 2.7.5「チケット検索」）。
 * **パラメータ名は PC（5.13）と同じ**で、値はカンマ区切りの一覧。
 */
export const SEARCH_LIST_KEYS = ['status', 'type', 'assignee', 'tag', 'parent'] as const
export type SearchListKey = (typeof SEARCH_LIST_KEYS)[number]

/** 「その他の条件」のシートで指定するもの（番号の範囲と、着手日・完了日の期間） */
export const SEARCH_MORE_KEYS = ['seq_from', 'seq_to', 'started_since', 'started_before', 'closed_since', 'closed_before'] as const

/** クエリのカンマ区切りの値を一覧にする。空は落とす */
export function listOf(v: unknown): string[] {
  return typeof v === 'string'
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '')
    : []
}

/** 一覧の値に1つを足す・外す（チップのシートで選ぶたびに使う）。並びは足した順 */
export function toggled(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value]
}

/** 「その他の条件」がいくつ効いているか（チップに数を出す） */
export function moreCount(query: Record<string, unknown>): number {
  return SEARCH_MORE_KEYS.filter((k) => typeof query[k] === 'string' && query[k] !== '').length
}
