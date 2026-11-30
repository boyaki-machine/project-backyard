import type { Ticket } from '../api/tickets'

/**
 * バックログ（`GuiDesign.md` 5.4）の表示の行とセクション。`BacklogPage` が組み立て、
 * ドラッグ（`useBacklogDrag`）が落とし先の判定に読む（pb-430）。
 */
export interface Row {
  ticket: Ticket
  /** インデントの段数。0 がトップレベル */
  depth: number
  /**
   * **結果の中に子がいるか。** `has_children`（プロジェクト内に子がいるか）は
   * 使わない——絞り込みで子が落ちた行に、押しても何も起きないキャレットが出る。
   */
  hasChildren: boolean
  /**
   * **表示上の親**（5.4「並べ替えられる相手」）。`parent_seq` の指す行が結果の中に
   * 居ればその `seq`、居なければ `null`（＝この行は根として並んでいる）。
   *
   * **`parent_seq` をそのまま使わない。** エピックを行として出さなくなったので、
   * エピック配下のチケットは `parent_seq` を持ったまま**根として並ぶ**。
   * `parent_seq` で判定すると、**画面上で同じ深さに見える行どうしが入れ替えられない**。
   */
  parentKey: number | null
}

export interface Section {
  key: string
  label: string
  rows: Row[]
  /** **二段のときだけ値を持つ。** `true` がオンステージ、`false` がバックログ */
  stage?: boolean
}
