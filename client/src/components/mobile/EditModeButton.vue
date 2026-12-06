<script setup lang="ts">
import { computed } from 'vue'

import { uiText } from '../../locales/ui'

/**
 * 編集モードの切替（`GuiDesign.md` 2.7.4）。上部バーの右（`#pb-mobile-actions`）に置く。
 *
 * 普段は `並べ替え`（バックログ）か `編集`（ガント）、編集中は `完了`。
 * **上部バーの外に置きたいときは `inline`** を付ける（試験用の頁・上部バーの無い場所）。
 */
const props = withDefaults(
  defineProps<{
    /** 普段の文言。`並べ替え` か `編集` */
    kind?: 'reorder' | 'edit'
    inline?: boolean
  }>(),
  { kind: 'edit', inline: false },
)

const editing = defineModel<boolean>({ required: true })

const label = computed(() => {
  if (editing.value) return uiText('完了')
  return props.kind === 'reorder' ? uiText('並べ替え') : uiText('編集')
})
</script>

<template>
  <Teleport defer to="#pb-mobile-actions" :disabled="inline">
    <button
      type="button"
      class="edit-mode"
      :class="{ done: editing }"
      :aria-pressed="editing"
      data-testid="edit-mode-button"
      @click="editing = !editing"
    >
      {{ label }}
    </button>
  </Teleport>
</template>

<style scoped>
.edit-mode {
  min-width: 44px;
  min-height: 44px;
  padding: 0 10px;
  border: 0;
  background: none;
  color: var(--pb-accent);
  font: inherit;
  font-size: 16px;
}

/* 完了は太くして、いま編集中であることを形で示す */
.edit-mode.done {
  font-weight: 700;
}
</style>
