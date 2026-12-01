<script setup lang="ts">
/**
 * チケット削除の確認（`GuiDesign.md` 6.3。`ApiDesign.md` 9.5.3）。
 *
 * **削除は部分木ごと消える。** 配下（子・孫…）が1件以上あれば、チケットの ID
 * （`pb-12`）の入力を要求する——子を畳んでいると消える範囲が画面から見えず、戻せない。
 * 配下が無ければ、件数の確認だけで押せる（1件だけで、誰も締め出さない）。
 *
 * **配下の件数は親が数えて渡す**（`descendants`）。`null` は数えられなかったことを表し、
 * 件数の代わりに「配下も一緒に削除されます」と出して ID の入力を要求する（少なく見せない）。
 * `counting` のあいだは押せない。
 *
 * 作りはプロジェクト削除（`DeleteProjectDialog`）と同じ。ID と完全に一致したときだけ押せる。
 * **サーバは ID を照合しない**——確認は画面の受け持ちである（9.5.3）。
 */
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'

import Modal from './Modal.vue'
import { onEnterCommit } from './ticketDetailContext'

const props = withDefaults(
  defineProps<{
    /** 完全形の ID（`pb-12`）。入力と照らし合わせる */
    fullId: string
    title: string
    /** 配下（全子孫）の件数。`null` は数えられなかった */
    descendants: number | null
    /** 件数を数えている途中 */
    counting?: boolean
    /** 実行中。ボタンを止めて二重送信を防ぐ */
    busy?: boolean
  }>(),
  { counting: false, busy: false },
)

const emit = defineEmits<{ confirm: []; cancel: [] }>()

const typed = ref('')

/** 配下があるか、数えられなかったときは ID の入力を求める */
const needsId = computed(() => !props.counting && props.descendants !== 0)

/** 前後の空白だけは落とす（コピー＆ペーストで紛れ込むため） */
const matched = computed(() => typed.value.trim() === props.fullId)

const canConfirm = computed(() => !props.busy && !props.counting && (!needsId.value || matched.value))

const idInput = useTemplateRef<HTMLInputElement>('idInput')
const cancelButton = useTemplateRef<HTMLButtonElement>('cancelButton')

/**
 * フォーカスの置き場（`GuiDesign.md` 9.2）。`Modal` は本文の最初の入力へ置くが、
 * 配下を数えている間は ID の欄がまだ無く、見出しの ✕ に落ちる。
 * **数えている間と、ID が要らないときは［キャンセル］**——取り消せない操作の側に
 * 既定のフォーカスを置かない。**ID の欄が出たら、その欄へ移す。**
 *
 * `Modal` の onMounted（子）が先に走るので、ここで置き直したものが残る。
 */
onMounted(async () => {
  await nextTick()
  if (needsId.value) idInput.value?.focus()
  else cancelButton.value?.focus()
})

watch(needsId, async (now) => {
  if (!now) return
  await nextTick()
  idInput.value?.focus()
})
</script>

<template>
  <Modal :title="$ui('チケットを削除しますか？')" @close="emit('cancel')">
    <div class="body">
      <p class="lead">{{ $ui('{value0}「{value1}」を削除します。元に戻せません。', { value0: fullId, value1: title }) }}</p>

      <p v-if="counting" class="muted" data-testid="delete-counting">{{ $ui('配下のチケットを数えています…') }}</p>
      <!-- warning は「面」で表す（8.4.1）。文字色はベースのまま -->
      <p v-else-if="descendants === null" class="warn" data-testid="delete-descendants">
        {{ $ui('⚠ 配下のチケット（子・孫…）も一緒に削除されます。') }}
      </p>
      <p v-else-if="descendants > 0" class="warn" data-testid="delete-descendants">
        {{ $ui('⚠ 配下のチケット {value0}件（子・孫…）も一緒に削除されます。', { value0: descendants }) }}
      </p>

      <label v-if="needsId" class="field">
        <span class="label"> {{ $ui('確認のため、チケットの ID') }} <code>{{ fullId }}</code> {{ $ui('を入力してください') }} </span>
        <input
          ref="idInput"
          v-model="typed"
          type="text"
          name="confirm_ticket_id"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :disabled="busy"
          @keydown.enter="onEnterCommit($event, () => canConfirm && emit('confirm'))"
        />
      </label>
    </div>

    <template #footer>
      <button ref="cancelButton" type="button" class="secondary" :disabled="busy" @click="emit('cancel')"> {{ $ui('キャンセル') }} </button>
      <button type="button" class="danger" :disabled="!canConfirm" @click="emit('confirm')"> {{ $ui('削除する') }} </button>
    </template>
  </Modal>
</template>

<style scoped>
.body {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-4);
}

.lead,
.muted {
  margin: 0;
  line-height: 1.7;
}

.muted {
  color: var(--pb-text-muted);
  font-size: 13px;
}

.warn {
  margin: 0;
  padding: var(--pb-space-2) var(--pb-space-3);
  border-left: 3px solid var(--pb-warning);
  background: var(--pb-warning-bg);
  color: var(--pb-text);
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-1);
}

.label {
  color: var(--pb-text-muted);
  font-size: 13px;
}

.label code {
  color: var(--pb-text);
}

input {
  height: 32px;
  padding: 0 var(--pb-space-3);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  background: var(--pb-bg);
}

input:disabled {
  background: var(--pb-surface);
}

button:disabled {
  cursor: default;
  opacity: 0.6;
}
</style>
