<script setup lang="ts">
import { uiText } from '../locales/ui'
/**
 * チケット詳細の「コード」と「参考リンク」（`GuiDesign.md` 5.5「コードと参考リンク」、
 * `ApiDesign.md` 9.10.2）。`TicketDetailPane` から切り出した（pb-429）。
 *
 * 0件のときの扱いは2つで違う——**コードは見出しごと出さず**（画面から追加できず、
 * 空の枠は何もできない箱になる）、**参考リンクは常に出す**（`[+ 追加]` が
 * このセクションへの唯一の入口で、隠すと機能へ到達できない）。
 *
 * 詳細の状態（`ticket`・`busy`）は詳細と共有する（`ticketDetailContext.ts`）。
 * `[⋯]` の「参考リンクを追加」は詳細が `openNew()` を呼ぶ。
 */
import { computed, ref } from 'vue'

import ConfirmDialog from './ConfirmDialog.vue'
import ReferenceModal from './ReferenceModal.vue'
import * as referencesApi from '../api/references'
import { codeSummary, docSummary } from '../api/references'
import type { TicketReference } from '../api/references'
import { isWebUrl } from '../lib/url'
import type { TicketDetailContext } from './ticketDetailContext'

const props = defineProps<{
  ctx: TicketDetailContext
  projectKey: string
  canEdit: boolean
}>()

const ctx = props.ctx
const { ticket, busy, toApiError } = ctx

/**
 * セクションは `kind` で分ける。**一覧は1本で返る**ので、ここで振り分ける。
 *
 * サーバが `kind` 昇順・同じ `kind` の中は `sort_order` → `created_at` の
 * 昇順で返す（9.10.2）ので、**画面で並べ替え直さない**。
 */
const codeRefs = computed(() =>
  (ticket.value?.references ?? []).filter((r) => r.kind === 'code'),
)
const docRefs = computed(() => (ticket.value?.references ?? []).filter((r) => r.kind === 'doc'))

/** 追加・編集のモーダル。`null` を渡すと新規、参照を渡すと編集（5.5） */
const refModal = ref<{ target: TicketReference | null } | null>(null)
const refErrors = ref<Record<string, string>>({})
/** 削除の確認（6.3）。**どちらの `kind` も人が入れ直せるとは限らない** */
const refToDelete = ref<TicketReference | null>(null)

function openNewReference(): void {
  refErrors.value = {}
  refModal.value = { target: null }
}

function openEditReference(ref: TicketReference): void {
  refErrors.value = {}
  refModal.value = { target: ref }
}

/**
 * 追加・更新を確定する。
 *
 * **詳細を取り直さない**（6.4「サーバ応答後に反映する」）。応答の1件を手元の
 * 配列へ入れるだけで足りる——**参照の増減は親チケットの `version` も
 * `updated_at` も動かさない**ので（9.10.2）、持ち回っている `version` に
 * 影響しない。
 */
async function saveReference(
  body: { url: string; label: string | null; note: string | null },
): Promise<void> {
  const t = ticket.value
  const modal = refModal.value
  if (t === null || modal === null) return

  busy.value = true
  refErrors.value = {}
  try {
    if (modal.target === null) {
      const created = await referencesApi.createReference(props.projectKey, t.seq, {
        kind: 'doc',
        url: body.url,
        label: body.label,
        note: body.note,
      })
      applyReference(created)
    } else {
      const updated = await referencesApi.updateReference(
        props.projectKey,
        t.seq,
        modal.target.id,
        { url: body.url, label: body.label, note: body.note },
      )
      applyReference(updated)
    }
    refModal.value = null
  } catch (e) {
    const err = toApiError(e)
    if (err.details.length > 0) {
      // 欄に紐づく誤りはモーダルの中へ返す（6.4）
      refErrors.value = Object.fromEntries(err.details.map((d) => [d.field, d.message]))
    } else {
      refModal.value = null
      ctx.fail('references', err.message)
    }
  } finally {
    busy.value = false
  }
}

async function runDeleteReference(): Promise<void> {
  const t = ticket.value
  const target = refToDelete.value
  if (t === null || target === null) return

  busy.value = true
  try {
    await referencesApi.deleteReference(props.projectKey, t.seq, target.id)
    t.references = t.references.filter((r) => r.id !== target.id)
    ctx.updated(t)
  } catch (e) {
    ctx.fail('references', toApiError(e).message)
  } finally {
    refToDelete.value = null
    busy.value = false
  }
}

/**
 * 応答の1件を手元へ反映する。**並び順の規則はサーバのもの**（9.10.2）なので、
 * 追加のときは同じ規則でその場に差し込む。
 */
function applyReference(ref: TicketReference): void {
  const t = ticket.value
  if (t === null) return
  const i = t.references.findIndex((r) => r.id === ref.id)
  if (i >= 0) {
    t.references[i] = ref
  } else {
    t.references = [...t.references, ref].sort(compareReferences)
  }
  ctx.updated(t)
}

/** `kind` 昇順 → `sort_order` → `created_at`（9.10.2 と同じ順序）。 */
function compareReferences(a: TicketReference, b: TicketReference): number {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
}

