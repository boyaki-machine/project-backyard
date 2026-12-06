import { computed, ref } from 'vue'
import type { Ref } from 'vue'

import type { ApiError } from '../api/client'
import * as ticketsApi from '../api/tickets'
import type { MoveTicketRequest, SortOrder, Ticket, TicketSort } from '../api/tickets'
import type { Row, Section } from '../lib/backlogRows'
import { zoneOf, type DropZone } from '../lib/dnd'
import { groupsOf } from '../lib/ticketGroups'
import type { GroupAxis, GroupVocabulary } from '../lib/ticketGroups'
import { uiText } from '../locales/ui'

/** ドラッグが画面から借りるもの。一覧・結果の欄・書き込み中の印は画面と共有する */
export interface BacklogDragDeps {
  projectKey: Readonly<Ref<string>>
  canEdit: Readonly<Ref<boolean>>
  searching: Readonly<Ref<boolean>>
  sort: Readonly<Ref<TicketSort>>
  order: Readonly<Ref<SortOrder>>
  group: Readonly<Ref<GroupAxis>>
  groupVocabulary: Readonly<Ref<GroupVocabulary>>
  tickets: Ref<Ticket[]>
  sections: Readonly<Ref<Section[]>>
  busy: Ref<boolean>
  /** 操作の結果（`role="status"`） */
  result: Ref<string>
  /** 行を動かす操作の失敗（`role="alert"`） */
  moveError: Ref<string>
  loadTickets: () => Promise<void>
  toApiError: (e: unknown) => ApiError
  shownInStage: (t: Ticket) => boolean
  isStageable: (t: Ticket) => boolean
  fullId: (t: Ticket) => string
}

/**
 * バックログの並べ替えと段の行き来（ドラッグ。`GuiDesign.md` 5.4、`ApiDesign.md` 9.4）。
 * `BacklogPage` から切り出した（pb-430）。
 *
 * 落とせる相手の判定・目印・送る要求の組み立てを持つ。**一覧（`tickets`）は画面と共有し**、
 * 先に動かした並びを失敗したら戻す。
 */
