<script setup lang="ts" generic="T extends string">
/**
 * 切替（セグメント。`GuiDesign.md` 2.7.4・2.7.5）。2〜4つの中から1つを選ぶ。
 * バックログの `オンステージ` / `バックログ`、iPad 縦の `1列` / `2列`、ガントの `日` `週` `月` に使う。
 *
 * **選択肢は radio として読み上げる**（`role="radiogroup"`）。押せる大きさは 44px。
 * 4つを超える選択肢は端末の標準のピッカー（`<select>`）を使う（2.7.4）。
 */
defineProps<{
  options: { value: T; label: string }[]
  /** 読み上げの名前 */
  label: string
}>()

const model = defineModel<T>({ required: true })

function onKeydown(e: KeyboardEvent, options: { value: T }[]) {
  const i = options.findIndex((o) => o.value === model.value)
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') model.value = options[(i + 1) % options.length]!.value
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') model.value = options[(i - 1 + options.length) % options.length]!.value
  else return
  e.preventDefault()
}
</script>

<template>
  <div class="seg" role="radiogroup" :aria-label="label" data-testid="segmented" @keydown="onKeydown($event, options)">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      role="radio"
      class="opt"
      :aria-checked="model === o.value"
      :tabindex="model === o.value ? 0 : -1"
      :data-value="o.value"
      @click="model = o.value"
    >
      {{ o.label }}
    </button>
  </div>
</template>

<style scoped>
.seg {
  display: flex;
  padding: 3px;
  border-radius: 12px;
  background: var(--pb-hover);
}

.opt {
  flex: 1;
  /* 外枠の余白 3px を上下に足して 44px（2.7.4） */
  min-height: 38px;
  padding: 0 10px;
  border: 0;
  border-radius: 9px;
  background: none;
  color: var(--pb-text-muted);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}

.opt[aria-checked='true'] {
  background: var(--pb-surface);
  box-shadow: var(--pb-shadow-1);
  color: var(--pb-text);
}
</style>
