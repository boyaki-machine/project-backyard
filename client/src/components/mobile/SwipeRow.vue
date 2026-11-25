<script lang="ts">
import { ref } from 'vue'

/** いま開いている行。**画面全体で1つ**なので、部品の外（モジュール）に持つ */
const currentOpen = ref<symbol | null>(null)
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue'

import { decideAxis, settleSwipe, swipeOffset, velocityOf, type Axis } from '../../lib/gesture'

/**
 * 行のスワイプ（`GuiDesign.md` 2.7.4）。一覧の行を左へスワイプすると、右に操作（`状態` `担当` など）を出す。
 *
 * **縦のスクロールと取り合わない。** 行に `touch-action: pan-y` を付け、縦の指の動きはブラウザに
 * 任せる（ブラウザがスクロールを始めると `pointercancel` が届き、ここは何もしない）。横へ動き出した
 * ときだけ行を動かす。軸は動き始めの 10px で決め、迷ったら縦に譲る（`decideAxis`）。
 *
 * - 開いた行を押すと閉じる（押した行の中身の操作は起こさない）
 * - **開く行は同時に1つ。** 別の行を開くと前の行は閉じる。行の外を押しても閉じる
 * - キーボードで操作へ入ったら（`focusin`）開く。ホバーには頼らない（2.7.4）
 * - マウスでは動かさない（PC の画面は 5.4 の操作を使う。文字の選択と取り合わない）
 */
const emit = defineEmits<{ open: []; close: [] }>()

const me = Symbol('swipe-row')
const root = useTemplateRef<HTMLElement>('root')
const actions = useTemplateRef<HTMLElement>('actions')

const isOpen = computed(() => currentOpen.value === me)
/** 行の横のずれ（px。左が負） */
const offset = ref(0)
const dragging = ref(false)

function actionsWidth(): number {
  return actions.value?.offsetWidth ?? 0
}

function open() {
  currentOpen.value = me
  offset.value = -actionsWidth()
}

function close() {
  if (currentOpen.value === me) currentOpen.value = null
  offset.value = 0
}

// 別の行が開いたら閉じる
watch(isOpen, (now, before) => {
  if (now) emit('open')
  else {
    offset.value = 0
    if (before) emit('close')
  }
})

// ── 指の動き ────────────────────────────────────────────────

interface Track {
  id: number
  x0: number
  y0: number
  base: number
  axis: Axis
  prevX: number
  prevT: number
  lastX: number
  lastT: number
}
let track: Track | null = null
/** 直前の指の動きで行を動かした（または閉じた）か。続く click を食べる */
let swallowClick = false

function onDown(e: PointerEvent) {
  if (e.pointerType === 'mouse' || !e.isPrimary) return
  swallowClick = false
  track = {
    id: e.pointerId, x0: e.clientX, y0: e.clientY, base: offset.value, axis: null,
    prevX: e.clientX, prevT: e.timeStamp, lastX: e.clientX, lastT: e.timeStamp,
  }
}

function onMove(e: PointerEvent) {
  if (!track || e.pointerId !== track.id) return
  const dx = e.clientX - track.x0
  const dy = e.clientY - track.y0
  if (track.axis === null) {
    track.axis = decideAxis(dx, dy)
    if (track.axis === 'y') {
      // 縦はブラウザのスクロールに任せる。ここでは追わない
      track = null
      return
    }
    if (track.axis === null) return
    dragging.value = true
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  track.prevX = track.lastX
  track.prevT = track.lastT
  track.lastX = e.clientX
  track.lastT = e.timeStamp
  offset.value = swipeOffset(track.base, dx, actionsWidth())
}

function onUp(e: PointerEvent) {
  if (!track || e.pointerId !== track.id) return
  const t = track
  track = null
  if (t.axis !== 'x') {
    // 動かさずに離した＝押した。開いている行なら閉じるだけにする
    if (isOpen.value) {
      swallowClick = true
      close()
    }
    return
  }
  dragging.value = false
  swallowClick = true
  const v = velocityOf(t.prevX, t.prevT, e.clientX, e.timeStamp)
  if (settleSwipe(offset.value, v, actionsWidth())) open()
  else close()
}

/** ブラウザが縦のスクロールを始めた（`touch-action: pan-y`）。元の位置へ戻す */
function onCancel() {
  if (!track) return
  const wasX = track.axis === 'x'
  track = null
  dragging.value = false
  if (wasX) {
    if (isOpen.value) offset.value = -actionsWidth()
    else offset.value = 0
  }
}

function onClickCapture(e: MouseEvent) {
  if (!swallowClick) return
  swallowClick = false
  e.preventDefault()
  e.stopPropagation()
}

function openNow() {
  if (!isOpen.value) open()
}

// ── 行の外を押したら閉じる ──────────────────────────────────

function onDocumentDown(e: PointerEvent) {
  if (!isOpen.value) return
  if (e.target instanceof Node && root.value?.contains(e.target)) return
  close()
}

watch(
  isOpen,
  (now) => {
    if (now) document.addEventListener('pointerdown', onDocumentDown, true)
    else document.removeEventListener('pointerdown', onDocumentDown, true)
  },
)

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentDown, true)
  if (currentOpen.value === me) currentOpen.value = null
})

defineExpose({ open, close })
</script>

<template>
  <div
    ref="root"
    class="swipe-row"
    :class="{ dragging }"
    data-testid="swipe-row"
    :data-open="isOpen ? 'true' : 'false'"
  >
    <div ref="actions" class="actions" @focusin="openNow">
      <slot name="actions" :close="close" />
    </div>
    <div
      class="front"
      :style="{ transform: `translateX(${offset}px)` }"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onCancel"
      @click.capture="onClickCapture"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped>
.swipe-row {
  position: relative;
  overflow: hidden;
}

/* 操作は行の裏の右端に置き、行が左へずれると見える */
.actions {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
}

.actions :deep(button) {
  min-width: 72px;
  min-height: 44px;
  border: 0;
  color: var(--pb-on-accent);
  font: inherit;
  font-weight: 650;
}

.front {
  position: relative;
  background: var(--pb-surface);
  /* 縦の指の動きはブラウザのスクロールに任せる。横だけをここで受ける */
  touch-action: pan-y;
  transition: transform 0.2s ease-out;
}

.dragging .front {
  transition: none;
}

@media (prefers-reduced-motion: reduce) {
  .front {
    transition: none;
  }
}
</style>
