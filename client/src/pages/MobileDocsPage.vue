<script setup lang="ts">
import { vMaxChars } from '../lib/maxChars'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import ConfirmDialog from '../components/ConfirmDialog.vue'
import BottomSheet from '../components/mobile/BottomSheet.vue'
import { ApiError } from '../api/client'
import * as docsApi from '../api/docs'
import type { Doc, DocClassification, DocTreeItem } from '../api/docs'
import { formatDateTime } from '../lib/datetime'
import { useLeaveGuard } from '../composables/useLeaveGuard'
import { renderMarkdown } from '../lib/markdown'
import { flattenDocs, HEADING_SELECTOR, indentOf, tocIndent, tocOf, wrapTables } from '../lib/mobileDocs'
import type { TocEntry } from '../lib/mobileDocs'
import { uiText } from '../locales/ui'
import { useAuthStore } from '../stores/auth'
import { useUiStore } from '../stores/ui'

/**
 * Docs のモバイル表示（`GuiDesign.md` 2.7.5「Docs」）。PC の `DocsPage`（5.10）と URL・API・権限を共有し、
 * 出し方だけを変える。ルートが `byView` で出し分ける（一覧 `/p/:key/docs` と本文 `/p/:key/docs/:path` は
 * 同じ部品）。
 *
 * - **一覧から本文へ進む。** iPad 横は一覧（390px）と本文を並べる（2.7.3）
 * - 本文は 16px。**表は表の中だけで横にスクロールする**（ページ全体を横に動かさない）
 * - 目次はシートで出し、押すとその見出しへ移る
 * - 編集は Markdown の全画面エディタ（`doc.edit`。PC と同じ）。`If-Match` を付けて送り、409 でも書いた内容を残す
 *
 * **読む＋本文の編集だけを出す。** 文書の作成・移動と改名・履歴・削除・掲載方法と区分の変更・木の並べ替え・
 * 別名で保存は PC の画面で扱う（末尾にそう1行出す）。
 */
const props = defineProps<{ projectKey: string }>()

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const ui = useUiStore()

const canEdit = computed(() => auth.canInProject(props.projectKey, 'doc.edit'))
const sideBySide = computed(() => ui.mobileLayout === 'tablet-landscape')

/** URL が持つ現在のパス（5.10「URL は本文側が持つ」）。`null` は一覧 */
const currentPath = computed(() => {
  const p = route.params.path
  const value = Array.isArray(p) ? p.join('/') : p
  return typeof value === 'string' && value !== '' ? value : null
})

const listShown = computed(() => sideBySide.value || currentPath.value === null)

function messageOf(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback
}

// ── 目次（10.2）────────────────────────────────────────────

const tree = ref<DocTreeItem[]>([])
const classifications = ref<DocClassification[]>([])
const treeLoaded = ref(false)
const treeError = ref<string | null>(null)

async function loadTree(): Promise<void> {
  treeError.value = null
  try {
    const list = await docsApi.listDocs(props.projectKey)
    tree.value = list.items
    classifications.value = list.classifications
  } catch (e) {
    treeError.value = messageOf(e, uiText('文書の一覧を取得できませんでした'))
  } finally {
    treeLoaded.value = true
  }
}

const rows = computed(() => flattenDocs(tree.value))
const byPath = computed(() => new Map(rows.value.map((r) => [r.item.path, r.item])))
const classLabels = computed(() => Object.fromEntries(classifications.value.map((c) => [c.key, c.label])))

watch(() => props.projectKey, () => void loadTree(), { immediate: true })

function docUrl(path: string): string {
  return `/p/${encodeURIComponent(props.projectKey)}/docs/${path}`
}

function openDoc(path: string): void {
  if (sideBySide.value) void router.replace(docUrl(path))
  else void router.push(docUrl(path))
}

// ── 本文（10.3）────────────────────────────────────────────

const doc = ref<Doc | null>(null)
const docLoading = ref(false)
const docError = ref<string | null>(null)
const bodyEl = useTemplateRef<HTMLElement>('bodyEl')
const topEl = useTemplateRef<HTMLElement>('topEl')

