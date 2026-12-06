/**
 * Docs のモバイル表示の組み立て（`GuiDesign.md` 2.7.5「Docs」）。画面の部品から切り離し、単体テストで確かめる。
 */

/** 目次（10.2）の1件のうち、ここで使う形 */
export interface DocNode {
  path: string
  title: string
  children: DocNode[]
}

/** 一覧の1行。木の並びのまま、深さで字下げする */
export interface DocRow<T extends DocNode = DocNode> {
  item: T
  depth: number
}

/** 木を一覧の行にする（深さ優先・目次の並び順のまま） */
export function flattenDocs<T extends DocNode>(items: readonly T[], depth = 0, out: DocRow<T>[] = []): DocRow<T>[] {
  for (const item of items) {
    out.push({ item, depth })
    flattenDocs(item.children as T[], depth + 1, out)
  }
  return out
}

/** 一覧の字下げ（px）。深くなっても本文の幅を食い尽くさないよう、4段で止める */
export function indentOf(depth: number): number {
  return Math.min(depth, 4) * 16
}

/**
 * **表を、表の中だけで横にスクロールする箱で包む。** 描いた HTML（`renderMarkdown` の出力）に対して行う。
 * ページ全体を横に動かさないため（2.7.5）
 */
export function wrapTables(html: string): string {
  return html.replace(/<table(\s[^>]*)?>/g, (m) => `<div class="table-scroll">${m}`).replace(/<\/table>/g, '</table></div>')
}

/** 目次のシートに出す見出し。描いた本文の見出しの要素から作る */
export interface TocEntry {
  index: number
  level: number
  text: string
}

/**
 * 本文の見出しの要素を引く選択子。**`renderMarkdown` は見出しを3段下げて描く**（`#` → `<h4>`。`GuiDesign.md` 9.2）
 * ので、本文の見出しは `h4`〜`h6` に来る
 */
export const HEADING_SELECTOR = 'h4, h5, h6'

/**
 * 見出しの並びから目次を作る。`level` は Markdown の段（`#` が 1。`h4` を 1 に戻す）。空の見出しは落とす。
 * `index` は渡した並びでの位置（押したときに要素を引く）
 */
export function tocOf(headings: readonly { tagName: string; textContent: string | null }[]): TocEntry[] {
  const out: TocEntry[] = []
  headings.forEach((h, index) => {
    const text = (h.textContent ?? '').trim()
    const level = Number(h.tagName.slice(1)) - 3
    if (text !== '' && level >= 1 && level <= 3) out.push({ index, level, text })
  })
  return out
}

/** 目次の字下げ（px）。いちばん浅い見出しを 0 にする */
export function tocIndent(entries: readonly TocEntry[], entry: TocEntry): number {
  const top = Math.min(...entries.map((e) => e.level))
  return (entry.level - top) * 14
}
