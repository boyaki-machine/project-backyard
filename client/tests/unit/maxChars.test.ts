/**
 * 入力欄の文字数の上限（`src/lib/maxChars.ts`）。
 * 走らせ方：`cd client && npm run test:unit`（`make test` も走らせる）。
 *
 * サーバは文字数をコードポイントで数える（`utf8.RuneCountInString`）。ブラウザの `maxlength` は UTF-16 の
 * 単位で数え、絵文字を2字と数えて上限の半分で止める。**画面の上限は `v-max-chars` で付ける**——
 * 下の機械検査は、`.vue` に `maxlength` が戻ってきたら落ちる。
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { charLength, clampAtCaret } from '../../src/lib/maxChars.ts'

const SRC = fileURLToPath(new URL('../../src/', import.meta.url))

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return vueFiles(p)
    return e.name.endsWith('.vue') ? [p] : []
  })
}

describe('charLength', () => {
  it('サロゲートペアの絵文字を1字と数える', () => {
    assert.equal('😀'.length, 2)
    assert.equal(charLength('😀'), 1)
    assert.equal(charLength('😀'.repeat(200)), 200)
  })
  it('BMP の文字（漢字・全角空白）は String.length と同じ', () => {
    assert.equal(charLength('題名　です'), 5)
    assert.equal(charLength(''), 0)
  })
  it('結合した絵文字はコードポイントの数（サーバの RuneCount と同じ）', () => {
    // 👨‍👩‍👧 = 男・ZWJ・女・ZWJ・女の子 の5コードポイント
    assert.equal(charLength('👨‍👩‍👧'), 5)
  })
})

describe('clampAtCaret', () => {
  it('上限以内ならそのまま', () => {
    assert.deepEqual(clampAtCaret('😀'.repeat(200), 400, 200), { value: '😀'.repeat(200), caret: 400 })
  })
  it('末尾で打った分は、上限を超えた分だけ落とす', () => {
    const r = clampAtCaret('😀'.repeat(201), 402, 200)
    assert.equal(charLength(r.value), 200)
    assert.equal(r.caret, 400)
  })
  it('途中に入れた分は、入れた位置の手前から削る（後ろの文字は残す）', () => {
    // 'abcd' の 2 の位置に 'XYZ' を貼り、上限 5 → 入るのは1字：'abX' + 'cd'
    assert.deepEqual(clampAtCaret('abXYZcd', 5, 5), { value: 'abXcd', caret: 3 })
  })
  it('手前だけで足りなければ、残りを末尾から削る', () => {
    assert.deepEqual(clampAtCaret('abcdef', 1, 3), { value: 'bcd', caret: 0 })
  })
  it('サロゲートペアを割らない（キャレットがペアの間を指していても）', () => {
    const r = clampAtCaret('a😀b', 2, 2)
    assert.equal(charLength(r.value), 2)
    assert.ok(!/[\uD800-\uDFFF]/.test(r.value.replace(/😀/g, '')), `割れた: ${JSON.stringify(r.value)}`)
  })
})

describe('画面の上限は v-max-chars で付ける', () => {
  const files = vueFiles(SRC)

  it('`.vue` に maxlength 属性が無い（UTF-16 で数えてしまう）', () => {
    const found = files.flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => /\s:?maxlength=/i.test(line))
        .map(({ i }) => `${relative(SRC, f)}:${i + 1}`),
    )
    assert.deepEqual(found, [])
  })

  it('v-max-chars を使う `.vue` は vMaxChars を import している', () => {
    const missing = files.filter((f) => {
      const s = readFileSync(f, 'utf8')
      return s.includes('v-max-chars') && !/import \{[^}]*\bvMaxChars\b[^}]*\} from '[./]*lib\/maxChars'/.test(s)
    })
    assert.deepEqual(missing.map((f) => relative(SRC, f)), [])
  })

  it('検査の網が効いている（使っている欄が1つ以上ある）', () => {
    assert.ok(files.filter((f) => readFileSync(f, 'utf8').includes('v-max-chars')).length > 20)
  })
})