async function loadDoc(path: string | null): Promise<void> {
  closeEditor()
  tocOpen.value = false
  if (path === null) {
    doc.value = null
    docError.value = null
    return
  }
  docLoading.value = true
  docError.value = null
  try {
    doc.value = await docsApi.getDoc(props.projectKey, path)
    await nextTick()
    // 一覧で送った位置のまま本文が開かないよう、本文の頭へ戻す
    topEl.value?.scrollIntoView({ block: 'start' })
  } catch (e) {
    doc.value = null
    docError.value = messageOf(e, uiText('文書を取得できませんでした'))
  } finally {
    docLoading.value = false
  }
}

/** 描いた本文。**表は箱で包み、表の中だけを横に送る**（2.7.5） */
const bodyHtml = computed(() => (doc.value === null ? '' : wrapTables(renderMarkdown(doc.value.body_md))))

const children = computed<DocTreeItem[]>(() => (doc.value === null ? [] : (byPath.value.get(doc.value.path)?.children ?? [])))

const updatedLine = computed(() => {
  const d = doc.value
  if (d === null) return ''
  const when = formatDateTime(d.updated_at)
  return d.updated_by
    ? uiText('v{value0}・{value1} 更新（{value2}）', { value0: d.version, value1: when, value2: d.updated_by.display_name })
    : uiText('v{value0}・{value1} 更新', { value0: d.version, value1: when })
})

// ── 目次のシート ─────────────────────────────────────────────

const toc = ref<TocEntry[]>([])
const tocOpen = ref(false)

function headingEls(): HTMLElement[] {
  return Array.from(bodyEl.value?.querySelectorAll<HTMLElement>(HEADING_SELECTOR) ?? [])
}

watch(bodyHtml, async () => {
  await nextTick()
  toc.value = tocOf(headingEls())
})

async function jumpTo(entry: TocEntry): Promise<void> {
  tocOpen.value = false
  await nextTick()
  headingEls()[entry.index]?.scrollIntoView({ block: 'start' })
}

// ── 全画面のエディタ（10.4）─────────────────────────────────

const editorOpen = ref(false)
const draft = ref('')
const changeReason = ref('')
const saving = ref(false)
const saveError = ref<ApiError | null>(null)
const conflict = computed(() => saveError.value?.status === 409)

function openEditor(): void {
  if (doc.value === null || !canEdit.value) return
  draft.value = doc.value.body_md
  changeReason.value = ''
  saveError.value = null
  editorOpen.value = true
}

function closeEditor(): void {
  editorOpen.value = false
  saveError.value = null
}

/** 送っている保存。離れる前の判定は、これが終わるのを待ってから行う（5.10「書きかけのまま離れるとき」） */
let inFlight: Promise<void> | null = null

function save(): Promise<void> {
  if (saving.value) return inFlight ?? Promise.resolve()
  inFlight = send().finally(() => {
    inFlight = null
  })
  return inFlight
}

async function send(): Promise<void> {
  const d = doc.value
  if (d === null) return
  if (draft.value === d.body_md) {
    // 変えていなければ送らない（版を動かさない）
    closeEditor()
    return
  }
  saving.value = true
  saveError.value = null
  try {
    // `If-Match` には直前の応答の `version` を使う。`change_reason` は空なら送らない（PC と同じ）
    const reason = changeReason.value.trim()
    doc.value = await docsApi.updateDoc(props.projectKey, d.path, d.version, {
      body_md: draft.value,
      ...(reason === '' ? {} : { change_reason: reason }),
    })
    editorOpen.value = false
    // 目次の `updated_at` と `version` も動いている
    void loadTree()
  } catch (e) {
    // **書いた内容を捨てない**（5.10「競合したとき」）。409 でも `draft` はそのまま
    saveError.value =
      e instanceof ApiError ? e : new ApiError({ status: 0, code: 'internal_error', message: uiText('保存できませんでした') })
  } finally {
    saving.value = false
  }
}

/** 409 のあと、サーバの最新を取り込む。**書いていた内容は捨てる**（押した人が選ぶ） */
async function reloadLatest(): Promise<void> {
  const d = doc.value
  if (d === null) return
  try {
    doc.value = await docsApi.getDoc(props.projectKey, d.path)
    draft.value = doc.value.body_md
    saveError.value = null
  } catch (e) {
    saveError.value = e instanceof ApiError ? e : null
  }
}
// ── 書きかけのまま離れるとき（5.10。PC と同じ）──────────────────

/** 書きかけか。エディタを開いていて、本文か更新理由が開いたときの値と違う。409 を出している間も書きかけ */
const dirty = computed(
  () => editorOpen.value && doc.value !== null && (draft.value !== doc.value.body_md || changeReason.value !== '' || conflict.value),
)

