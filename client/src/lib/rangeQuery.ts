/**
 * 検索の URL が持つ範囲の値（番号・日時）を、問い合わせに載せられる形へ倒す（`GuiDesign.md` 5.13）。
 *
 * **数でない値は空として扱う。** 手で直した URL や古いリンクの `seq_from=abc` をそのまま送ると、
 * サーバは 422 を返して結果を出さない（`ApiDesign.md` 9.2.1）。並び（`sort`）やエピック（`parent`）の
 * 不正な値を既定へ倒すのと同じ扱いにする。**数として正しい値の誤り（範囲が逆など）は倒さない**——
 * それは利用者が欄で直せる入力の誤りであり、サーバの理由をそのまま見せる。
 *
 * PC（`SearchPage.vue`）とモバイル（`MobileSearchPage.vue`）が同じ URL を読むので、判定をここに1つ置く。
 */

/** サーバのチケット番号は 32bit（`parseTicketSeqBound`） */
const MAX_SEQ = 2_147_483_647

/** `seq_from` / `seq_to`：1以上の整数の文字列だけを返す。それ以外は空 */
export function seqBoundParam(raw: string): string {
  if (!/^\d+$/.test(raw)) return ''
  const n = Number(raw)
  return n >= 1 && n <= MAX_SEQ ? String(n) : ''
}

/** `started_*` / `closed_*`：エポックミリ秒の整数の文字列だけを返す。それ以外は空 */
export function instantParam(raw: string): string {
  if (!/^-?\d+$/.test(raw)) return ''
  const n = Number(raw)
  return Number.isSafeInteger(n) ? String(n) : ''
}
