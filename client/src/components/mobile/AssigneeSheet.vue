<script setup lang="ts">
import Avatar from '../Avatar.vue'
import BottomSheet from './BottomSheet.vue'
import type { ProjectMember } from '../../api/projects'

/**
 * 担当を選ぶシート（`GuiDesign.md` 2.7.4 / 2.7.5）。バックログの行のスワイプと、チケット詳細の
 * 担当の行が使う。選んだ時点で `pick` を出す（`null` は未割当）。送るのは呼び出し側。
 */
defineProps<{
  members: ProjectMember[]
  currentId: string | null
  busy: boolean
  error: string | null
}>()

const emit = defineEmits<{ close: []; pick: [actorId: string | null] }>()
</script>

<template>
  <BottomSheet :title="$ui('担当を選ぶ')" @close="emit('close')">
    <div class="opts" data-testid="assignee-sheet">
      <button
        v-for="m in members"
        :key="m.actor_id"
        type="button"
        class="opt"
        role="menuitemradio"
        :aria-checked="currentId === m.actor_id"
        :disabled="busy"
        :data-actor="m.actor_id"
        @click="emit('pick', m.actor_id)"
      >
        <Avatar :name="m.display_name" :kind="m.kind" :id="m.actor_id" :size="28" />
        <span class="opt-label">{{ m.display_name }}</span>
        <span v-if="currentId === m.actor_id" class="chk" aria-hidden="true">✓</span>
      </button>
      <button
        type="button"
        class="opt"
        role="menuitemradio"
        :aria-checked="currentId === null"
        :disabled="busy"
        data-actor="none"
        @click="emit('pick', null)"
      >
        <span class="opt-label">{{ $ui('未割当にする') }}</span>
        <span v-if="currentId === null" class="chk" aria-hidden="true">✓</span>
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
