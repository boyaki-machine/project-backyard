<script setup lang="ts">
/**
 * チケット詳細の「完了条件（DoD）」（`GuiDesign.md` 5.5、`ApiDesign.md` 9.9）。
 * `TicketDetailPane` から切り出した（pb-429）。
 *
 * 詳細の状態（`ticket`・`busy`）は詳細と共有する（`ticketDetailContext.ts`）。
 * 移る前の片付け（詳細の `finishEditing`）が、送っている本文の確定を待ち、開いている
 * 本文の編集を確定できるように `inFlight()` と `commitOpen()` を出す。
 */
import { computed, ref, watch } from 'vue'

import ConfirmDialog from './ConfirmDialog.vue'
import * as dodApi from '../api/dod'
import type { TicketDoDItem } from '../api/dod'
import { onEnterCommit } from './ticketDetailContext'
import type { TicketDetailContext } from './ticketDetailContext'

const props = defineProps<{
  ctx: TicketDetailContext
  projectKey: string
  /** 詳細が開いているチケット（ルートの `seq`）。変わったら書きかけを戻す */
  seq: number
  canEdit: boolean
}>()

const ctx = props.ctx
const { ticket, busy, toApiError, movedAway } = ctx

/**
 * **詳細応答（9.5.1）の `dod` をそのまま使う。** `GET .../dod` は呼ばない
 * ——同じ一覧が入っており、画面を開いた時点で見えているものだからである
 * （8章の「起動時1〜2本」）。サーバが `sort_order` → `created_at` の昇順で
 * 返すので、**画面で並べ替え直さない。**
 */
const dodItems = computed(() => ticket.value?.dod ?? [])

/** 追加欄。**セクション末尾に常設する**——列挙するときは続けて何件も打つ（5.5） */
const newDoD = ref('')
const dodError = ref('')

/** 本文の編集。**その場で編集に入る**（「編集の単位」の文字欄と同じ） */
const dodEditingId = ref<string | null>(null)
const dodDraft = ref('')

/** 削除の確認（6.3）。物理削除で戻せない */
const dodToDelete = ref<TicketDoDItem | null>(null)

async function addDoD(): Promise<void> {
  const t = ticket.value
  const body = newDoD.value.trim()
  if (t === null || body === '' || busy.value) return
  busy.value = true
  dodError.value = ''
  try {
    // **`sort_order` は送らない**——省くと末尾に置かれ（9.9）、画面は
    // 並べ替えを持たない。`type` と `is_satisfied` は**生成された型が
    // 必須にしている**（既定値を持つ項目は省略可にならない）ので、
    // **サーバの既定と同じ値を明示して送る**——挙動は省いたときと変わらない
    const created = await dodApi.createDoD(props.projectKey, t.seq, {
      type: 'manual',
      body,
      is_satisfied: false,
    })
    t.dod = [...t.dod, created]
    // 切り替え先の追加欄は空いているはずで、そこへ打ち始めた分を消さない（pb-435）
    if (!movedAway(t.seq)) newDoD.value = ''
    ctx.updated(t)
  } catch (e) {
    if (movedAway(t.seq)) return
    dodError.value = toApiError(e).message
  } finally {
    busy.value = false
  }
}

function startDoDEdit(item: TicketDoDItem): void {
  if (!props.canEdit) return
  dodEditingId.value = item.id
  dodDraft.value = item.body
  dodError.value = ''
}

function cancelDoDEdit(): void {
  dodEditingId.value = null
  dodDraft.value = ''
}

/**
 * 送っている本文の確定。`Enter` の後に `blur` も来るので、2回目は同じ確定を待つ
 * （`commitEdit` と同じ形）。移る前の片付け（`finishEditing`）もこれを待つ
 */
let dodCommit: Promise<void> | null = null

function commitDoDEdit(): Promise<void> {
  if (dodCommit !== null) return dodCommit
  dodCommit = commitDoDEditValue().finally(() => { dodCommit = null })
  return dodCommit
}

