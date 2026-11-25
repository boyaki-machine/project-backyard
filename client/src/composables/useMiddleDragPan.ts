import { onBeforeUnmount, watch, type Ref } from 'vue'

/**
 * マウスの中ボタンのドラッグで、時間軸の方向（横）へ送る（`GuiDesign.md` 5.14「拡大縮小」の操作表。
 * タイムラインも 5.15 で同じ操作に揃える）。
 *
 * - **横だけを送る。** 縦（行）は送らない——ホイールが縦を受け持っており、斜めに手が揺れて行がずれると
 *   見ていた行を見失う
 * - **移動量を差分で足す。** 押した時点の `scrollLeft` から測らない。タイムラインは端へ近づくと描き直して
 *   スクロールの位置を同じ時刻へ戻す（5.15「動かす」）ので、押した時点の値は途中で意味を失う
 * - **ブラウザの中クリックの既定（Windows / Linux の自動スクロール、リンクを新しいタブで開く）を止める**。
 *   止めないと、自動スクロールの印が出て、離した後もポインタに合わせて流れ続ける
 * - 左ボタンの操作（帯を動かす・作る・依存を引く）は、各画面が `button !== 0` で弾いているので、ここと
 *   ぶつからない。**ボタンを押し重ねたとき（左を押したまま中を押す）は pointerdown が来ない**ので始まらない
 *
 * 送っているあいだは `active()` が true を返す。ホバーでカーソルを書き換える画面は、そのあいだ書き換えない。
 */
export function useMiddleDragPan(target: Readonly<Ref<HTMLElement | null | undefined>>, opts: { onPan?: () => void } = {}) {
  let pointer = -1
  let lastX = 0
  let moved = false
  /** まだ `scrollLeft` に書けていない端数（px） */
  let carry = 0

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 1 || e.pointerType !== 'mouse') return
    const el = target.value
    if (!el) return
    e.preventDefault()
    pointer = e.pointerId
    lastX = e.clientX
    moved = false
    carry = 0
    el.setPointerCapture(e.pointerId)
    el.style.cursor = 'grabbing'
  }

  function onPointerMove(e: PointerEvent): void {
    if (e.pointerId !== pointer) return
    // 離したことを取りこぼしたとき（窓の外で離した等）は、そこで終える
    if ((e.buttons & 4) === 0) {
      finish()
      return
    }
    const el = target.value
    if (!el) return
    const dx = e.clientX - lastX
    if (dx === 0) return
    lastX = e.clientX
    moved = true
    // **端数を持ち越す。** `clientX` は小数で、`scrollLeft` は書くと丸められる。1歩ごとに捨てると、
    // 細かく動かすほどポインタと中身がずれていく（40px 刻みで 2.5画面なぞると 5px ずれた）。
    // 端で止まって書けなかった分は持ち越さない（戻す向きに動かしたとき、すぐ効くように）
    carry += dx
    const before = el.scrollLeft
    el.scrollLeft = before - carry
    carry -= before - el.scrollLeft
    carry -= Math.trunc(carry)
    opts.onPan?.()
  }

  function onPointerUp(e: PointerEvent): void {
    if (e.pointerId !== pointer) return
    finish()
  }

  function finish(): void {
    const el = target.value
    if (el && pointer >= 0 && el.hasPointerCapture(pointer)) el.releasePointerCapture(pointer)
    if (el) el.style.cursor = ''
    pointer = -1
  }

  /** 自動スクロールは mousedown の既定で始まる。pointerdown を止めても止まらない */
  function onMouseDown(e: MouseEvent): void {
    if (e.button === 1) e.preventDefault()
  }

  /** 送った後の中クリックを捨てる（リンクの上で離すと、新しいタブで開いてしまう） */
  function onAuxClick(e: MouseEvent): void {
    if (e.button !== 1 || !moved) return
    moved = false
    e.preventDefault()
    e.stopPropagation()
  }

  const listeners: [string, (e: never) => void][] = [
    ['pointerdown', onPointerDown],
    ['pointermove', onPointerMove],
    ['pointerup', onPointerUp],
    ['pointercancel', onPointerUp],
    ['mousedown', onMouseDown],
    ['auxclick', onAuxClick],
  ]

  function attach(el: HTMLElement): void {
    for (const [type, fn] of listeners) el.addEventListener(type, fn as EventListener)
  }

  function detach(el: HTMLElement): void {
    for (const [type, fn] of listeners) el.removeEventListener(type, fn as EventListener)
  }

  watch(
    target,
    (el, old) => {
      if (old) detach(old)
      if (el) attach(el)
    },
    { immediate: true, flush: 'post' },
  )

  onBeforeUnmount(() => {
    if (target.value) {
      finish()
      detach(target.value)
    }
  })

  return { active: (): boolean => pointer >= 0 }
}