export function useBacklogDrag(deps: BacklogDragDeps) {
  const {
    projectKey, canEdit, searching, sort, order, group, groupVocabulary, tickets, sections,
    busy, result, moveError, loadTickets, toApiError, shownInStage, isStageable, fullId,
  } = deps

  /**
   * 掴めるのは**ソートが `sort_key` の昇順のとき**だけである（5.4）。
   * 他の並びでは、画面上の位置と `after_seq` の意味が一致しない。
   *
   * **縮小中も掴める**（5.4「掴みしろ」）。以前は `!shrunk` を
   * 条件に持っていたが、**詳細を開いたまま消化順を組み替える**のは実際に起きる
   * 作業で、そのたびに全幅へ戻すことになっていた。
   */
  const canReorder = computed(
    () => !searching.value && canEdit.value && sort.value === 'sort_key' && order.value === 'asc',
  )

  /**
   * 掴みしろを行そのものに置くか（5.4「掴みしろ」）。
   *
   * **全幅でも縮小中でも行全体を掴む**。
   * かつては縮小中だけがこの形だった——450px では `⠿` の列を持てないためで、
   * **全幅では `⠿` の28px だけが掴みしろ**だった。実運用では**幅の広いほうが
   * 狙いにくい**と分かった。行が長いほど `⠿` は遠く、並べ替えのたびに左端まで
   * ポインタを運ぶことになる。
   *
   * **`⠿` の列は残す**（全幅のとき）。ヘッダが「`sort_key` へ戻す」ボタンを
   * 兼ねており（5.4）、列ごと落とすとその導線が失われる。**掴める範囲が
   * 広がるだけである。**
   */
  const grabWholeRow = canReorder

  /**
   * ポインタが**操作を持つセル**（状態・担当）の上にあるか（5.4「掴みしろ」）。
   *
   * **`draggable="false"` を子孫に置いても親のドラッグは止まらない**（実測）。
   * `dragstart` はドラッグ元——つまり `draggable` な `<tr>`——で
   * 発火するので、`<td>` に `@dragstart.stop.prevent` を書いても**イベントの経路に
   * 入らず一度も呼ばれない**。属性 `draggable="false"` も、Chrome は上位の
   * `draggable="true"` まで遡るため効かない。
   *
   * **そこで、ポインタがそのセルに入っている間だけ行を掴めなくする。** 掴めるのは
   * ポインタが載っている場所だけなので、値は1つで足りる。
   *
   * **要素を差し込むわけではない**ので、`dragstart` の直後に位置がずれて Chrome が
   * ドラッグを取り消す問題（5.4「掴んだ瞬間に要素を差し込まない」）には当たらない。
   */
  const overActionCell = ref(false)

  /**
   * 掴んでいる行。
   *
   * **この値をきっかけに要素を差し込んではいけない。** `dragstart` の直後に
   * 掴んだ行の位置がずれると、**Chrome はドラッグを取り消す**（`dragstart` の
   * 1ms 後に `dragend` が来る）。手順16d-b では「〜の末尾へ」の帯を掴んだ瞬間に
   * 出しており、オンステージ側の帯がバックログ表の上に入るため、
   * **バックログの行だけ一度もドラッグできなかった。**
   * 見た目だけを変える（`opacity` など）のは安全である。
   */
  const draggingSeq = ref<number | null>(null)

  /**
   * 落ちる位置の目印（5.4「ドロップ先の見せ方」）。
   *
   * `seq` が行の上、`null` が段そのもの（見出し＝先頭／末尾の帯＝末尾）。
   * **掴んでいる間だけ値を持ち、落とせない相手の上では `null` に戻す**——
   * 線が残っていると、落ちない場所に落ちるように見える。
   */
  type DropSide = DropZone | 'first' | 'last'

  const dropHint = ref<{ key: string; seq: number | null; side: DropSide } | null>(null)

  function endDrag(): void {
    draggingSeq.value = null
    dropHint.value = null
  }

  /** 表示中の行を `seq` から引く。**表示上の親**の判定に要る */
  const rowIndex = computed(() => {
    const m = new Map<number, Row>()
    for (const section of sections.value) {
      for (const row of section.rows) if (!m.has(row.ticket.seq)) m.set(row.ticket.seq, row)
    }
    return m
  })

  /**
   * 行の上へ落としてよいか（5.4「並べ替えられる相手」）。
   *
   * | 場面 | 落とせる相手 |
   * |---|---|
   * | 同じ段のオンステージ | どの行でもよい（全行が表示上の根である） |
   * | 同じ段のバックログ | **同じ「表示上の親」を持つ行**——根どうしは自由、インデントされた行は兄弟だけ |
   * | 段をまたぐ | **段に置ける行**だけ、かつ着地先は移動先の段の**根** |
   * | グループ化中 | **同じセクション内の行** |
   *
   * **`parent_seq` で比べない。** エピックを行として出さないので、エピック配下の
   * チケットは `parent_seq` を持ったまま根として並ぶ。`parent_seq` で比べると
   * 画面上で同じ深さに見える行どうしが入れ替えられなくなる。
   * **表示が動かないのはインデントされた行だけ**で、
   * 根は `sort_key` の順に並ぶので `move` の結果がそのまま出る。
   */
  function canDropOn(sourceSeq: number | null, row: Row, section: Section): boolean {
    if (sourceSeq === null || sourceSeq === row.ticket.seq) return false
    const sourceRow = rowIndex.value.get(sourceSeq)
    if (sourceRow === undefined) return false
    const source = sourceRow.ticket

    if (section.stage !== undefined) {
      // **インデントされた行を根の並びへ落とすとルートになる**（5.4）。
      // 親を外すことと位置決めが `move` 1本で決まるので、線を出してよい。
      // **兄弟の中での並べ替えは従来どおり**——同じ親を持つ行の上下へは、
      // 親を触らずに落とせる。
      if (sourceRow.parentKey !== null) {
        if (row.parentKey === null) return canUnparentInto(section)
        return sourceRow.parentKey === row.parentKey && shownInStage(source) === section.stage
      }
      // **同じ段の中なら、表示上の親が同じ行どうし**（オンステージ段にも
      // インデントされた行が出るようになったので、根だけとは限らない）
      if (shownInStage(source) === section.stage) {
        return sourceRow.parentKey === row.parentKey
      }
      return isStageable(source) && row.parentKey === null
    }
    return groupsOf(source, group.value, groupVocabulary.value).some((s) => s.key === section.key)
  }

  /**
   * 段をまたいで、**開いている部分木の子の行**の上下へ落とした先（5.4「ドロップ先の見せ方」）。
   *
   * 移動先の段で落とせるのは根の並びだけなので、子の行を指したときは**その部分木の根の
   * 直後**へ読み替える。線は**部分木の最終行の下端**に出す——根の直後へ入った行は
   * 部分木の下に並ぶので、子の行のどこを指しても線と着地が一致する。
   *
   * 当てはまらなければ `null`（通常の判定に任せる）。
   */
  function crossStageTarget(
    sourceSeq: number | null, row: Row, section: Section,
  ): { anchor: Row; hint: Row } | null {
    if (sourceSeq === null || section.stage === undefined || row.parentKey === null) return null
    const sourceRow = rowIndex.value.get(sourceSeq)
    if (sourceRow === undefined || sourceRow.parentKey !== null) return null
    if (shownInStage(sourceRow.ticket) === section.stage || !isStageable(sourceRow.ticket)) return null

    const at = section.rows.findIndex((r) => r.ticket.seq === row.ticket.seq)
    if (at < 0) return null
    let rootAt = at
    while (rootAt > 0 && section.rows[rootAt]!.depth > 0) rootAt--
    let lastAt = at
    while (lastAt + 1 < section.rows.length && section.rows[lastAt + 1]!.depth > 0) lastAt++
    const anchor = section.rows[rootAt]!
    if (anchor.parentKey !== null || anchor.ticket.seq === sourceSeq) return null
    return { anchor, hint: section.rows[lastAt]! }
  }

  /**
   * 段そのもの（見出し＝先頭、空の枠＝末尾）へ落としてよいか。
   *
   * 空の段には基準にできる行が無いので、この落とし場所が無いと最初の1件を
   * 上げられない（`ApiDesign.md` 9.4.1 が `position` を段の中で解釈する理由）。
   *
   * **表示上の根と、インデントされた行とで意味が違う**（5.4「ドロップ先の見せ方」）。
   *
   * | 掴んでいる行 | 落としたときに起きること |
   * |---|---|
   * | 表示上の根 | その段の先頭／末尾へ動く（`move`）。段をまたいでもよい |
   * | インデントされた行 | **その段のルートになる**（`move` で `parent_seq: null` と段・位置を同時に指定） |
   *
   * **インデントされた行に `position` を送らない。** その行は親の下で兄弟の端へ
   * 動くだけで、「その段の先頭／末尾へ」という表示と食い違う。**ルート化は
   * 位置を約束しない別の操作**なので、目印も線ではなく枠で出す。
   */
  function canDropOnSection(sourceSeq: number | null, section: Section): boolean {
    if (sourceSeq === null || section.stage === undefined) return false
    const sourceRow = rowIndex.value.get(sourceSeq)
    if (sourceRow === undefined) return false
    if (sourceRow.parentKey !== null) return canUnparentInto(section)
    if (shownInStage(sourceRow.ticket) === section.stage) return true
    return isStageable(sourceRow.ticket)
  }

  /**
   * インデントされた行をこの段へ落として**ルートにできる**か（5.4）。
   *
   * サーバは `parent_seq: null` と `staged` を同時に受け取る（9.4.2）。
   * 表示中の段なら、子をその段の根にできる。
   */
  function canUnparentInto(section: Section): boolean {
    return section.stage !== undefined
  }

  /**
   * その行の**子にして**よいか（5.4「ドロップ先の見せ方」）。
   *
   * **サーバが弾く条件を、そのまま画面の規則にする**——落とせない相手の上では
   * 面を出さず、カーソルを禁止の形にする。
   *
   * | 落とせない相手 | 根拠 |
   * |---|---|
   * | 自分自身と自分の子孫 | `parent_cycle`（`ApiDesign.md` 9.5.2） |
   * | オンステージの行を、バックログ段の行の子にする | `not_stageable`（9.5.2 / 9.4.1） |
   * | いま親である行 | 送っても何も変わらない |
   *
   * **段をまたいでもよい。** バックログの行をオンステージの行の子にすると、
   * その行は親と一緒に運ばれてオンステージ段に出る（5.4「配下の行き先」）。
   */
  function canDropInto(sourceSeq: number | null, row: Row): boolean {
    if (sourceSeq === null || sourceSeq === row.ticket.seq) return false
    const sourceRow = rowIndex.value.get(sourceSeq)
    if (sourceRow === undefined) return false
    const source = sourceRow.ticket
    if (source.parent_seq === row.ticket.seq) return false
    // **オンステージの行は、バックログ段の行の子になれない。** 配下は親と一緒に
    // 運ばれるので、子を個別に段へ置く操作は意味を持たない（9.4.1）。
    // **オンステージ段の行の子にはできる**——サーバが段から降ろし、行は段に出たまま
    // 新しい親の下へ移る（9.5.2。pb-478）
    if (source.staged_at !== null && row.ticket.type !== 'epic' && !shownInStage(row.ticket)) return false
    return !isDescendant(row.ticket.seq, sourceSeq)
  }

  /**
   * `seq` が `ancestorSeq` の子孫か。**自分の子孫を親にすると輪になる**
   * （`parent_cycle`。9.5.2）。サーバもアプリ層で検出するが、ここで見るのは
   * ドラッグ中にその部分木をドロップ不可として見せるためである。
   */
  function isDescendant(seq: number, ancestorSeq: number): boolean {
    const bySeq = new Map(tickets.value.map((t) => [t.seq, t]))
    let cur = bySeq.get(seq)
    const seen = new Set<number>()
    while (cur?.parent_seq != null && !seen.has(cur.seq)) {
      if (cur.parent_seq === ancestorSeq) return true
      seen.add(cur.seq)
      cur = bySeq.get(cur.parent_seq)
    }
    return false
  }

  /**
   * 受け取れる相手の上でだけ `preventDefault()` する。
   *
   * HTML の D&D は「既定の動作を止めた要素」だけがドロップ先になる規約なので、
   * これで**落とせない行の上ではカーソルが禁止の形になる**。すべて受け取って
   * から弾くと、落とせるように見えて何も起きない。
   */
  function onDragOverRow(e: DragEvent, row: Row, section: Section): void {
    // **バックログは3分割**（`lib/dnd.ts`）——上下 1/4 が兄弟（`sort_key`）、
    // 中央 1/2 が子（`parent_seq`）で、**1回のドロップで2軸のどちらを動かすかを
    // 決める**。半分で割る形では兄弟しか表せない
    const side = zoneOf(e, { inside: true })
    const cross = side === 'inside' ? null : crossStageTarget(draggingSeq.value, row, section)
    if (cross !== null) {
      e.preventDefault()
      dropHint.value = { key: section.key, seq: cross.hint.ticket.seq, side: 'after' }
      return
    }
    const ok =
      side === 'inside'
        ? canDropInto(draggingSeq.value, row)
        : canDropOn(draggingSeq.value, row, section)
    if (!ok) {
      dropHint.value = null
      return
    }
    e.preventDefault()
    dropHint.value = { key: section.key, seq: row.ticket.seq, side }
  }

  function onDragOverSection(e: DragEvent, section: Section, side: 'first' | 'last'): void {
    if (!canDropOnSection(draggingSeq.value, section)) {
      dropHint.value = null
      return
    }
    e.preventDefault()
    dropHint.value = { key: section.key, seq: null, side }
  }

  /** 目印を出すか。`dropHint` は1つしか持たないので、線も同時に1本しか出ない */
  function hintsRow(row: Row, section: Section, side: 'before' | 'after' | 'inside'): boolean {
    const h = dropHint.value
    return h !== null && h.key === section.key && h.seq === row.ticket.seq && h.side === side
  }

  function hintsSection(section: Section, side: 'first' | 'last'): boolean {
    const h = dropHint.value
    return h !== null && h.key === section.key && h.seq === null && h.side === side
  }


  function moveMessage(t: Ticket, stagedChange: boolean | undefined, unparented: boolean): string {
    const id = `${fullId(t)}「${t.title}」`
    // **ルート化を先に言う。** 同じ操作で段も動きうるが、利用者が意図したのは
    // 親を外すことである（5.4）
    if (unparented) return uiText("✓ {value0}をルートにしました", { value0: id })
    if (stagedChange === true) return uiText("✓ {value0}をオンステージへ上げました", { value0: id })
    if (stagedChange === false) return uiText("✓ {value0}をバックログへ戻しました", { value0: id })
    return uiText("✓ {value0}の並び順を変更しました", { value0: id })
  }

  /**
   * `move` を送って結果を反映する。
   *
   * **`optimistic` を渡したときだけ画面を先に動かす**（タグの並べ替え、5.9.4 と
   * 同じ形）。段の末尾へ置く操作は手元で正しい位置を作れない——`position` は
   * 段の中で解釈される（9.4.1）のに `sort_key` は二段で1本だからで、
   * その場合は取り直して合わせる。
   *
   * `rebalanced` が返ったときも取り直す——プロジェクト全体の `sort_key` が
   * 振り直されており、手元の値がすべて古くなっているためである（9.4）。
   */
  async function runMove(
    source: Ticket,
    body: MoveTicketRequest,
    optimistic: Ticket[] | null,
    stagedChange: boolean | undefined,
    unparented = false,
  ): Promise<void> {
    const before = tickets.value
    if (optimistic !== null) tickets.value = optimistic

    busy.value = true
    result.value = ''
    moveError.value = ''
    try {
      const res = await ticketsApi.moveTicket(projectKey.value, source.seq, body)
      if (res.rebalanced || optimistic === null) {
        await loadTickets()
      } else {
        tickets.value = tickets.value.map((t) =>
          t.seq === res.seq
            ? {
                ...t,
                sort_key: res.sort_key,
                staged_at: res.staged_at,
                // **段を動かしたときだけ書き換える。** 同じ段の中で並べた子は
                // `staged_at` が `NULL` のままオンステージに居る（9.4.1）
                on_stage: stagedChange ?? t.on_stage,
                version: res.version,
              }
            : t,
        )
      }
      result.value = moveMessage(source, stagedChange, unparented)
    } catch (e) {
      tickets.value = before
      // サーバの並びへ戻してから、戻った一覧と一緒に理由を出す
      const failure = toApiError(e).message
      await loadTickets()
      moveError.value = failure
    } finally {
      busy.value = false
    }
  }

  /**
   * 段が変わるか。変わらないときは `undefined`（`move` に `staged` を送らない）。
   *
   * **`staged_at` ではなく「いま出ている段」で比べる**。配下の行は
   * `staged_at` が `NULL` のままオンステージ段に居るので、`staged_at` で比べると
   * **同じ段の中で動かしただけなのに `staged: true` を送り**、親を持つ行なので
   * 422 `not_stageable` になる（9.4.1）。
   */
  function stageChangeOf(source: Ticket, section: Section): boolean | undefined {
    if (section.stage === undefined) return undefined
    return shownInStage(source) === section.stage ? undefined : section.stage
  }

  /** 段の見た目を先に変えるための行。正しい値はサーバ応答で上書きする */
  function optimisticRow(source: Ticket, stagedChange: boolean | undefined): Ticket {
    if (stagedChange === undefined) return source
    return { ...source, staged_at: stagedChange ? Date.now() : null, on_stage: stagedChange }
  }

  /**
   * その行の子にする（5.4「ドロップ先の見せ方」の中央 1/2）。
   *
   * **送るのは `PATCH` の `parent_seq` だけで、`move` は呼ばない。**
   * 新しい親の下での位置は、続けて並べ替えれば決められる。2本続けて送ると
   * **片方だけ成功した状態**が残りうる。
   *
   * **取り直す。** 親子が変わると木の組み方が変わり、`has_children` も動く。
   * 手元で組み替えるより、サーバの答えを1回もらうほうが確かである。
   */
  async function dropInto(source: Ticket, parent: Ticket): Promise<void> {
    busy.value = true
    result.value = ''
    moveError.value = ''
    try {
      await ticketsApi.updateTicket(projectKey.value, source.seq, source.version, {
        parent_seq: parent.seq,
      })
      await loadTickets()
      result.value = uiText("✓ {value0}「{value1}」を {value2}「{value3}」の子にしました", { value0: fullId(source), value1: source.title, value2: fullId(parent), value3: parent.title })
    } catch (err) {
      const failure = toApiError(err).message
      await loadTickets()
      moveError.value = failure
    } finally {
      busy.value = false
    }
  }

  /**
   * 行の上へ落とす。**ポインタが指した位置がそのまま行き先になる**
   * （5.4「ドロップ先の見せ方」）——上 1/4 と下 1/4 が兄弟、**中央 1/2 が子**。
   * 出した目印と着地を一致させるためで、掴んだ行がどこから来たかには依らない。
   *
   * 段をまたぐときも同じ規則で決める。`sort_key` は二段で1本なので（9.4）、
   * どちらの段の行を基準にしても位置は一意に定まる。
   */
  async function dropOnRow(e: DragEvent, row: Row, section: Section): Promise<void> {
    // **掴んでいた seq を先に控える。** `draggingSeq` を消してから判定に渡すと、
    // 判定側が null を見て必ず false になる（ドロップが一切効かなくなる）。
    const seq = draggingSeq.value
    let side = zoneOf(e, { inside: true })
    endDrag()

    // 段をまたいで部分木の子の行へ落としたら、その根の直後へ読み替える（5.4）
    const cross = side === 'inside' ? null : crossStageTarget(seq, row, section)
    if (cross !== null) {
      row = cross.anchor
      side = 'after'
    }

    if (side === 'inside') {
      if (!canDropInto(seq, row)) return
      const source = tickets.value.find((t) => t.seq === seq)
      if (source === undefined) return
      await dropInto(source, row.ticket)
      return
    }

    if (!canDropOn(seq, row, section)) return

    const from = tickets.value.findIndex((t) => t.seq === seq)
    if (from < 0) return
    const source = tickets.value[from]!
    const unparenting = rowIndex.value.get(seq!)?.parentKey != null && row.parentKey === null
    // 子の `staged_at` は親の段に居ても NULL になりうる。親を外す場合は
    // 表示上の段を必ず明示し、着地先と実際の段を一致させる。
    const stagedChange = unparenting ? section.stage : stageChangeOf(source, section)

    // **インデントされた行を根の並びへ落としたらルートにする**（5.4）。
    // **親と位置を `move` 1本で送る**（`ApiDesign.md` 9.4.2）——2本に分けると
    // 「ルートにはなったが位置は元のまま」が残りうる。
    const body: MoveTicketRequest =
      side === 'before' ? { before_seq: row.ticket.seq } : { after_seq: row.ticket.seq }
    if (stagedChange !== undefined) body.staged = stagedChange
    if (unparenting) body.parent_seq = null

    // **掴んだ行を抜いてから相手の位置を数え直す。** 抜く前の添字で挿入すると、
    // 下へ動かしたときだけ1つ手前に入る。
    const next = [...tickets.value]
    next.splice(from, 1)
    const to = next.findIndex((t) => t.seq === row.ticket.seq)
    if (to < 0) return
    const insertAt = side === 'before' ? to : to + 1

    // 位置も段も親も変わらないなら送らない。**`version` を無駄に上げない**
    // （`If-Match` を使う画面が 409 になる。9.4）
    if (insertAt === from && stagedChange === undefined && !unparenting) return

    // **ルート化するときは手元で並べ替えない。** 親子が変わると木の組み方と
    // インデントが動き、`has_children` も動く。**手元で組み替えるより、
    // サーバの答えを1回もらうほうが確かである**（`dropInto` と同じ判断）。
    if (unparenting) {
      await runMove(source, body, null, stagedChange, true)
      return
    }

    next.splice(insertAt, 0, optimisticRow(source, stagedChange))
    await runMove(source, body, next, stagedChange)
  }

  /**
   * 段そのものへ落とす（5.4「ドロップ先の見せ方」）。
   *
   * **見出し＝その段の先頭、末尾の帯＝その段の末尾。** 見出しは段の上端にあるので、
   * ここへ落として末尾へ飛ぶと、見えている場所と着地が食い違う。
   */
  async function dropOnSection(section: Section, position: 'first' | 'last'): Promise<void> {
    const seq = draggingSeq.value
    const sourceIsChild = seq !== null && rowIndex.value.get(seq)?.parentKey !== null
    endDrag()
    if (!canDropOnSection(seq, section)) return

    const source = rowIndex.value.get(seq!)?.ticket
    if (source === undefined || section.stage === undefined) return

    const stagedChange = sourceIsChild ? section.stage : stageChangeOf(source, section)
    const body: MoveTicketRequest = { position }
    if (stagedChange !== undefined) body.staged = stagedChange
    // **インデントされた行はルートにして、その段の先頭／末尾へ置く**（5.4）。
    // 親と位置が `move` 1本で決まるので、見出しの線と着地が一致する。
    if (sourceIsChild) body.parent_seq = null

    // 段の中の先頭・末尾は手元で正しい位置を作れない——`position` は段の中で
    // 解釈される（9.4.1）のに `sort_key` は二段で1本だからで、取り直して合わせる。
    await runMove(source, body, null, stagedChange, sourceIsChild)
  }

  return {
    canReorder,
    grabWholeRow,
    overActionCell,
    draggingSeq,
    endDrag,
    onDragOverRow,
    onDragOverSection,
    hintsRow,
    hintsSection,
    dropOnRow,
    dropOnSection,
  }
}