/** 削除の確認文（6.3）。**誰も締め出さないので1行でよい** */
const deleteReferenceMessage = computed(() => {
  const r = refToDelete.value
  if (r === null) return ''
  const what = r.kind === 'code' ? uiText("コード") : uiText("参考リンク")
  const summary = r.kind === 'code' ? codeSummary(r) : docSummary(r)
  const head = uiText("{value0}「{value1}」を削除します。元に戻せません。", { value0: what, value1: summary })
  // **code は画面から入れ直せない**（追加の導線を持たない。5.5）
  return r.kind === 'code'
    ? uiText("{value0}\nコードは画面から追加できないため、消すと入れ直せません。", { value0: head })
    : head
})

defineExpose({ openNew: openNewReference })
</script>

<template>
  <!-- コード（5.5「コードと参考リンク」）。**画面に追加を置かない**——
       この欄はエージェントの作業記録で、人が手で書くものではない。
       **0件なら見出しごと出さない**（何もできない空の箱になるため） -->
  <section v-if="codeRefs.length > 0" class="block">
    <h3 class="block-title">{{ $ui('コード') }}</h3>
    <ul class="refs">
      <li v-for="r in codeRefs" :key="r.id" class="ref-row">
        <!-- `url` があればリンク。**ブラウザで開けるものだけ**（5.5） -->
        <a
          v-if="isWebUrl(r.url)"
          class="ref-main ref-link"
          :href="r.url ?? undefined"
          target="_blank"
          rel="noopener noreferrer"
        >
          <code class="ref-code">{{ codeSummary(r) }}</code>
          <span class="ref-external" aria-hidden="true">↗</span>
        </a>
        <span v-else class="ref-main">
          <code class="ref-code">{{ codeSummary(r) }}</code>
        </span>
        <span v-if="r.label" class="ref-label">{{ r.label }}</span>
        <button
          v-if="canEdit"
          type="button"
          class="ref-action ref-danger"
          @click="refToDelete = r"
        > {{ $ui('削除') }} </button>
      </li>
    </ul>
  </section>

  <!-- 参考リンク（5.5）。**0件でも常に出す**——`[+ 追加]` がこのセクションへの
       唯一の入口であり、隠すと機能へ到達できない -->
  <section class="block">
    <div class="block-head">
      <h3 class="block-title">{{ $ui('参考リンク') }}</h3>
      <button
        v-if="canEdit"
        type="button"
        class="block-add"
        @click="openNewReference"
      > {{ $ui('+ 追加') }} </button>
    </div>
    <ul v-if="docRefs.length > 0" class="refs">
      <li v-for="r in docRefs" :key="r.id" class="ref-row">
        <a
          v-if="isWebUrl(r.url)"
          class="ref-main ref-link"
          :href="r.url ?? undefined"
          target="_blank"
          rel="noopener noreferrer"
        >
          <span class="ref-text">{{ docSummary(r) }}</span>
          <span class="ref-external" aria-hidden="true">↗</span>
        </a>
        <!-- SSH 形式などブラウザから開けないものは**文字列として出す**
             （コピーできる状態にとどめる。5.5 / 5.9.1） -->
        <span v-else class="ref-main">
          <span class="ref-text">{{ docSummary(r) }}</span>
        </span>
        <span v-if="r.note" class="ref-label">{{ r.note }}</span>
        <template v-if="canEdit">
          <button type="button" class="ref-action" @click="openEditReference(r)"> {{ $ui('編集') }} </button>
          <button type="button" class="ref-action ref-danger" @click="refToDelete = r"> {{ $ui('削除') }} </button>
        </template>
      </li>
    </ul>
    <p v-else class="ref-empty">{{ $ui('参考リンクはまだありません') }}</p>
    <p v-if="ctx.errorFor('references')" class="field-error" role="alert">
      {{ ctx.errorFor('references') }}
    </p>
  </section>

  <ReferenceModal
    v-if="refModal"
    :reference="refModal.target"
    :busy="busy"
    :field-errors="refErrors"
    @close="refModal = null"
    @save="saveReference"
  />

  <ConfirmDialog
    v-if="refToDelete"
    :title="refToDelete.kind === 'code' ? $ui('コードを削除しますか？') : $ui('参考リンクを削除しますか？')"
    :message="deleteReferenceMessage"
    :confirm-label="$ui('削除する')"
    danger
    :busy="busy"
    @cancel="refToDelete = null"
    @confirm="runDeleteReference"
  />
</template>

<style scoped src="./ticketDetailBlocks.css"></style>

<style scoped>
/* ── コードと参考リンク（5.5）。手順17c ─────────────────────── */

.refs {
  list-style: none;
}

.ref-row {
  display: flex;
  align-items: center;
  gap: var(--pb-space-2);
  min-width: 0;
  padding: var(--pb-space-1) var(--pb-space-2);
  border-radius: var(--pb-radius);
}

.ref-row:hover {
  background: var(--pb-hover);
}

/* **主役には `flex: 1 1 auto` と `min-width` を必ず添える**（`GuiDesign.md` 6.7）。
   書かないと `0 1 auto` になり、`flex: none` の操作を残したまま本体が潰れる */
.ref-main {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--pb-space-1);
  min-width: 8em;
  overflow: hidden;
}

.ref-link {
  color: inherit;
  text-decoration: none;
}

.ref-link:hover {
  text-decoration: underline;
}

.ref-code {
  overflow: hidden;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.ref-text {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.ref-external {
  flex: none;
  color: var(--pb-text-muted);
  font-size: 11px;
}

/* ラベル・メモは補助。**本体より先に縮む**ように `0 1 auto` にしてある */
.ref-label {
  flex: 0 1 auto;
  overflow: hidden;
  color: var(--pb-text-muted);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
