/**
 * モバイル表示のチケット詳細の判定（src/lib/mobileTicket.ts）の単体テスト。
 * 走らせ方：`cd client && npm run test:unit`（Node の `node --test`。Testing.md 6.2）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { TicketTransitionOption } from '../../src/api/tickets.ts'
import { canSendComment, dodProgress, editorPatch, nextTransition } from '../../src/lib/mobileTicket.ts'

function opt(key: string, category: TicketTransitionOption['category'], allowed = true): TicketTransitionOption {
  return { key, name: key, category, allowed, reason: allowed ? null : 'だめ' } as TicketTransitionOption
}

describe('nextTransition', () => {
  it('未着手からは進行中を選ぶ（レビュー中より近い）', () => {
    const r = nextTransition('todo', [opt('review', 'review'), opt('doing', 'in_progress')])
    assert.equal(r?.key, 'doing')
  })

  it('進行中からはレビュー中を選ぶ', () => {
    assert.equal(nextTransition('in_progress', [opt('todo', 'todo'), opt('review', 'review'), opt('done', 'done')])?.key, 'review')
  })

  it('完了へは出さない（レビュー中から先が完了しか無ければ null）', () => {
    assert.equal(nextTransition('review', [opt('done', 'done'), opt('doing', 'in_progress')]), null)
  })

  it('許されない遷移は選ばず、次に近いものへ', () => {
    assert.equal(nextTransition('todo', [opt('doing', 'in_progress', false), opt('review', 'review')])?.key, 'review')
  })

  it('戻る向きだけなら null', () => {
    assert.equal(nextTransition('in_progress', [opt('todo', 'todo')]), null)
  })

  it('同じ近さが複数あれば、サーバの順の先頭', () => {
    assert.equal(nextTransition('todo', [opt('a', 'in_progress'), opt('b', 'in_progress')])?.key, 'a')
  })

  it('候補を読み込む前（null）は null', () => {
    assert.equal(nextTransition('todo', null), null)
  })
})

describe('dodProgress', () => {
  it('満たした数/全数', () => {
    assert.equal(dodProgress([{ is_satisfied: true }, { is_satisfied: false }, { is_satisfied: true }]), '2/3')
    assert.equal(dodProgress([]), '0/0')
  })
})

describe('canSendComment', () => {
  it('空白だけは送らない', () => {
    assert.equal(canSendComment('  \n '), false)
    assert.equal(canSendComment(' よろしく '), true)
  })
})

describe('editorPatch', () => {
  const before = { title: '題名', body_md: '本文' }

  it('変わっていなければ null', () => {
    assert.deepEqual(editorPatch(before, { title: ' 題名 ', body_md: '本文' }), { patch: null, error: null })
  })

  it('変わった欄だけを送る', () => {
    assert.deepEqual(editorPatch(before, { title: '新しい題名', body_md: '本文' }), { patch: { title: '新しい題名' }, error: null })
    assert.deepEqual(editorPatch(before, { title: '題名', body_md: '直した' }), { patch: { body_md: '直した' }, error: null })
  })

  it('説明を空にすると null を送る。もともと未設定で空のままなら送らない', () => {
    assert.deepEqual(editorPatch(before, { title: '題名', body_md: '' }), { patch: { body_md: null }, error: null })
    assert.deepEqual(editorPatch({ title: '題名', body_md: null }, { title: '題名', body_md: '' }), { patch: null, error: null })
  })

  it('空の題名は送らない', () => {
    assert.deepEqual(editorPatch(before, { title: '  ', body_md: '本文' }), { patch: null, error: 'empty_title' })
  })
})