async function commitDoDEditValue(): Promise<void> {
  const id = dodEditingId.value
  const body = dodDraft.value.trim()
  const item = dodItems.value.find((d) => d.id === id)
  if (id === null || item === undefined || busy.value) return
  // **変わっていないなら送らない**（5.5「編集の単位」）
  if (body === '' || body === item.body) {
    cancelDoDEdit()
    return
  }
  // **失敗したら編集のまま留め、下書きを捨てない**（5.5「確定が失敗したら」。pb-436）
  if (await patchDoD(id, { body })) cancelDoDEdit()
}

/**
 * チェックの付け外し。**付けた時点で `PATCH`**（選択式と同じ扱い）。
 *
 * **サーバが `satisfied_at` と `satisfied_by` を同時に動かす**ので、
 * 応答の1件をそのまま入れ替える（手元で組み立てない）。
 */
async function toggleDoD(item: TicketDoDItem, next: boolean): Promise<void> {
  await patchDoD(item.id, { is_satisfied: next })
}

/** 送れて反映できたら true */
async function patchDoD(
  id: string,
  patch: Parameters<typeof dodApi.updateDoD>[3],
): Promise<boolean> {
  const t = ticket.value
  if (t === null || busy.value) return false
  busy.value = true
  dodError.value = ''
  try {
    const updated = await dodApi.updateDoD(props.projectKey, t.seq, id, patch)
    const i = t.dod.findIndex((d) => d.id === id)
    if (i >= 0) t.dod[i] = updated
    ctx.updated(t)
    return true
  } catch (e) {
    if (!movedAway(t.seq)) dodError.value = toApiError(e).message
    return false
  } finally {
    busy.value = false
  }
}

async function runDeleteDoD(): Promise<void> {
  const t = ticket.value
  const target = dodToDelete.value
  if (t === null || target === null) return
  busy.value = true
  dodError.value = ''
  try {
    await dodApi.deleteDoD(props.projectKey, t.seq, target.id)
    t.dod = t.dod.filter((d) => d.id !== target.id)
    ctx.updated(t)
  } catch (e) {
    dodError.value = toApiError(e).message
  } finally {
    dodToDelete.value = null
    busy.value = false
  }
}

/**
 * **別のチケットへ切り替えたら、書きかけの追加欄と失敗の文言を戻す**（pb-433）。残すと、
 * 前のチケットで打った完了条件が切り替え先へ足される
 */
watch(
  () => [props.projectKey, props.seq],
  () => {
    newDoD.value = ''
    dodError.value = ''
  },
)

// 移る前の片付けが、待っている間の失敗を数える（pb-436）
watch(dodError, (now) => {
  if (now) ctx.countFailure()
})

defineExpose({
  /** 送っている本文の確定。無ければ null */
  inFlight: (): Promise<void> | null => dodCommit,
  /** 開いている本文の編集を確定する。**確定できずに開いたままなら false** */
  async commitOpen(): Promise<boolean> {
    if (dodEditingId.value === null) return true
    await commitDoDEdit()
    return dodEditingId.value === null
  },
})
</script>

