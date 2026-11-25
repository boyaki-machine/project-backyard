<script setup lang="ts">
import { computed } from 'vue'

import Avatar from '../Avatar.vue'
import { priorityLabels, priorityMarks, statusMarks } from '../../api/tickets'
import type { Ticket } from '../../api/tickets'
import { statusLabel } from '../../lib/catalogLabels'
import { formatPlan, isPastDue } from '../../lib/datetime'

/**
 * モバイル表示のチケットのカード（`GuiDesign.md` 2.7.5）。バックログの行に使う。
 *
 * 上段に番号・優先度・期限、中段に題名、下段に状態と担当。所属エピックがあれば左端に
 * エピックの色の線を引く（5.4.4 の袖章の色）。**押したときの動き（詳細へ移る）は呼び出し側が持つ。**
 *
 * `inline` は iPad 縦の `1列`：1件を1行にまとめ、状態と担当を右に寄せる。
 */
const props = defineProps<{
  ticket: Ticket
  projectKey: string
  /** 期限の表示に使う基準タイムゾーン（7.5） */
  timezone: string
  /** 所属エピックの色（`var(--pb-epic-N)`）。無ければ線を引かない */
  epicColor?: string | null
  /** 所属エピックの名前（読み上げと長押しの名前） */
  epicTitle?: string | null
  /** iPad 縦の `1列`（1件を1行にまとめる） */
  inline?: boolean
  /** iPad 横で、右に詳細を開いているカード */
  selected?: boolean
}>()

const overdue = computed(() => isPastDue(props.ticket.due_at) && props.ticket.closed_at === null)
const due = computed(() =>
  props.ticket.due_at === null ? '' : formatPlan(props.ticket.due_at, props.ticket.all_day, props.timezone, true),
)
const priority = computed(() => (props.ticket.priority === null ? '' : priorityMarks[props.ticket.priority]))
const category = computed(() => props.ticket.status.category)
</script>

<template>
  <div
    class="card"
    :class="[{ inline, selected, done: category === 'done', epic: !!epicColor }]"
    :style="epicColor ? { '--epic': epicColor } : undefined"
    data-testid="ticket-card"
    :data-seq="ticket.seq"
  >
    <div class="top">
      <code class="id">{{ projectKey }}-{{ ticket.seq }}</code>
      <span v-if="priority" class="prio" :title="priorityLabels[ticket.priority!]" :aria-label="priorityLabels[ticket.priority!]">{{ priority }}</span>
      <span v-if="due" class="due" :class="{ over: overdue }">{{ overdue ? '⚠ ' : '' }}{{ due }}</span>
      <span v-if="epicTitle" class="epic-name">{{ epicTitle }}</span>
      <slot name="handle" />
    </div>
    <div class="title">{{ ticket.title }}</div>
    <div class="meta">
      <span class="badge" :class="`st-${category}`" data-testid="card-status">
        <span class="mark" aria-hidden="true">{{ statusMarks[category] }}</span>{{ statusLabel(ticket.status.key, ticket.status.name) }}
      </span>
      <span v-if="ticket.assignee" class="who" data-testid="card-assignee">
        <Avatar :name="ticket.assignee.display_name" :kind="ticket.assignee.kind" :id="ticket.assignee.id" :size="18" />
        {{ ticket.assignee.display_name }}
      </span>
      <span v-else class="who none" data-testid="card-assignee">{{ $ui('未割当') }}</span>
    </div>
  </div>
</template>

<style scoped>
/* カードは角丸 14px（2.7.8）。左の余白はエピックの線の分を空けておく */
.card {
  position: relative;
  padding: 11px 14px 12px 17px;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
  user-select: none;
  -webkit-user-select: none;
}

.card:active {
  background: var(--pb-elevated);
}

.card.selected {
  border-color: var(--pb-accent);
  box-shadow: 0 0 0 1px var(--pb-accent) inset;
}

.card.epic::before {
  position: absolute;
  top: 12px;
  bottom: 12px;
  left: 6px;
  width: 3px;
  border-radius: 2px;
  background: var(--epic);
  content: '';
}

.top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.id {
  flex: none;
  font-size: 12px;
}

.prio {
  flex: none;
  letter-spacing: -2px;
}

.due {
  flex: none;
}

.due.over {
  color: var(--pb-danger-text);
  font-weight: 650;
}

.epic-name {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.top :slotted(.drag-handle) {
  margin: -12px -10px -12px auto;
}

.title {
  margin: 2px 0 8px;
  font-weight: 620;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.card.done .title {
  color: var(--pb-text-muted);
  font-weight: 500;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  font-size: 13px;
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 12px;
  font-size: 12.5px;
  font-weight: 650;
  white-space: nowrap;
}

.mark {
  font-size: 11px;
}

.st-todo {
  border-color: var(--pb-border);
  color: var(--pb-text-muted);
}

.st-in_progress {
  background: var(--pb-active);
  color: var(--pb-text);
}

.st-in_progress .mark,
.st-review .mark {
  color: var(--pb-accent);
}

.st-review {
  background: var(--pb-hover);
  color: var(--pb-text);
}

.st-done {
  padding-left: 2px;
  color: var(--pb-text-muted);
}

.who {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--pb-text-muted);
}

/* iPad 縦の 1列：1件を1行にまとめ、状態と担当を右に寄せる（2.7.5） */
.card.inline {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 20px;
  padding: 10px 16px 10px 20px;
}

.card.inline .top {
  grid-row: 1;
  grid-column: 1;
}

.card.inline .title {
  grid-row: 2;
  grid-column: 1;
  margin: 0;
}

.card.inline .meta {
  flex-wrap: nowrap;
  grid-row: 1 / 3;
  grid-column: 2;
  justify-content: flex-end;
}
</style>
