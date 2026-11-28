/**
 * Docs のモバイル表示の組み立て（src/lib/mobileDocs.ts）の単体テスト。
 * 走らせ方：`cd client && npm run test:unit`（Testing.md 6.2）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { flattenDocs, indentOf, tocIndent, tocOf, wrapTables } from '../../src/lib/mobileDocs.ts'

const node = (path: string, title: string, children: ReturnType<typeof node>[] = []) => ({ path, title, children })

describe('flattenDocs', () => {
  it('木を深さ優先で一覧の行にし、深さを持つ', () => {
    const tree = [node('rules', '規約', [node('rules/naming', '命名', [node('rules/naming/db', 'DB')]), node('rules/branch', 'ブランチ')]), node('vision', '価値観')]
    assert.deepEqual(
      flattenDocs(tree).map((r) => [r.item.path, r.depth]),
      [['rules', 0], ['rules/naming', 1], ['rules/naming/db', 2], ['rules/branch', 1], ['vision', 0]],
    )
  })

  it('空の木は空の一覧', () => {
    assert.deepEqual(flattenDocs([]), [])
  })

  it('字下げは4段で止める', () => {
    assert.equal(indentOf(0), 0)
    assert.equal(indentOf(2), 32)
    assert.equal(indentOf(9), 64)
  })
})

describe('wrapTables', () => {
  it('表を横にスクロールする箱で包む（属性付きの table も）', () => {
    const html = '<p>a</p><table><tr><td>1</td></tr></table><table class="x"><tr><td>2</td></tr></table>'
    assert.equal(
      wrapTables(html),
      '<p>a</p><div class="table-scroll"><table><tr><td>1</td></tr></table></div><div class="table-scroll"><table class="x"><tr><td>2</td></tr></table></div>',
    )
  })

  it('表が無ければ変えない。<tbody> などを取り違えない', () => {
    assert.equal(wrapTables('<p>table</p>'), '<p>table</p>')
    assert.equal(wrapTables('<tbody></tbody>'), '<tbody></tbody>')
  })
})

describe('tocOf', () => {
  const h = (tagName: string, textContent: string | null) => ({ tagName, textContent })

  it('見出しの並びから目次を作り、要素の位置（index）を保つ', () => {
    // 本文の見出しは3段下げて描かれる（# → h4）。h4 を段 1 に戻す
    const toc = tocOf([h('H4', '規約'), h('H5', ' 実装の前に '), h('H5', ''), h('H6', '命名')])
    assert.deepEqual(toc, [
      { index: 0, level: 1, text: '規約' },
      { index: 1, level: 2, text: '実装の前に' },
      { index: 3, level: 3, text: '命名' },
    ])
  })

  it('字下げはいちばん浅い見出しを 0 にする', () => {
    const toc = tocOf([h('H5', 'a'), h('H6', 'b'), h('H6', 'c')])
    assert.deepEqual(toc.map((e) => tocIndent(toc, e)), [0, 14, 14])
  })

  it('h4〜h6 以外（ページの見出し）は拾わない', () => {
    assert.deepEqual(tocOf([h('H2', '題名'), h('H3', 'x')]), [])
  })
})
