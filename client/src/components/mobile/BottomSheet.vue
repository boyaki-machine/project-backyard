<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'

import { shouldCloseSheet, velocityOf } from '../../lib/gesture'
import { useUiStore } from '../../stores/ui'

/**
 * ボトムシート（`GuiDesign.md` 2.7.4）。選ぶ・作る操作（状態・担当・フィルタ・新規・予定・目次）に使う。
 *
 * - **スマホは下から出し、タブレットは画面の中央のダイアログにする**（`ui.mobileLayout`）
 * - 上端の掴みしろを下へ引くか、外側を押すか、`Esc` で閉じる。**Modal と違い外側で閉じる**——
 *   シートは選ぶための短い面で、書きかけの長い入力を置かない（入力は全画面のエディタ。2.7.5）
 * - フォーカスの扱いは `Modal.vue` と同じ（中で循環する・閉じたら元の要素へ戻す。9.2）
 *
 * **開閉の状態は呼び出し側が持つ**（`v-if` で出し、`close` を受けて外す）。URL は持たない（3.2）。
 * 結果は 6.4 に従って操作した場所に出す（トーストを使わない）。
 */
defineProps<{
  /** シートの見出し。読み上げの名前にも使う */
  title: string
}>()

const emit = defineEmits<{ close: [] }>()

const ui = useUiStore()
const asDialog = computed(() => ui.mobileLayout !== 'phone')

const panel = useTemplateRef<HTMLElement>('panel')

let opener: HTMLElement | null = null

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusables(root: ParentNode | null = panel.value): HTMLElement[] {
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE))
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('close')
    return
  }
  if (e.key !== 'Tab') return
  const items = focusables()
  if (items.length === 0) return
  const first = items[0]!
  const last = items[items.length - 1]!
  const active = document.activeElement
  if (e.shiftKey && (active === first || !panel.value?.contains(active))) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}

// ── 掴みしろを下へ引いて閉じる ───────────────────────────────

/** 引いている間の下へのずれ（px） */
const dragY = ref(0)
let drag: { id: number; startY: number; lastY: number; lastT: number; prevY: number; prevT: number } | null = null

function onGrabDown(e: PointerEvent) {
  if (asDialog.value) return
  drag = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, lastT: e.timeStamp, prevY: e.clientY, prevT: e.timeStamp }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

function onGrabMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  drag.prevY = drag.lastY
  drag.prevT = drag.lastT
  drag.lastY = e.clientY
  drag.lastT = e.timeStamp
  // 上へは動かさない（シートの高さは中身で決まる）
  dragY.value = Math.max(0, e.clientY - drag.startY)
}

function onGrabUp(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const v = velocityOf(drag.prevY, drag.prevT, e.clientY, e.timeStamp)
  const height = panel.value?.offsetHeight ?? 0
  const close = shouldCloseSheet(e.clientY - drag.startY, v, height)
  drag = null
  if (close) emit('close')
  else dragY.value = 0
}

function onGrabCancel() {
  drag = null
  dragY.value = 0
}

onMounted(async () => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  window.addEventListener('keydown', onKeydown)
  await nextTick()
  const body = panel.value?.querySelector('.body') ?? null
  ;(focusables(body)[0] ?? focusables()[0])?.focus({ preventScroll: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  opener?.focus({ preventScroll: true })
})

</script>

<template>
  <Teleport to="body">
    <div class="sheet-root" :class="{ dialog: asDialog }" data-testid="bottom-sheet">
      <div class="scrim" data-testid="sheet-scrim" @click="emit('close')"></div>
      <div
        ref="panel"
        class="panel"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        :style="dragY > 0 ? { transform: `translateY(${dragY}px)`, transition: 'none' } : undefined"
      >
        <div
          class="head"
          data-testid="sheet-grab"
          @pointerdown="onGrabDown"
          @pointermove="onGrabMove"
          @pointerup="onGrabUp"
          @pointercancel="onGrabCancel"
        >
          <span v-if="!asDialog" class="grabber" aria-hidden="true"></span>
          <div class="title-row">
            <h2 class="title">{{ title }}</h2>
            <button type="button" class="close" :aria-label="$ui('閉じる')" @click="emit('close')">✕</button>
          </div>
        </div>
        <div class="body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="foot">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sheet-root {
  position: fixed;
  z-index: 100;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  /* 本文 15px・入力欄 16px（2.7.4）。Teleport でシェルの外へ出るので、ここで持つ */
  font-size: 15px;
}

.sheet-root.dialog {
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.scrim {
  position: absolute;
  inset: 0;
  background: oklch(0.245 0.038 var(--pb-hue) / 0.32);
  animation: fade 0.18s ease-out;
}

.panel {
  position: relative;
  display: flex;
  flex-direction: column;
  max-height: 85dvh;
  padding-bottom: env(safe-area-inset-bottom);
  border-top: 1px solid var(--pb-line);
  /* シートは上端の角丸 24px（2.7.8） */
  border-radius: 24px 24px 0 0;
  background: var(--pb-surface);
  box-shadow: var(--pb-shadow-2);
  transition: transform 0.18s ease-out;
  animation: rise 0.22s ease-out;
}

.dialog .panel {
  width: 100%;
  max-width: 480px;
  max-height: 80dvh;
  padding-bottom: 0;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  animation: fade 0.18s ease-out;
}

.head {
  flex: none;
  padding: 8px 8px 0 18px;
  /* 掴みしろを引く指を、ページのスクロールに渡さない */
  touch-action: none;
}

.dialog .head {
  padding-top: 6px;
  touch-action: auto;
}

.grabber {
  display: block;
  width: 40px;
  height: 5px;
  margin: 0 auto 6px;
  border-radius: 3px;
  background: var(--pb-line);
}

.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.title {
  flex: 1;
  margin: 0;
  font-size: 17px;
  font-weight: 700;
}

.close {
  width: 44px;
  height: 44px;
  border: 0;
  background: none;
  color: var(--pb-text-muted);
  font-size: 18px;
}

.body {
  overflow-y: auto;
  padding: 6px 18px 18px;
  overscroll-behavior: contain;
}

.body :deep(input:not([type='checkbox'], [type='radio'], [type='range'])),
.body :deep(select),
.body :deep(textarea) {
  font-size: 16px;
}

.foot {
  display: flex;
  flex: none;
  gap: 10px;
  padding: 10px 18px 14px;
  border-top: 1px solid var(--pb-line);
}

@keyframes rise {
  from {
    transform: translateY(100%);
  }
}

@keyframes fade {
  from {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .scrim,
  .panel {
    animation: none;
    transition: none;
  }
}
</style>
