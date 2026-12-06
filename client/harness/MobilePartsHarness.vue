<script setup lang="ts">
import { ref } from 'vue'

import BottomSheet from '../src/components/mobile/BottomSheet.vue'
import ChipRow, { type Chip } from '../src/components/mobile/ChipRow.vue'
import DragHandle from '../src/components/mobile/DragHandle.vue'
import EditModeButton from '../src/components/mobile/EditModeButton.vue'
import SegmentedControl from '../src/components/mobile/SegmentedControl.vue'
import SwipeRow from '../src/components/mobile/SwipeRow.vue'
import { useEditMode } from '../src/composables/useEditMode'

/**
 * モバイル表示の共通部品の試験用の頁（`e2e/mobile/parts.spec.ts` が開く）。
 * 部品ごとに「押した・動かした」を `#status` の data 属性へ書き出し、spec はそれを読む。
 */

const rows = Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, title: `検証の行 ${i + 1}：縦にスクロールして確かめる` }))

/** 行の中身を押した回数（スワイプの後・開いた行を閉じたときは数えない） */
const rowClicks = ref(0)
const lastAction = ref('')

const sheetOpen = ref(false)
const sheetPicked = ref('')

const edit = useEditMode()
const handleMoves = ref(0)

const chips = ref<Chip[]>([
  { id: 'mine', label: '自分の担当', count: 4 },
  { id: 'filter', label: 'フィルタ' },
  { id: 'todo', label: '未着手', count: 12 },
  { id: 'doing', label: '進行中', count: 5 },
  { id: 'review', label: 'レビュー中', count: 2 },
  { id: 'done', label: '完了', count: 31 },
])

function toggleChip(id: string) {
  chips.value = chips.value.map((c) => (c.id === id ? { ...c, pressed: !c.pressed } : c))
}

const stage = ref<'onstage' | 'backlog'>('onstage')
</script>

<template>
  <div class="harness">
    <div
      id="status"
      :data-row-clicks="rowClicks"
      :data-last-action="lastAction"
      :data-sheet-picked="sheetPicked"
      :data-handle-moves="handleMoves"
      :data-chips="chips.filter((c) => c.pressed).map((c) => c.id).join(',')"
      :data-stage="stage"
    ></div>

    <div class="bar">
      <SegmentedControl v-model="stage" label="一覧" :options="[{ value: 'onstage', label: 'オンステージ' }, { value: 'backlog', label: 'バックログ' }]" />
      <button type="button" class="open-sheet" data-testid="open-sheet" @click="sheetOpen = true">シートを開く</button>
      <EditModeButton v-model="edit.editing.value" kind="reorder" inline />
    </div>
    <ChipRow :chips="chips" label="絞り込み" @toggle="toggleChip" />

    <div class="list" data-testid="list">
      <SwipeRow v-for="r in rows" :key="r.seq" :data-seq="r.seq">
        <div class="row" @click="rowClicks++">
          <DragHandle
            v-if="edit.editing.value"
            :label="`pb-${r.seq} を並べ替える`"
            @pointermove="handleMoves++"
          />
          <span class="seq">#{{ r.seq }}</span>
          <span class="title">{{ r.title }}</span>
        </div>
        <template #actions="{ close }">
          <button type="button" class="act status" data-testid="act-status" @click="lastAction = `status:${r.seq}`; close()">状態</button>
          <button type="button" class="act assignee" data-testid="act-assignee" @click="lastAction = `assignee:${r.seq}`; close()">担当</button>
        </template>
      </SwipeRow>
    </div>

    <BottomSheet v-if="sheetOpen" title="状態を変える" @close="sheetOpen = false">
      <button
        v-for="s in ['未着手', '進行中', '完了']"
        :key="s"
        type="button"
        class="opt"
        :data-opt="s"
        @click="sheetPicked = s; sheetOpen = false"
      >
        {{ s }}
      </button>
    </BottomSheet>
  </div>
</template>

<style scoped>
.harness {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  font-size: 15px;
}

.bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
}

.open-sheet {
  min-height: 44px;
  padding: 0 12px;
}

.list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  border-top: 1px solid var(--pb-line);
}

.row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 56px;
  padding: 0 16px;
  border-bottom: 1px solid var(--pb-line);
}

.seq {
  color: var(--pb-text-muted);
  font-size: 13px;
}

.title {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.act.status {
  background: var(--pb-accent);
}

.act.assignee {
  background: var(--pb-text-muted);
}

.opt {
  display: block;
  width: 100%;
  min-height: 48px;
  border: 0;
  border-bottom: 1px solid var(--pb-line);
  background: none;
  font: inherit;
  text-align: left;
}
</style>
