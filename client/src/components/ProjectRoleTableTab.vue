<script setup lang="ts">
/**
 * プロジェクト設定の「ロールと権限」タブ（`GuiDesign.md` 5.9.7、`Design.md` 6.4.7）。
 *
 * ロール × 情報の種類の表。**列と段階はサーバの応答（`columns`）から組み、写しを持たない。**
 * 選べない段階（付与の上限・組み合わせ）は選択肢を無効にするが、表示のためだけであって、
 * 判定の正本はサーバ（`PUT`）である。
 */
import { computed, onMounted, ref } from 'vue'

import { ApiError } from '../api/client'
import * as roleTableApi from '../api/roleTable'
import type { RoleTable, RoleTableColumn, RoleTableRow } from '../api/roleTable'
import { uiText } from '../locales/ui'

const props = defineProps<{
  projectKey: string
  /** 呼び出し元のこのプロジェクトでの実効権限（`GET /projects/:key` の `my_permissions`）。 */
  myPermissions: readonly string[]
}>()

const table = ref<RoleTable | null>(null)
const draft = ref<Record<string, Record<string, string>>>({})
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const saved = ref(false)

function copyCells(t: RoleTable): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const row of t.rows) out[row.role_key] = { ...row.cells }
  return out
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const t = await roleTableApi.getRoleTable(props.projectKey)
    table.value = t
    draft.value = copyCells(t)
  } catch (e) {
    error.value = e instanceof Error ? e.message : uiText('表を読み込めませんでした')
  } finally {
    loading.value = false
  }
}
onMounted(load)

// 他の列が依存する「チケット」の列（API の列キー。ApiDesign.md 5.9.1）
const ticketColumn = computed(() => table.value?.columns.find((c) => c.key === 'ticket'))

function levelPermissions(col: RoleTableColumn, level: string): readonly string[] {
  return col.levels.find((l) => l.key === level)?.permissions ?? []
}

/** 列の最低の段階（なし／不可）。 */
function lowest(col: RoleTableColumn): string {
  return col.levels[0]?.key ?? ''
}

function ticketHidden(role: string): boolean {
  const t = ticketColumn.value
  return t !== undefined && draft.value[role]?.[t.key] === lowest(t)
}

/**
 * その段階を選べるか（表示だけ）。①付与の上限：今の段階から変えて増える・減る権限を自分が持つこと
 * ②組み合わせ：チケットを見られない行では、依存する列は最低の段階だけ。
 */
function levelIndex(col: RoleTableColumn, level: string | undefined): number {
  return col.levels.findIndex((l) => l.key === level)
}

/** 上限の列（`capped_by`）の、その行でのいまの段階の高さ。上限が無ければ制限しない */
function capIndex(role: string, col: RoleTableColumn): number {
  const cap = col.capped_by ? table.value?.columns.find((c) => c.key === col.capped_by) : undefined
  return cap ? levelIndex(cap, draft.value[role]?.[cap.key]) : Number.MAX_SAFE_INTEGER
}

function selectable(row: RoleTableRow, col: RoleTableColumn, level: string): boolean {
  if (col.requires_ticket_view && ticketHidden(row.role_key) && level !== lowest(col)) return false
  // ③上限：文書（内部・限定）は文書（一般）より高い段階にできない（Design.md 6.4.7）
  if (levelIndex(col, level) > capIndex(row.role_key, col)) return false
  const now = levelPermissions(col, row.cells[col.key] ?? lowest(col))
  const next = levelPermissions(col, level)
  const changed = [...now.filter((p) => !next.includes(p)), ...next.filter((p) => !now.includes(p))]
  return changed.every((p) => props.myPermissions.includes(p))
}

const loweredNote = ref(false)

function change(row: RoleTableRow, col: RoleTableColumn, level: string): void {
  const cells = draft.value[row.role_key]
  if (!cells) return
  cells[col.key] = level
  saved.value = false
  // 上限の列を下げたら、それに従う列も同じ段階まで一緒に下げる（GuiDesign.md 5.9.7）
  for (const c of table.value?.columns ?? []) {
    if (c.capped_by === col.key && levelIndex(c, cells[c.key]) > levelIndex(col, level)) {
      cells[c.key] = c.levels[levelIndex(col, level)]?.key ?? lowest(c)
    }
  }
  // チケットを「なし」にしたら、依存する列も一緒に最低の段階へ下げる（GuiDesign.md 5.9.7）
  if (table.value && ticketColumn.value?.key === col.key && level === lowest(col)) {
    for (const c of table.value.columns) {
      if (c.requires_ticket_view && cells[c.key] !== lowest(c)) {
        cells[c.key] = lowest(c)
        loweredNote.value = true
      }
    }
  }
}

