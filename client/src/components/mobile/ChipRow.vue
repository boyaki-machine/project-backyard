<script setup lang="ts">
/**
 * チップの列（`GuiDesign.md` 2.7.4・2.7.5）。**横にスクロールする**——折り返さず、画面の幅を超えたら
 * 指で送る。バックログの `自分の担当`・`フィルタ`・状態、チケット検索の条件に使う。
 *
 * 各チップは押すと切り替わる（`aria-pressed`）。何を絞り込むかは使う画面が `toggle` を受けて決める。
 * 押せる大きさは 44px（見た目の札は 34px、上下の余白で当たりを広げる）。
 */
export interface Chip {
  id: string
  label: string
  /** 件数。あれば札の右に出す */
  count?: number
  pressed?: boolean
}

defineProps<{
  chips: Chip[]
  /** 読み上げの名前（例：「絞り込み」） */
  label: string
}>()

const emit = defineEmits<{ toggle: [id: string] }>()
</script>

<template>
  <div class="chip-row" role="group" :aria-label="label" data-testid="chip-row">
    <button
      v-for="c in chips"
      :key="c.id"
      type="button"
      class="chip"
      :aria-pressed="c.pressed === true"
      :data-chip="c.id"
      @click="emit('toggle', c.id)"
    >
      <span class="face">
        {{ c.label }}<span v-if="c.count !== undefined" class="count">{{ c.count }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.chip-row {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  /* 行の端まで指で送れるように、左右の余白は中に持つ */
  padding: 0 16px;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
}

.chip-row::-webkit-scrollbar {
  display: none;
}

.chip {
  display: flex;
  flex: none;
  align-items: center;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--pb-text);
  font: inherit;
}

.face {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--pb-line);
  border-radius: 17px;
  background: var(--pb-surface);
  font-size: 14px;
  white-space: nowrap;
}

.chip[aria-pressed='true'] .face {
  border-color: var(--pb-accent);
  background: var(--pb-active);
  color: var(--pb-accent);
  font-weight: 650;
}

.count {
  color: var(--pb-text-muted);
  font-size: 12px;
}
</style>
