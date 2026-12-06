/**
 * モバイル表示のバックログの判定（src/lib/mobileBacklog.ts）の単体テスト。
 * 走らせ方：`cd client && npm run test:unit`（Node の `node --test`。依存を足さない。Testing.md 6.2）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { Ticket } from '../../src/api/tickets.ts'
import { dropIndex, EDGE_MAX_STEP_PX, EDGE_ZONE_PX, edgeScrollStep, isOnStage, matchesText, moveBody, orderRows, traySlices } from '../../src/lib/mobileBacklog.ts'

function ticket(seq: number, over: Partial<Ticket> = {}): Ticket {
  return {
    id: `T${seq}`,
    seq,
    type: 'task',
    title: `題名${seq}`,
    status: { key: 'todo', name: '未着手', category: 'todo' },
    priority: null,
    assignee: null,
    reporter: null,
    working_agent: null,
    parent_seq: null,
    has_children: false,
    sort_key: `0|${String(seq).padStart(4, '0')}:`,
    staged_at: null,
    on_stage: false,
    tags: [],
    sprint: null,
    estimate_point: null,
    estimate_hours: null,
    actual_hours: null,
    actual_point: null,
    actual_point_version: null,
    start_at: null,
    due_at: null,
    all_day: true,
    no_overlap: false,
    start_pinned: false,
    due_pinned: false,
    closed_at: null,
    version: 1,
    created_at: 0,
    updated_at: 0,
    ...over,
  } as Ticket
}

describe('isOnStage（どちらの段に出るか）', () => {
  it('上げた行はオンステージ', () => {
    assert.equal(isOnStage(ticket(1, { staged_at: 1 })), true)
  })
  it('親が上がった配下は staged_at が無くても on_stage でオンステージ', () => {
    assert.equal(isOnStage(ticket(2, { on_stage: true })), true)
  })
  it('どちらも無ければバックログ', () => {
    assert.equal(isOnStage(ticket(3)), false)
  })
})

describe('matchesText（一覧を絞り込む入力欄）', () => {
  const t = ticket(42, {
    title: 'ガントの帯を描く',
    tags: [{ id: 'g1', name: 'GUI', color: null } as Ticket['tags'][number]],
    assignee: { id: 'a1', kind: 'user', display_name: '田中 太郎' },
  })
  it('空なら全件', () => assert.equal(matchesText(t, 'pb', '  '), true))
  it('題名の一部（多バイト）', () => assert.equal(matchesText(t, 'pb', '帯を'), true))
  it('番号は 42 / #42 / pb-42 のどれでも当たる', () => {
    assert.equal(matchesText(t, 'pb', '42'), true)
    assert.equal(matchesText(t, 'pb', '#42'), true)
    assert.equal(matchesText(t, 'pb', 'PB-42'), true)
  })
  it('タグと担当（大文字小文字を区別しない）', () => {
    assert.equal(matchesText(t, 'pb', 'gui'), true)
    assert.equal(matchesText(t, 'pb', '田中'), true)
  })
  it('空白で区切った語はすべて含むものだけ', () => {
    assert.equal(matchesText(t, 'pb', 'ガント 田中'), true)
    assert.equal(matchesText(t, 'pb', 'ガント 鈴木'), false)
  })
})

describe('orderRows（並び順で、親の直後に子を置く）', () => {
  it('sort_key の順に並べ、子は親の直後に字下げして置く', () => {
    const rows = orderRows([
      ticket(3, { sort_key: '0|c:' }),
      ticket(11, { sort_key: '0|b:', parent_seq: 1 }),
      ticket(1, { sort_key: '0|a:' }),
      ticket(10, { sort_key: '0|a:', parent_seq: 1 }),
    ])
    assert.deepEqual(rows.map((r) => [r.ticket.seq, r.depth, r.parentKey]), [
      [1, 0, null],
      [10, 1, 1],
      [11, 1, 1],
      [3, 0, null],
    ])
  })
  it('親が一覧に居ない行（エピック配下など）は根として並ぶ', () => {
    const rows = orderRows([ticket(5, { parent_seq: 99 })])
    assert.deepEqual(rows.map((r) => [r.ticket.seq, r.depth, r.parentKey]), [[5, 0, null]])
  })
  it('親子の輪があっても行を落とさない', () => {
    const rows = orderRows([ticket(1, { parent_seq: 2 }), ticket(2, { parent_seq: 1 })])
    assert.equal(rows.length, 2)
  })
})

describe('moveBody（兄弟の中で動かすときの move の本文）', () => {
  const sib = [{ seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 4 }]
  it('動かないなら null', () => assert.equal(moveBody(sib, 2, 2), null))
  it('先頭へは、元の先頭の前', () => assert.deepEqual(moveBody(sib, 2, 0), { before_seq: 1 }))
  it('下へは、動かした先の直前の兄弟の後ろ', () => assert.deepEqual(moveBody(sib, 0, 2), { after_seq: 3 }))
  it('末尾へ', () => assert.deepEqual(moveBody(sib, 0, 3), { after_seq: 4 }))
  it('上へ', () => assert.deepEqual(moveBody(sib, 3, 1), { after_seq: 1 }))
  it('範囲の外は null', () => assert.equal(moveBody(sib, 0, 4), null))
})

describe('dropIndex（指の位置から落とす先を決める）', () => {
  const mids = [50, 150, 250, 350]
  it('動かしていなければ元の位置', () => assert.equal(dropIndex(mids, 1, 150), 1))
  it('下のカードの中点を越えたら1つ下', () => assert.equal(dropIndex(mids, 1, 260), 2))
  it('一番下まで', () => assert.equal(dropIndex(mids, 0, 999), 3))
  it('上のカードの中点を越えたら1つ上', () => assert.equal(dropIndex(mids, 2, 140), 1))
  it('一番上まで', () => assert.equal(dropIndex(mids, 3, -10), 0))
})

describe('edgeScrollStep（ドラッグ中に端へ寄せたら一覧を送る）', () => {
  it('端から離れていれば送らない', () => assert.equal(edgeScrollStep(300, 100, 500), 0))
  it('下の端に寄せると下へ送る。奥ほど速く、上限で止まる', () => {
    const near = edgeScrollStep(500 - EDGE_ZONE_PX + 5, 100, 500)
    const far = edgeScrollStep(499, 100, 500)
    assert.ok(near > 0 && near < far)
    assert.equal(edgeScrollStep(900, 100, 500), EDGE_MAX_STEP_PX)
  })
  it('上の端に寄せると上へ送る', () => assert.ok(edgeScrollStep(110, 100, 500) < 0))
})

describe('traySlices（子孫をまとめる面の切れ端。GuiDesign.md 2.7.5）', () => {
  const d = (...depths: number[]) => traySlices(depths.map((depth) => ({ depth })))

  it('親子の無い並びには面を出さない', () => {
    assert.deepEqual(d(0, 0, 0), [
      { opens: false, closes: 0 },
      { opens: false, closes: 0 },
      { opens: false, closes: 0 },
    ])
  })

  it('最初の子で面が開き、最後の子の下で閉じる。次の根の行は面を持たない', () => {
    assert.deepEqual(d(0, 1, 1, 0), [
      { opens: false, closes: 0 },
      { opens: true, closes: 0 },
      { opens: false, closes: 1 },
      { opens: false, closes: 0 },
    ])
  })

  it('最後の子が孫を持つと、最後の孫の下で2段が同時に閉じる（下端が階段状に重なる）', () => {
    // 親 → 子 → 子 → 孫 → 孫 → 次の根
    assert.deepEqual(d(0, 1, 1, 2, 2, 0).map((s) => s.closes), [0, 0, 0, 0, 2, 0])
    assert.deepEqual(d(0, 1, 1, 2, 2, 0).map((s) => s.opens), [false, true, false, true, false, false])
  })

  it('孫の面が閉じたあと子の面に戻る行は、新たに面を開かない', () => {
    // 親 → 子 → 孫 → 子
    assert.deepEqual(d(0, 1, 2, 1), [
      { opens: false, closes: 0 },
      { opens: true, closes: 0 },
      { opens: true, closes: 1 },
      { opens: false, closes: 1 },
    ])
  })

  it('並びの最後の行は、開いている段をすべて閉じる', () => {
    assert.deepEqual(d(0, 1, 2, 3).map((s) => s.closes), [0, 0, 0, 3])
  })

  it('3段で打ち切った行（orderRows の MAX_DEPTH）は、同じ段の続きとして扱う', () => {
    // ひ孫の子も depth 3 に丸められて並ぶ。新たに面を開かない
    const rows = orderRows([
      ticket(1), ticket(2, { parent_seq: 1 }), ticket(3, { parent_seq: 2 }), ticket(4, { parent_seq: 3 }), ticket(5, { parent_seq: 4 }),
    ])
    assert.deepEqual(rows.map((r) => r.depth), [0, 1, 2, 3, 3])
    assert.deepEqual(traySlices(rows).map((s) => s.opens), [false, true, true, true, false])
    assert.deepEqual(traySlices(rows).map((s) => s.closes), [0, 0, 0, 0, 3])
  })
})