function differsFromDefault(row: RoleTableRow, col: RoleTableColumn): boolean {
  return draft.value[row.role_key]?.[col.key] !== row.defaults[col.key]
}

function rowAdjusted(row: RoleTableRow): boolean {
  return table.value?.columns.some((c) => differsFromDefault(row, c)) ?? false
}

function resetRow(row: RoleTableRow): void {
  draft.value[row.role_key] = { ...row.defaults }
  saved.value = false
}

/**
 * 憲章を隠す警告（`Design.md` 6.4.8、`GuiDesign.md` 5.9.7）。文書の列を「なし」へ下げて、
 * その区分に憲章（パックに載る文書）があるとき。保存は止めない。
 */
const charterWarnings = computed(() => {
  const out: string[] = []
  for (const row of table.value?.rows ?? []) {
    for (const col of table.value?.columns ?? []) {
      const n = col.pack_documents ?? 0
      if (n === 0 || row.cells[col.key] === lowest(col) || draft.value[row.role_key]?.[col.key] !== lowest(col)) continue
      out.push(uiText('{value0}は、{value1}の憲章 {value2} 件を見られなくなります。{value0}の人のエージェントは、その規約を知らずに動きます', {
        value0: uiText(row.display_name), value1: uiText(col.label), value2: n,
      }))
    }
  }
  return out
})

const dirtyRows = computed(() =>
  (table.value?.rows ?? []).filter((row) =>
    table.value!.columns.some((c) => draft.value[row.role_key]?.[c.key] !== row.cells[c.key])),
)

async function save(): Promise<void> {
  if (!table.value || dirtyRows.value.length === 0) return
  saving.value = true
  error.value = ''
  saved.value = false
  const messages: string[] = []
  for (const row of dirtyRows.value) {
    try {
      const next = await roleTableApi.putRoleTableRow(props.projectKey, row.role_key, { ...draft.value[row.role_key] })
      const updated = next.rows.find((r) => r.role_key === row.role_key)
      table.value = next
      // 保存した行はサーバの値に、まだ保存していない行は手元の値のまま
      if (updated) draft.value[row.role_key] = { ...updated.cells }
    } catch (e) {
      messages.push(`${uiText(row.display_name)}：${e instanceof ApiError || e instanceof Error ? e.message : String(e)}`)
      // 失敗した行はサーバの値に戻す
      draft.value[row.role_key] = { ...row.cells }
    }
  }
  saving.value = false
  if (messages.length > 0) error.value = messages.join(' ／ ')
  else {
    saved.value = true
    loweredNote.value = false
  }
}
</script>

