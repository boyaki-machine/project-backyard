/**
 * モバイル表示のバックログ（`GuiDesign.md` 2.7.5）の、画面に依らない判定。
 *
 * 単体テスト（`tests/unit/mobileBacklog.test.ts`）から呼ぶので、Vue にもブラウザにも依らない。
 */
import type { MoveTicketRequest, Ticket } from '../api/tickets'

/** 状態のチップ（排他）。`all` は絞らない。`overdue` は期限超過の未完了 */
export type StateChip = 'all' | 'todo' | 'in_progress' | 'review' | 'done' | 'overdue'

export const STATE_CHIPS: StateChip[] = ['all', 'todo', 'in_progress', 'review', 'done', 'overdue']

/** フィルタのシートのグループ化（2.7.5。PC の `group` と同じクエリ名に載せる） */
export type MobileGroup = '' | 'epic' | 'tag'

/** 段の判定に要る項目 */
type Staged = Pick<Ticket, 'on_stage' | 'staged_at'>

/**
 * オンステージに出ているか（5.4「配下の行き先」）。**親が上がった配下は `staged_at` が
 * `NULL` のまま**なので、サーバが親子をたどった `on_stage` も見る（9.2.2）。
 */
export function isOnStage(t: Staged): boolean {
  return t.staged_at !== null || t.on_stage
}

/**
 * 一覧を絞り込む入力欄（2.7.5）。**今の一覧の中を、題名・番号・タグ・担当で絞る。**
 * 空白で区切った語をすべて含むもの（チケット検索 5.13 と同じ読み方）。大文字と小文字は区別しない。
 * 番号は `12`・`#12`・`pb-12` のどれで打っても当たる。
 */
export function matchesText(t: Ticket, projectKey: string, text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter((w) => w !== '')
  if (words.length === 0) return true
  const hay = [
    t.title,
    `${projectKey}-${t.seq}`,
    `#${t.seq}`,
    ...t.tags.map((g) => g.name),
    t.assignee?.display_name ?? '',
  ]
    .join('\n')
    .toLowerCase()
  return words.every((w) => hay.includes(w))
}

function bySortKey(a: Ticket, b: Ticket): number {
  const ka = a.sort_key ?? ''
  const kb = b.sort_key ?? ''
  if (ka !== kb) return ka < kb ? -1 : 1
  return a.seq - b.seq
}

export interface OrderedRow {
  ticket: Ticket
  /** 字下げの段数。0 が根。3段で打ち切る（狭い画面で題名を潰さない） */
  depth: number
  /**
   * 並べ替えで兄弟とみなす親（5.4「並べ替えられる相手」）。`parent_seq` の指す行が一覧に
   * 居ればその番号、居なければ `null`（根として並ぶ）。
   */
  parentKey: number | null
}

const MAX_DEPTH = 3

/**
 * 並び順（`sort_key`）で、親の直後に子を置いて1列に並べる（5.4「階層表示」）。
 * 親が一覧に居ない行（エピック配下・親が絞り込みで外れた）は根として並ぶ。
 */
export function orderRows(items: Ticket[]): OrderedRow[] {
  const present = new Set(items.map((t) => t.seq))
  const children = new Map<number | null, Ticket[]>()
  for (const t of items) {
    const key = t.parent_seq !== null && present.has(t.parent_seq) ? t.parent_seq : null
    const list = children.get(key)
    if (list) list.push(t)
    else children.set(key, [t])
  }
  for (const list of children.values()) list.sort(bySortKey)

  const out: OrderedRow[] = []
  const seen = new Set<number>()
  const walk = (parent: number | null, depth: number) => {
    for (const t of children.get(parent) ?? []) {
      if (seen.has(t.seq)) continue
      seen.add(t.seq)
      out.push({ ticket: t, depth: Math.min(depth, MAX_DEPTH), parentKey: parent })
      walk(t.seq, depth + 1)
    }
  }
  walk(null, 0)
  // 親子の輪などで辿れなかった行も落とさない
  for (const t of items) if (!seen.has(t.seq)) out.push({ ticket: t, depth: 0, parentKey: null })
  return out
}

/** 行に敷く面の切れ端（GuiDesign.md 2.7.5「バックログ」）。行ごとに求め、並べると段ごとの1枚の面に見える */
export interface TraySlice {
  /** この行で、いちばん深い段（`depth`）の面が始まる（親の直後の行）。面の上端を親のカードの裏へ伸ばす */
  opens: boolean
  /** この行の下で閉じる段の数。次の行の段が浅いほど多い。閉じる段ごとに行の下へ余白を足し、角を丸める */
  closes: number
}

/**
 * 1列に並べた行（`orderRows` の結果）から、行ごとの面の切れ端を求める。
 * 子は親の直後に並ぶので、段は1つずつしか深くならない。並びの最後の行は、開いている段をすべて閉じる。
 */
export function traySlices(rows: readonly Pick<OrderedRow, 'depth'>[]): TraySlice[] {
  return rows.map((row, i) => {
    const prev = i > 0 ? rows[i - 1]!.depth : 0
    const next = i + 1 < rows.length ? rows[i + 1]!.depth : 0
    return { opens: row.depth > 0 && prev < row.depth, closes: Math.max(0, row.depth - next) }
  })
}

/**
 * 兄弟の並び（`siblings`）の `from` 番目を `to` 番目へ動かすときの `move` の本文（9.4）。
 * 動かない（同じ位置）なら `null`。**動かした先の直前の兄弟の後ろ**、先頭なら直後の兄弟の前に置く。
 */
export function moveBody(siblings: readonly Pick<Ticket, 'seq'>[], from: number, to: number): MoveTicketRequest | null {
  if (from === to || from < 0 || to < 0 || from >= siblings.length || to >= siblings.length) return null
  const rest = siblings.filter((_, i) => i !== from)
  if (to === 0) return { before_seq: rest[0]!.seq }
  return { after_seq: rest[to - 1]!.seq }
}

/**
 * 兄弟の並びの中で、指の位置から落とす先の番号を決める。
 * **自分以外のカードのうち、中点が指より上にあるものの数**が、動かした後の自分の位置になる。
 */
export function dropIndex(midpoints: readonly number[], from: number, y: number): number {
  let to = 0
  for (let i = 0; i < midpoints.length; i++) {
    if (i !== from && midpoints[i]! < y) to++
  }
  return to
}

/** ドラッグ中に一覧を送り始める、スクロールの枠の上下の端からの距離（px） */
export const EDGE_ZONE_PX = 56
/** 端に寄せたときの1コマあたりの送り（px）。端の奥へ寄せるほど速い */
export const EDGE_MAX_STEP_PX = 14

/**
 * ドラッグ中に、指が枠（`top`〜`bottom`）の端に寄ったら一覧を送る量（1コマあたり。上は負）。
 * 画面に入りきらない兄弟の間へも動かせるようにする（スマホの横持ちでは一覧が数件しか見えない）。
 */
export function edgeScrollStep(y: number, top: number, bottom: number): number {
  if (y < top + EDGE_ZONE_PX) return -Math.ceil(EDGE_MAX_STEP_PX * Math.min(1, (top + EDGE_ZONE_PX - y) / EDGE_ZONE_PX))
  if (y > bottom - EDGE_ZONE_PX) return Math.ceil(EDGE_MAX_STEP_PX * Math.min(1, (y - (bottom - EDGE_ZONE_PX)) / EDGE_ZONE_PX))
  return 0
}
