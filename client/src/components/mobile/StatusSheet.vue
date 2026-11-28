<script setup lang="ts">
import BottomSheet from './BottomSheet.vue'
import { statusMarks } from '../../api/tickets'
import type { TicketStatus, TicketTransitionOption } from '../../api/tickets'
import { statusLabel } from '../../lib/catalogLabels'

/**
 * 状態を選ぶシート（`GuiDesign.md` 2.7.4 / 2.7.5）。バックログの行のスワイプと、チケット詳細の
 * 状態のボタンが使う。**遷移の候補は呼び出し側が開いたときに引く**（9.7）——`transitions` が
 * `null` の間は読み込み中を出す。選んだ時点で `pick` を出し、送るのは呼び出し側（確認を挟まない）。
 */
defineProps<{
  title: string
  current: TicketStatus
  transitions: TicketTransitionOption[] | null
  busy: boolean
  error: string | null
}>()

const emit = defineEmits<{ close: []; pick: [to: TicketTransitionOption] }>()
</script>

<template>
  <BottomSheet :title="title" @close="emit('close')">
    <div class="opts" data-testid="status-sheet">
      <div class="opt current" data-testid="status-current">
        <span class="opt-label">{{ statusMarks[current.category] }} {{ statusLabel(current.key, current.name) }}</span>
        <span class="chk" :aria-label="$ui('いまの状態')">✓</span>
      </div>
      <p v-if="transitions === null && !error" class="muted">{{ $ui('読み込み中…') }}</p>
      <button
        v-for="o in transitions ?? []"
        :key="o.key"
        type="button"
        class="opt"
        role="menuitemradio"
        aria-checked="false"
        :disabled="!o.allowed || busy"
        :data-status="o.key"
        @click="o.allowed && emit('pick', o)"
      >
        <span class="opt-label">{{ statusMarks[o.category] }} {{ statusLabel(o.key, o.name) }}</span>
        <small v-if="!o.allowed && o.reason" class="reason">{{ o.reason }}</small>
      </button>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </div>
  </BottomSheet>
</template>

<style scoped>
/* 選択肢の行（48px）。バックログの #398 で決めた形のまま */
.opts {
  display: flex;
  flex-direction: column;
}

.opt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  min-height: 48px;
  padding: 6px 4px;
  border: 0;
  border-bottom: 1px solid var(--pb-line);
  background: none;
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.opt:disabled {
  opacity: 1;
}

.opt:disabled .opt-label {
  color: var(--pb-text-muted);
}

.opt-label {
  flex: 1;
  min-width: 0;
}

.chk {
  color: var(--pb-accent);
  font-weight: 700;
}

.reason {
  flex-basis: 100%;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.muted {
  color: var(--pb-text-muted);
  font-size: 13.5px;
}

.error {
  margin: 8px 4px;
  color: var(--pb-danger-text);
  font-size: 13.5px;
}
</style>