<template>
  <div class="blocks" role="tabpanel">
    <section class="block">
      <h2 class="block-title">{{ $ui('ロールと権限') }}</h2>
      <p class="hint">
        {{ $ui('ⓘ ロールごとに、このプロジェクトで見られるもの・編集できるものを調整します。担当の変更・クローズ・削除・設定などの管理の操作は、ロールのまま変わりません') }}
      </p>

      <p v-if="loading" class="hint" aria-live="polite">{{ $ui('読み込み中…') }}</p>
      <p v-if="error" class="field-error" role="alert">{{ error }}</p>

      <div v-if="table" class="scroll">
        <table class="role-table">
          <thead>
            <tr>
              <th scope="col" class="role-col">{{ $ui('ロール') }}</th>
              <th v-for="col in table.columns" :key="col.key" scope="col">{{ $ui(col.label) }}</th>
              <th scope="col" class="action-col"><span class="visually-hidden">{{ $ui('操作') }}</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in table.rows" :key="row.role_key" :data-role="row.role_key">
              <th scope="row" class="role-col">{{ $ui(row.display_name) }}</th>
              <td v-for="col in table.columns" :key="col.key" :data-col="col.key">
                <span class="cell">
                  <span
                    class="mark"
                    :class="{ on: differsFromDefault(row, col) }"
                    :title="differsFromDefault(row, col) ? $ui('既定から変えたマス') : undefined"
                    aria-hidden="true"
                  >●</span>
                  <select
                    v-if="row.editable"
                    :value="draft[row.role_key]?.[col.key]"
                    :disabled="saving"
                    :aria-label="`${$ui(row.display_name)} ${$ui(col.label)}`"
                    @change="change(row, col, ($event.target as HTMLSelectElement).value)"
                  >
                    <option
                      v-for="lv in col.levels"
                      :key="lv.key"
                      :value="lv.key"
                      :disabled="!selectable(row, col, lv.key) && lv.key !== draft[row.role_key]?.[col.key]"
                    >{{ $ui(lv.label) }}</option>
                  </select>
                  <span v-else class="fixed">
                    {{ $ui(col.levels.find((l) => l.key === row.cells[col.key])?.label ?? '') }}
                  </span>
                </span>
              </td>
              <td class="action-col">
                <button
                  v-if="row.editable && rowAdjusted(row)"
                  type="button"
                  class="link"
                  :disabled="saving"
                  @click="resetRow(row)"
                >{{ $ui('既定に戻す') }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p v-for="w in charterWarnings" :key="w" class="field-warning" role="status" data-testid="charter-warning">⚠ {{ w }}</p>

      <p v-if="loweredNote" class="hint" role="status">
        {{ $ui('チケットを見られないロールは、起票・予定・活動履歴・エージェントも使えません') }}
      </p>

      <div v-if="table" class="foot">
        <span class="legend"><span class="mark on" aria-hidden="true">●</span> {{ $ui('既定から変えたマス') }}</span>
        <span v-if="saved" class="saved" role="status">{{ $ui('保存しました') }}</span>
        <button type="button" class="primary" :disabled="saving || dirtyRows.length === 0" @click="save">
          {{ saving ? $ui('保存中…') : $ui('保存') }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.blocks {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-4);
  /* 文書の区分で列が10になった（Design.md 6.4.8）。1280px の窓で横スクロールせずに収める */
  max-width: 1040px;
  min-width: 0;
}

.block {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-4);
  padding: var(--pb-space-4);
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-radius);
  background: var(--pb-surface);
  min-width: 0;
}

.block-title {
  font-size: 14px;
  font-weight: 600;
}

.hint {
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.field-error {
  margin: 0;
  color: var(--pb-danger-text);
  font-size: 13px;
}

/* 憲章を隠す警告（Design.md 6.4.8）。止めはしないので、誤りの赤ではなく注意の黄にする */
.field-warning {
  margin: 0;
  padding: var(--pb-space-2) var(--pb-space-3);
  border: 1px solid var(--pb-warning-border);
  border-radius: var(--pb-radius);
  background: var(--pb-warning-bg);
  color: var(--pb-text);
  font-size: 13px;
}

/* 狭い窓では表だけを横にスクロールする。ページ全体は溢れさせない（GuiDesign.md 5.9.7） */
.scroll {
  /* 見出しの visually-hidden（absolute）の基準にする。無いと枠の外へ出てページを広げる */
  position: relative;
  overflow-x: auto;
  max-width: 100%;
}

.role-table {
  border-collapse: collapse;
  font-size: 13px;
  white-space: nowrap;
}

.role-table th,
.role-table td {
  padding: var(--pb-space-2);
  border-bottom: 1px solid var(--pb-line);
  text-align: left;
}

/* 見出しは折り返す（「文書（一般）」が列の幅を決めないように）。マスの幅は選択の幅で決まる */
.role-table thead th {
  color: var(--pb-text-muted);
  font-weight: 600;
  white-space: normal;
  vertical-align: bottom;
  min-width: 4em;
}

/* ロールの列は固定する */
.role-col {
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--pb-surface);
  font-weight: 600;
}

.cell {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.mark {
  visibility: hidden;
  color: var(--pb-accent);
  font-size: 9px;
}

.mark.on {
  visibility: visible;
}

.fixed {
  color: var(--pb-text-muted);
}

.action-col {
  min-width: 6em;
}

.link {
  border: none;
  background: none;
  padding: 0;
  color: var(--pb-accent);
  cursor: pointer;
  font-size: 13px;
}

.foot {
  display: flex;
  align-items: center;
  gap: var(--pb-space-3);
  justify-content: flex-end;
  flex-wrap: wrap;
}

.legend {
  margin-right: auto;
  color: var(--pb-text-muted);
  font-size: 12px;
}

.saved {
  color: var(--pb-text-muted);
  font-size: 13px;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
</style>
