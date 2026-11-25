<script setup lang="ts">
/**
 * 編集モードの掴みしろ（`GuiDesign.md` 2.7.4）。**編集中だけ置く**（`v-if="editing"`）。
 *
 * 押せる大きさは 44px 四方。`touch-action: none` で、ここに置いた指はスクロールに渡さない——
 * ドラッグはこの上でだけ始まり、行の他の場所はスクロールのまま。ドラッグの中身（どこへ動かすか）は
 * 使う画面が `pointerdown` などで持つ。
 */
defineProps<{
  /** 読み上げの名前（例：「pb-12 を並べ替える」） */
  label: string
}>()
</script>

<template>
  <span class="drag-handle" role="button" tabindex="-1" :aria-label="label" data-testid="drag-handle">
    <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">
      <circle cx="6" cy="4" r="1.3" /><circle cx="10" cy="4" r="1.3" />
      <circle cx="6" cy="8" r="1.3" /><circle cx="10" cy="8" r="1.3" />
      <circle cx="6" cy="12" r="1.3" /><circle cx="10" cy="12" r="1.3" />
    </svg>
  </span>
</template>

<style scoped>
.drag-handle {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  color: var(--pb-text-muted);
  touch-action: none;
  cursor: grab;
}
</style>