<template>
  <!-- 完了条件（5.5「完了条件（DoD）」）。**0件でも見出しを出す**——
       追加の入口がこのセクションの中にあり、隠すと到達できない -->
  <section class="block">
    <h3 class="block-title">{{ $ui('完了条件 (DoD)') }}</h3>
    <ul v-if="dodItems.length > 0" class="dod-list">
      <li v-for="d in dodItems" :key="d.id" class="dod-row">
        <!-- **付け外した時点で `PATCH`**（選択式と同じ扱い。5.5） -->
        <input
          :id="`dod-${d.id}`"
          type="checkbox"
          class="dod-check"
          :checked="d.is_satisfied"
          :disabled="!canEdit || busy"
          :aria-label="$ui('完了条件「{value0}」を満たした', { value0: d.body })"
          @change="toggleDoD(d, ($event.target as HTMLInputElement).checked)"
        />

        <!-- 本文をクリックするとその場で編集に入る（「編集の単位」） -->
        <template v-if="dodEditingId === d.id">
          <input
            v-model="dodDraft"
            type="text"
            class="dod-input"
            :aria-label="$ui('完了条件の本文')"
            :disabled="busy"
            @keydown.enter="onEnterCommit($event, commitDoDEdit)"
            @keydown.escape="cancelDoDEdit"
            @blur="commitDoDEdit"
          />
        </template>
        <button
          v-else-if="canEdit"
          type="button"
          class="dod-body editable"
          :class="{ satisfied: d.is_satisfied }"
          @click="startDoDEdit(d)"
        >
          {{ d.body }}
        </button>
        <span v-else class="dod-body" :class="{ satisfied: d.is_satisfied }">
          {{ d.body }}
        </span>

        <button
          v-if="canEdit"
          type="button"
          class="ref-action ref-danger"
          @click="dodToDelete = d"
        > {{ $ui('削除') }} </button>
      </li>
    </ul>
    <p v-else class="ref-empty">{{ $ui('完了条件はまだありません') }}</p>

    <!-- **追加はモーダルにしない**（5.5）。列挙するときは続けて何件も打つ。
         **送っている間は disabled ではなく readonly**——disabled はブラウザがフォーカスを外し、
         キーボードの人が次の1件を打てなくなる（9.1。pb-434）。二重送信は addDoD の busy で防ぐ -->
    <form v-if="canEdit" class="dod-add" @submit.prevent="addDoD">
      <input
        v-model="newDoD"
        type="text"
        class="dod-input"
        :placeholder="$ui('完了条件を追加…')"
        :aria-label="$ui('完了条件を追加')"
        :readonly="busy"
        :aria-busy="busy"
      />
      <button type="submit" class="secondary" :disabled="newDoD.trim() === '' || busy"> {{ $ui('追加') }} </button>
    </form>
    <p v-if="dodError" class="field-error" role="alert">{{ dodError }}</p>
  </section>

  <ConfirmDialog
    v-if="dodToDelete"
    :title="$ui('完了条件を削除しますか？')"
    :message="$ui('「{value0}」を削除します。元に戻せません。', { value0: dodToDelete.body })"
    :confirm-label="$ui('削除する')"
    danger
    :busy="busy"
    @cancel="dodToDelete = null"
    @confirm="runDeleteDoD"
  />
</template>

<style scoped src="./ticketDetailBlocks.css"></style>

<style scoped>
/* ── 完了条件（5.5「完了条件（DoD）」）。手順18b ─────────────── */

.dod-list {
  list-style: none;
}

.dod-row {
  display: flex;
  align-items: center;
  gap: var(--pb-space-2);
  min-width: 0;
  padding: var(--pb-space-1) var(--pb-space-2);
  border-radius: var(--pb-radius);
}

.dod-row:hover {
  background: var(--pb-hover);
}

.dod-check {
  flex: none;
  margin: 0;
}

/* **主役には `flex: 1 1 auto` と `min-width` を添える**（6.7）。
   添えないと `flex: none` のチェックと `[削除]` が残って本文が先に潰れる */
.dod-body {
  flex: 1 1 auto;
  min-width: 6em;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 13px;
  text-align: left;
  /* **折り返す。** 完了条件は文であって識別子ではないので、省略すると読めない */
  overflow-wrap: anywhere;
}

.dod-body.editable {
  cursor: text;
}

.dod-body.editable:hover {
  text-decoration: underline dotted;
}

/* 満たしたものは淡くする。**取り消し線は引かない**——条件は「消えた」のではなく
   「満たされた」であり、後から読み返す対象として残る */
.dod-body.satisfied {
  color: var(--pb-text-muted);
}

.dod-input {
  flex: 1 1 auto;
  min-width: 6em;
  height: 30px;
  padding: 0 var(--pb-space-2);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  background: var(--pb-bg);
  color: inherit;
  font: inherit;
  font-size: 13px;
}

.dod-add {
  display: flex;
  align-items: center;
  gap: var(--pb-space-2);
  min-width: 0;
  margin-top: var(--pb-space-2);
  /* 一覧の行と左端をそろえる（行は `padding` を持つ） */
  padding: 0 var(--pb-space-2);
}
</style>