/** 端末の戻る操作はブラウザの戻ると同じ経路（ルータの移動）で止める */
const leave = useLeaveGuard({
  dirty: () => dirty.value,
  settle: () => inFlight ?? Promise.resolve(),
  stays: (to, from) => to.path === from.path,
})

// 宣言をすべて済ませてから最初の取得を走らせる（loadDoc は目次のシートとエディタの状態を畳む）
watch(currentPath, (path) => void loadDoc(path), { immediate: true })
</script>

<template>
  <div class="mdocs" :class="{ side: sideBySide }" data-testid="mobile-docs">
    <Teleport defer to="#pb-mobile-actions">
      <template v-if="doc && currentPath !== null">
        <button
          v-if="toc.length > 0"
          type="button"
          class="ib"
          :aria-label="$ui('目次')"
          data-testid="docs-toc"
          @click="tocOpen = true"
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
            <path d="M4 6h16M7 11h13M7 16h13M4 21h16" />
          </svg>
        </button>
        <button v-if="canEdit" type="button" class="ib" :aria-label="$ui('文書を直す')" data-testid="docs-edit" @click="openEditor">
          <svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M11.5 2.5 13.5 4.5 5.5 12.5 2.5 13.5 3.5 10.5z" />
          </svg>
        </button>
      </template>
    </Teleport>

    <!-- 一覧 -->
    <section v-show="listShown" class="list-pane" data-testid="docs-list">
      <p v-if="treeError" class="error" role="alert">{{ treeError }}</p>
      <div v-else-if="treeLoaded && rows.length === 0" class="empty" data-testid="docs-empty">
        <p>{{ $ui('文書がまだありません') }}</p>
        <p v-if="canEdit" class="sub">{{ $ui('文書は PC版の画面で追加できます') }}</p>
      </div>
      <div v-else class="group">
        <button
          v-for="r in rows"
          :key="r.item.id"
          type="button"
          class="row"
          :class="{ selected: currentPath === r.item.path }"
          :style="{ paddingLeft: `${14 + indentOf(r.depth)}px` }"
          :aria-current="currentPath === r.item.path ? 'page' : undefined"
          :data-testid="`docs-row-${r.item.path}`"
          @click="openDoc(r.item.path)"
        >
          <svg class="ic" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
            <path d="M6.5 3.5h7.5l4 4v13h-11.5z M14 3.5v4h4M9.5 12h5.5M9.5 16h5.5" />
          </svg>
          <span class="lab">
            <span class="t">{{ r.item.title }}</span>
            <small>{{ r.item.path }}</small>
          </span>
          <span v-if="r.item.classification !== 'general'" class="cls">{{ classLabels[r.item.classification] ?? r.item.classification }}</span>
          <span class="v">v{{ r.item.version }}</span>
          <svg class="chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="m9 6 6 6-6 6" />
          </svg>
        </button>
      </div>
    </section>

    <!-- 本文 -->
    <section v-if="currentPath !== null" class="body-pane" data-testid="docs-body-pane">
      <div ref="topEl" class="top"></div>
      <p v-if="docError" class="error" role="alert" data-testid="docs-error">{{ docError }}</p>
      <p v-else-if="docLoading && !doc" class="muted">{{ $ui('読み込み中…') }}</p>
      <article v-else-if="doc" class="doc" data-testid="docs-doc">
        <p class="meta" data-testid="docs-meta">
          {{ updatedLine }}
          <span v-if="doc.classification !== 'general'" class="cls">{{ classLabels[doc.classification] ?? doc.classification }}</span>
        </p>
        <h2 class="title" data-testid="docs-title">{{ doc.title }}</h2>
        <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown が DOMPurify を通す -->
        <div ref="bodyEl" class="md" data-testid="docs-body" v-html="bodyHtml"></div>
        <p v-if="doc.body_md === ''" class="muted">{{ $ui('本文はまだありません') }}</p>

        <section v-if="children.length > 0" class="children" data-testid="docs-children">
          <h2>{{ $ui('配下の文書') }}</h2>
          <button v-for="c in children" :key="c.id" type="button" class="child" @click="openDoc(c.path)">→ {{ c.title }}</button>
        </section>

        <p class="pc-note">{{ $ui('文書の作成・移動と改名・履歴・削除・掲載方法と区分の変更は、PC版の画面で扱います') }}</p>
      </article>
    </section>

    <BottomSheet v-if="tocOpen" :title="$ui('目次')" @close="tocOpen = false">
      <nav class="toc" data-testid="docs-toc-sheet">
        <button
          v-for="e in toc"
          :key="e.index"
          type="button"
          class="toc-item"
          :class="`lv${e.level}`"
          :style="{ paddingLeft: `${12 + tocIndent(toc, e)}px` }"
          @click="jumpTo(e)"
        >
          {{ e.text }}
        </button>
      </nav>
    </BottomSheet>

    <Teleport to="body">
      <div v-if="editorOpen && doc" class="editor" role="dialog" aria-modal="true" :aria-label="$ui('文書を直す')" data-testid="docs-editor">
        <header class="ed-bar">
          <button type="button" class="ed-btn" data-testid="docs-editor-cancel" @click="closeEditor">{{ $ui('キャンセル') }}</button>
          <span class="ed-title">{{ doc.title }}</span>
          <button type="button" class="ed-btn strong" :disabled="saving" data-testid="docs-editor-save" @click="save">{{ $ui('保存') }}</button>
        </header>
        <div class="ed-body">
          <div v-if="saveError" class="error box" role="alert" data-testid="docs-editor-error">
            <p>{{ conflict ? $ui('他の人がこの文書を更新しました。書いた内容は残してあります') : saveError.message }}</p>
            <button v-if="conflict" type="button" class="reload" data-testid="docs-editor-reload" @click="reloadLatest">
              {{ $ui('最新を読み込む（書いた内容は破棄）') }}
            </button>
          </div>
          <label class="flab" for="m-doc-body">{{ $ui('本文（Markdown）') }}</label>
          <textarea id="m-doc-body" v-model="draft" class="inp ed-b" data-testid="docs-editor-body"></textarea>
          <label class="flab" for="m-doc-reason">{{ $ui('更新理由（任意）') }}</label>
          <input id="m-doc-reason" v-model="changeReason" class="inp" type="text" v-max-chars="200" data-testid="docs-editor-reason" />
        </div>
        <!-- エディタ（z-index 110）の中に置き、エディタより上に出す -->
        <ConfirmDialog
          v-if="leave.asking.value"
          :title="$ui('保存していない変更があります')"
          :message="$ui('保存していない変更があります。破棄して移りますか')"
          :confirm-label="$ui('破棄して移る')"
          :cancel-label="$ui('編集を続ける')"
          danger
          focus-cancel
          @cancel="leave.answer(false)"
          @confirm="leave.answer(true)"
        />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* 上部バーの右に置く操作（`#pb-mobile-actions`。2.7.3） */
