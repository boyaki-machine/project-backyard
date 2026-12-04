/**
 * 入力欄の文字数を、**サーバと同じ単位（コードポイント）で数えて切る**。
 *
 * サーバは文字数を `utf8.RuneCountInString` で数える。ブラウザの `maxlength` と `String.length` は
 * **UTF-16 の単位**で数えるので、サロゲートペアの絵文字（😀 など）を1字と数えず2と数え、
 * 上限の半分で止まってしまう。そこで入力欄の上限は `maxlength` ではなく `v-max-chars` で付ける。
 *
 * - 上限を超えた分は、**いま入れた位置（キャレットの手前）から削る**。`maxlength` が
 *   「入れた文字のうち溢れる分を受け付けない」のと同じ見え方にする
 * - **capture 段で切る**ので、同じ要素の `v-model` や `@input` は切った後の値だけを見る
 * - IME の変換中は切らず、確定（`compositionend`）で切る。変換中の文字を壊さないため
 * - 上限は `data-max-chars` にも出す（試験が読む）
 */
import type { Directive } from 'vue'

/** 文字数（コードポイント）。サーバの `utf8.RuneCountInString` と同じ数え方 */
export function charLength(s: string): number {
  let n = 0
  for (const _ of s) n++
  return n
}

/**
 * `max` 字を超えた分を、キャレットの手前から削る。超えていなければそのまま返す。
 * 手前だけで足りなければ（貼り付けた位置より後ろが長いなど）、残りを末尾から削る。
 */
export function clampAtCaret(value: string, caret: number, max: number): { value: string; caret: number } {
  const excess = charLength(value) - max
  if (excess <= 0) return { value, caret }
  let at = Math.max(0, Math.min(caret, value.length))
  // サロゲートペアの間を指していたら、ペアの後ろへ寄せる
  if (at > 0 && at < value.length && /[\uDC00-\uDFFF]/.test(value[at]!) && /[\uD800-\uDBFF]/.test(value[at - 1]!)) at++
  const before = [...value.slice(0, at)]
  const after = [...value.slice(at)]
  const fromBefore = Math.min(excess, before.length)
  const head = before.slice(0, before.length - fromBefore).join('')
  const tail = after.slice(0, after.length - (excess - fromBefore)).join('')
  return { value: head + tail, caret: head.length }
}

type Field = HTMLInputElement | HTMLTextAreaElement
type Composing = Field & { composing?: boolean }

const handlers = new WeakMap<Field, { input: (e: Event) => void; end: () => void }>()

function clampField(el: Field): void {
  const max = Number(el.dataset.maxChars)
  // UTF-16 の長さはコードポイントの数以上なので、これで収まっていれば数えるまでもない
  if (!Number.isFinite(max) || el.value.length <= max) return
  const r = clampAtCaret(el.value, el.selectionStart ?? el.value.length, max)
  if (r.value === el.value) return
  el.value = r.value
  try {
    el.setSelectionRange(r.caret, r.caret)
  } catch {
    // type="email" などはキャレットを持たない
  }
}

function setLimit(el: Field, max: number | null | undefined): void {
  if (max === null || max === undefined) delete el.dataset.maxChars
  else el.dataset.maxChars = String(max)
}

/** `<input v-max-chars="200">`。上限はコードポイントの数 */
export const vMaxChars: Directive<Field, number | null | undefined> = {
  created(el, { value }) {
    setLimit(el, value)
    const input = (e: Event) => {
      // v-model（vModelText）は変換中に composing を立てる。v-model の無い欄は isComposing で見る
      if ((e as InputEvent).isComposing || (el as Composing).composing) return
      clampField(el)
    }
    const end = () => clampField(el)
    el.addEventListener('input', input, true)
    el.addEventListener('compositionend', end, true)
    handlers.set(el, { input, end })
  },
  beforeUpdate(el, { value, oldValue }) {
    if (value !== oldValue) setLimit(el, value)
  },
  unmounted(el) {
    const h = handlers.get(el)
    if (!h) return
    el.removeEventListener('input', h.input, true)
    el.removeEventListener('compositionend', h.end, true)
    handlers.delete(el)
  },
}