.ib {
  display: inline-grid;
  place-items: center;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--pb-accent);
}

.mdocs {
  min-height: 100%;
}

/* iPad 横：一覧（390px）と本文を並べ、それぞれが自分の中でスクロールする（2.7.3） */
.mdocs.side {
  display: flex;
  height: 100%;
  min-height: 0;
}

.mdocs.side .list-pane {
  flex: 0 0 390px;
  min-height: 0;
  overflow-y: auto;
  border-right: 1px solid var(--pb-line);
}

.mdocs.side .body-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
}

.list-pane {
  padding: 4px 16px 24px;
}

.group {
  overflow: hidden;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
}

.row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 56px;
  padding: 8px 12px 8px 14px;
  border: 0;
  border-top: 1px solid var(--pb-line);
  background: none;
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.row:first-child {
  border-top: 0;
}

.row.selected {
  background: var(--pb-active);
}

.row .ic {
  flex: none;
  color: var(--pb-text-muted);
}

.lab {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.lab .t {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lab small {
  overflow: hidden;
  color: var(--pb-text-muted);
  font-family: var(--pb-font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.v {
  flex: none;
  color: var(--pb-text-muted);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.chev {
  flex: none;
  color: var(--pb-text-muted);
}

.cls {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--pb-border);
  border-radius: 6px;
  color: var(--pb-text-muted);
  font-size: 11.5px;
  line-height: 18px;
}

.empty {
  margin: 24px 4px;
  color: var(--pb-text-muted);
}

.empty p {
  margin: 0 0 6px;
}

.empty .sub {
  font-size: 13px;
}

.error {
  color: var(--pb-danger-text);
  font-size: 13px;
}

.muted {
  color: var(--pb-text-muted);
}

.body-pane {
  padding: 0 16px 32px;
}

.top {
  height: 0;
  scroll-margin-top: 0;
}

.doc {
  min-width: 0;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 10px 0 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.title {
  margin: 6px 0 12px;
  font-size: 22px;
  font-weight: 750;
  line-height: 1.3;
}

/* 本文は 16px（2.7.5）。長い語や URL はページを横に広げない */
.md {
  font-size: 16px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.md :deep(p),
.md :deep(ul),
.md :deep(ol),
.md :deep(blockquote) {
  margin: 0 0 0.9em;
}

.md :deep(ul),
.md :deep(ol) {
  padding-left: 1.4em;
}

/* 本文の見出しは3段下げて描かれる（`#` → h4。9.2）。読む画面なので、段ごとに大きさを付け直す */
.md :deep(h4),
.md :deep(h5),
.md :deep(h6) {
  margin: 1.4em 0 0.5em;
  font-weight: 750;
  line-height: 1.35;
  scroll-margin-top: 8px;
}

.md :deep(h4) {
  font-size: 20px;
}

.md :deep(h5) {
  font-size: 18px;
}

.md :deep(h6) {
  font-size: 16.5px;
}

.md :deep(pre) {
  max-width: 100%;
  overflow-x: auto;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--pb-surface);
  font-size: 13.5px;
}

.md :deep(code) {
  font-size: 0.9em;
  overflow-wrap: anywhere;
}

.md :deep(img) {
  max-width: 100%;
}

/* 表は表の中だけで横にスクロールする（ページ全体は横に動かさない） */
.md :deep(.table-scroll) {
  max-width: 100%;
  margin: 12px 0;
  overflow-x: auto;
  overscroll-behavior-x: contain;
}

.md :deep(table) {
  border-collapse: collapse;
  font-size: 14px;
}

.md :deep(th),
.md :deep(td) {
  padding: 6px 10px;
  border-bottom: 1px solid var(--pb-line);
  text-align: left;
  vertical-align: top;
  overflow-wrap: normal;
  white-space: nowrap;
}

.children {
  margin-top: 28px;
  padding-top: 12px;
  border-top: 1px solid var(--pb-line);
}

.children h2 {
  margin: 0 0 6px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.child {
  display: block;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--pb-accent);
  font: inherit;
  text-align: left;
}

.pc-note {
  margin: 28px 0 0;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.toc {
  display: flex;
  flex-direction: column;
}

.toc-item {
  min-height: 44px;
  padding: 8px 12px;
  border: 0;
  border-bottom: 1px solid var(--pb-line);
  background: none;
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.toc-item.lv1,
.toc-item.lv2 {
  font-weight: 650;
}

/* 全画面のエディタ（2.7.5）。チケット詳細のエディタと同じ形 */
.editor {
  position: fixed;
  z-index: 110;
  inset: 0;
  display: flex;
  flex-direction: column;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  background: var(--pb-bg);
  color: var(--pb-text);
  font-size: 15px;
}

.ed-bar {
  display: grid;
  flex: none;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  height: 50px;
  padding: 0 6px;
  border-bottom: 1px solid var(--pb-line);
}

.ed-title {
  max-width: 50vw;
  overflow: hidden;
  color: var(--pb-text-muted);
  font-size: 14px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ed-btn {
  justify-self: start;
  min-width: 44px;
  height: 44px;
  padding: 0 10px;
  border: 0;
  background: none;
  color: var(--pb-accent);
  font: inherit;
}

.ed-btn.strong {
  justify-self: end;
  font-weight: 700;
}

.ed-btn:disabled {
  opacity: 0.5;
}

.ed-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  padding: 8px 16px 16px;
}

.flab {
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

/* 入力欄は 16px（iOS は 16px 未満の欄に触れると画面を拡大する。2.7.4） */
.inp {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--pb-border);
  border-radius: 10px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
  font-size: 16px;
}

.ed-b {
  flex: 1;
  min-height: 0;
  font-family: var(--pb-font-mono);
  line-height: 1.6;
  resize: none;
}

.error.box {
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--pb-danger) 40%, transparent);
  border-radius: 10px;
}

.error.box p {
  margin: 0;
}

.reload {
  min-height: 44px;
  margin-top: 6px;
  padding: 0 12px;
  border: 1px solid var(--pb-border);
  border-radius: 10px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
}
</style>
