<script setup lang="ts">
import { uiLocaleTag, uiText } from '../locales/ui'
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import ConfirmDialog from '../components/ConfirmDialog.vue'
import EmptyState from '../components/EmptyState.vue'
import NewProjectModal from '../components/NewProjectModal.vue'
import PageHeader from '../components/PageHeader.vue'
import UserActionsMenu from '../components/UserActionsMenu.vue'
import type { ActionItem } from '../components/UserActionsMenu.vue'
import { ApiError } from '../api/client'
import * as projectsApi from '../api/projects'
import type { ProjectDetail, ProjectListItem, ProjectSort } from '../api/projects'
import { formatDateTime } from '../lib/datetime'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'

/**
 * プロジェクト一覧（GuiDesign.md 5.2）。ログイン後の初期画面。
 *
 * **素のリスト表示とする。** 検索・カード表示・表示切替・ピン留めはいずれも
 * 実装しない（5.2、設計原則3）。
 *
 * 4状態（読み込み中・空・エラー・正常）をすべて持つ（6.2）。
 *
 * 新規作成モーダル（5.2.1）は `/projects?new=1` で開く。**モーダルはURLを
 * 持たないのが原則で、これだけが例外**（3.2。直リンクで開けるようにするため）。
 */
const auth = useAuthStore()
const store = useProjectStore()
const route = useRoute()
const router = useRouter()

const canCreate = computed(() => auth.can('project.create'))

/**
 * そのプロジェクトを開けるか（`GuiDesign.md` 5.2「行クリック」）。
 *
 * オペレータは全プロジェクトが一覧に出るが、所属しないプロジェクトの中身には届かない
 * （`Design.md` 6.4.5）。**開いても 404 になる行はリンクにしない。**
 */
function reachable(p: ProjectListItem): boolean {
  return auth.canReachProject(p.key)
}

// ── 行の操作（5.2「行の操作 `[⋯]`」）───────────────────────────
//
// **システムロールの層で `project.archive` を持つ人（オペレータとアドミニストレータ）
// にだけ出す。** 所属しないプロジェクトをアーカイブする入口はここだけである——
// 設定画面（5.9.3）には届かない。
const canArchiveRows = computed(() => auth.can('project.archive'))

function rowMenu(p: ProjectListItem): ActionItem[] {
  return p.status === 'archived'
    ? [{ key: 'unarchive', label: uiText('アーカイブを解除') }]
    : [{ key: 'archive', label: uiText('アーカイブ') }]
}

const archiveTarget = ref<ProjectListItem | null>(null)
const archiveBusy = ref(false)
const archiveError = ref<string | null>(null)

function onRowMenu(p: ProjectListItem): void {
  archiveError.value = null
  archiveTarget.value = p
}

async function confirmArchive(): Promise<void> {
  const p = archiveTarget.value
  if (p === null || archiveBusy.value) return
  archiveBusy.value = true
  try {
    if (p.status === 'archived') await projectsApi.unarchiveProject(p.key)
    else await projectsApi.archiveProject(p.key)
    archiveTarget.value = null
    await store.fetch()
  } catch (e: unknown) {
    archiveTarget.value = null
    archiveError.value = e instanceof ApiError ? e.message : uiText('予期しないエラーが発生しました')
  } finally {
    archiveBusy.value = false
  }
}

/**
 * 新規作成モーダルの開閉（3.2 の `/projects?new=1`）。
 *
 * `project.create` を持たない利用者には、URL を直接叩かれても開かない。
 * サーバも 403 を返すが、出せない操作の画面を見せない（6.4.4）。
 */
const showNewModal = computed(() => canCreate.value && route.query.new === '1')

function closeNewModal() {
  void router.replace({ path: '/projects' })
}

/**
 * 作成できたらプロジェクトダッシュボードへ送る（3.1 の遷移図
 * 「新規作成モーダル ──作成──▶ プロジェクトダッシュボード」）。
 *
 * 遷移の前に `GET /me` を取り直す。作成者は `project_owner` として
 * メンバーに入る（`ApiDesign.md` 5.3）ので、取り直さないとメニューの
 * プロジェクト切替（4.4）にも遷移先の見出しにも新しいプロジェクトが出ない。
 * 失敗しても遷移は続ける（次のリロードで揃う）。
 *
 * 一覧をここで取り直す必要はない。戻ってくれば再マウントで取り直され、
 * 既定の並び（最終更新の降順）で先頭に出る。
 */
async function onCreated(project: ProjectDetail) {
  try {
    await auth.refresh()
  } catch {
    // 一覧・見出しの表示が古くなるだけで、作成そのものは済んでいる
  }
  await router.replace(`/p/${project.key}`)
}

/**
 * 列の定義。`sort` を持つ列だけがソート可能である。
 *
 * **「完了」だけソートできない。** `ApiDesign.md` 5.1 の `sort` は
 * `name` / `key` / `updated_at` / `ticket_count` / `progress` の5値で、
 * `closed_count` を含まないため。
 */
const columns: { label: string; sort?: ProjectSort; numeric?: boolean }[] = [
  { label: uiText("名前"), sort: 'name' },
  { label: uiText("タスク"), sort: 'ticket_count', numeric: true },
  { label: uiText("完了"), numeric: true },
  { label: uiText("進捗"), sort: 'progress', numeric: true },
  { label: uiText("最終更新"), sort: 'updated_at' },
]

const rowLinks = useTemplateRef<HTMLAnchorElement[]>('rowLink')

/** 読み込み中に出すスケルトンの行数。前回の件数に合わせて高さの変化を抑える */
const skeletonRows = computed(() => Math.min(Math.max(store.items.length, 5), 10))

const rangeStart = computed(() => (store.page - 1) * store.perPage + 1)
const rangeEnd = computed(() => Math.min(store.page * store.perPage, store.total))

function ariaSort(sort?: ProjectSort): 'ascending' | 'descending' | 'none' | undefined {
  if (sort === undefined) return undefined
  if (store.sort !== sort) return 'none'
  return store.order === 'asc' ? 'ascending' : 'descending'
}

/** ソート不可の列（「完了」）から呼ばれても何もしない */
function sortBy(sort?: ProjectSort) {
  if (sort === undefined) return
  store.toggleSort(sort)
}

/** 進捗は数値のみを出す。プログレスバーは置かない（5.2） */
function percent(progress: number): string {
  return `${Math.round(progress * 100)}%`
}

/**
 * 行クリック（5.2「行全体がリンク。Ctrl/⌘+クリックで新規タブ」）。
 *
 * 名前のリンクを直接押した場合はブラウザ既定の動作に任せる（`@click.stop`）。
 * こちらへ来るのは、行の余白やセルを押したときである。
 */
function openRow(item: ProjectListItem, e: MouseEvent) {
  if (!reachable(item)) return
  const path = `/p/${item.key}`
  if (e.metaKey || e.ctrlKey || e.shiftKey) {
    window.open(router.resolve(path).href, '_blank', 'noopener')
    return
  }
  void router.push(path)
}

/** `j` / `k` で行を上下移動する（GuiDesign.md 9.1）。`Enter` はリンクの既定動作 */
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'j' && e.key !== 'k') return
  if (e.metaKey || e.ctrlKey || e.altKey) return
  // モーダルが開いている間は背後の一覧へフォーカスを移さない（9.2 のトラップ）
  if (showNewModal.value) return
  const el = e.target as HTMLElement | null
  // 入力中は横取りしない（AppShell の `[` と同じ扱い）
  if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return

  const links = rowLinks.value
  if (!links || links.length === 0) return
  e.preventDefault()

  const current = links.findIndex((a) => a === document.activeElement)
  const next =
    current === -1
      ? 0
      : Math.min(Math.max(current + (e.key === 'j' ? 1 : -1), 0), links.length - 1)
  links[next]?.focus()
}

function onIncludeArchivedChange(e: Event) {
  store.setIncludeArchived((e.target as HTMLInputElement).checked)
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void store.fetch()
})
onUnmounted(() => window.removeEventListener('keydown', onKeydown))

/**
 * 権限エラーは 403 ページへ送る（6.2）。
 *
 * ルーターガードは `project.view` を見て通しているので、ここへ来るのは
 * ガード通過後に権限が変わった場合である。
 */
async function retry() {
  await store.fetch()
  if (store.error?.status === 403) await router.replace('/403')
}
</script>

<template>
  <div class="page">
    <PageHeader :title="$ui('プロジェクト')">
      <template #actions>
        <!-- アーカイブ済みは既定で出さない（5.2）。`⋯` の中に置くと見つからない
             ので、ヘッダに常に出す（pb-284） -->
        <label class="include-archived">
          <input
            type="checkbox"
            :checked="store.includeArchived"
            @change="onIncludeArchivedChange"
          />
          {{ $ui('アーカイブプロジェクトも表示') }}
        </label>

        <RouterLink
          v-if="canCreate"
          class="primary"
          :to="{ path: '/projects', query: { new: '1' } }"
        > {{ $ui('+ 新規プロジェクト') }} </RouterLink>
      </template>
    </PageHeader>

    <div class="page-body">
      <!-- エラー（6.2）。原因はサーバが返した message をそのまま出す（ApiDesign.md 2.5） -->
      <EmptyState
        v-if="store.error"
        :title="$ui('プロジェクト一覧を取得できませんでした')"
        :description="store.error.message"
      >
        <template #action>
          <button type="button" class="primary" @click="retry">{{ $ui('再試行') }}</button>
        </template>
      </EmptyState>

      <table v-else-if="store.loading || !store.isEmpty" class="table" :class="{ 'english-dates': uiLocaleTag() === 'en-US' }">
        <thead>
          <tr>
            <th
              v-for="col in columns"
              :key="col.label"
              scope="col"
              :class="{ num: col.numeric }"
              :aria-sort="ariaSort(col.sort)"
            >
              <button v-if="col.sort" type="button" class="sort" @click="sortBy(col.sort)">
                {{ col.label }}
                <span class="caret" aria-hidden="true">
                  {{ store.sort === col.sort ? (store.order === 'asc' ? '▴' : '▾') : '' }}
                </span>
              </button>
              <span v-else>{{ col.label }}</span>
            </th>
            <th v-if="canArchiveRows" scope="col" class="actions-col">
              <span class="visually-hidden">{{ $ui('操作') }}</span>
            </th>
          </tr>
        </thead>

        <!-- 読み込み中はスケルトン。スピナーではなく実際の行の形を模す（6.2） -->
        <tbody v-if="store.loading" aria-busy="true">
          <tr v-for="n in skeletonRows" :key="n" class="skeleton-row">
            <td v-for="col in columns" :key="col.label" :class="{ num: col.numeric }">
              <span class="skeleton"></span>
            </td>
            <td v-if="canArchiveRows"></td>
          </tr>
        </tbody>

        <tbody v-else>
          <tr
            v-for="p in store.items"
            :key="p.id"
            class="row"
            :class="{ unreachable: !reachable(p) }"
            @click="openRow(p, $event)"
          >
            <td>
              <span class="name-line">
                <!-- 実体の <a> を自前で描くのは、j/k の移動で focus() を呼ぶため
                     （RouterLink の ref はコンポーネントであって要素ではない）。
                     custom の navigate は修飾キー付きのクリックを素通しするので、
                     Ctrl/⌘+クリックでの新規タブはブラウザ既定の動作になる -->
                <RouterLink v-if="reachable(p)" v-slot="{ href, navigate }" :to="`/p/${p.key}`" custom>
                  <a ref="rowLink" class="name" :href="href" @click.stop="navigate">
                    {{ p.name }}
                  </a>
                </RouterLink>
                <!-- 開いても 404 になる行はリンクにしない（5.2） -->
                <span v-else class="name">{{ p.name }}</span>
                <span class="key">{{ p.key }}</span>
                <span v-if="!reachable(p)" class="unaffiliated">{{ $ui('未所属') }}</span>
                <span v-if="p.status === 'archived'" class="archived">{{ $ui('アーカイブ済み') }}</span>
              </span>
              <span v-if="p.description" class="description">{{ p.description }}</span>
            </td>
            <td class="num">{{ p.ticket_count }}</td>
            <td class="num">{{ p.closed_count }}</td>
            <td class="num">{{ percent(p.progress) }}</td>
            <td class="updated">{{ formatDateTime(p.updated_at) }}</td>
            <!-- 行クリック（開く）を誘発しない -->
            <td v-if="canArchiveRows" class="actions-col" @click.stop>
              <UserActionsMenu
                :items="rowMenu(p)"
                :label="$ui('{value0} の操作メニュー', { value0: p.name })"
                compact
                @select="onRowMenu(p)"
              />
            </td>
          </tr>
        </tbody>
      </table>

      <!-- 空（5.2）。`project.create` を持たない利用者にはボタンを出さない -->
      <EmptyState
        v-else-if="canCreate"
        :title="$ui('プロジェクトがありません')"
        :description="$ui('最初のプロジェクトを作成して、チケットの管理を始めましょう')"
      >
        <template #action>
          <RouterLink class="primary" :to="{ path: '/projects', query: { new: '1' } }"> {{ $ui('+ 新規プロジェクト') }} </RouterLink>
        </template>
      </EmptyState>
      <EmptyState
        v-else
        :title="$ui('参加しているプロジェクトがありません')"
        :description="$ui('管理者に招待を依頼してください')"
      />

      <p v-if="archiveError" class="error" role="alert">✕ {{ archiveError }}</p>

      <div v-if="!store.error && store.totalPages > 1" class="pager">
        <span class="range">{{ rangeStart }}〜{{ rangeEnd }} {{ $ui('/ 全') }} {{ store.total }} {{ $ui('件') }}</span>
        <button
          type="button"
          class="page-button"
          :disabled="store.page <= 1"
          @click="store.goToPage(store.page - 1)"
        > {{ $ui('◀ 前') }} </button>
        <span class="page-number">{{ store.page }} / {{ store.totalPages }}</span>
        <button
          type="button"
          class="page-button"
          :disabled="store.page >= store.totalPages"
          @click="store.goToPage(store.page + 1)"
        > {{ $ui('次 ▶') }} </button>
      </div>
    </div>

    <NewProjectModal v-if="showNewModal" @close="closeNewModal" @created="onCreated" />

    <ConfirmDialog
      v-if="archiveTarget"
      :title="archiveTarget.status === 'archived' ? $ui('アーカイブを解除') : $ui('アーカイブ')"
      :message="archiveTarget.status === 'archived'
        ? $ui('{value0} のアーカイブを解除します。メンバーは再び更新できるようになります。', { value0: archiveTarget.name })
        : $ui('{value0} をアーカイブします。一覧の既定の表示から外れ、メンバーは更新できなくなります。解除すれば元に戻せます。', { value0: archiveTarget.name })"
      :confirm-label="archiveTarget.status === 'archived' ? $ui('解除する') : $ui('アーカイブする')"
      :busy="archiveBusy"
      @confirm="confirmArchive"
      @cancel="archiveTarget = null"
    />
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.page-body {
  flex: 1;
  overflow: auto;
  padding: var(--pb-space-6);
}

/* ── ページヘッダのアクション ───────────────────────────── */
.include-archived {
  display: inline-flex;
  align-items: center;
  gap: var(--pb-space-1);
  color: var(--pb-text-muted);
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
}

.primary:hover {
  border-color: var(--pb-accent-hover);
  background: var(--pb-accent-hover);
}

/* ── 一覧 ──────────────────────────────────────────────── */
/*
 * table-layout: fixed にするのは、**説明の長さで表が横へ伸びるのを止める**ため
 * （GuiDesign.md 5.2）。auto のままだと <td> が内容の幅まで広がり、
 * text-overflow: ellipsis が働かない。数値・日時の列に固定幅を与え、
 * 残りをすべて名前の列へ渡すことで、説明に使える幅が画面幅に追従する。
 */
.table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

/* 名前の列は幅を指定しない（残りを受け取る）。数字は桁数、日時は形式で決まる */
th:nth-child(2),
th:nth-child(3),
th:nth-child(4) {
  width: 88px;
}

th:nth-child(5) {
  width: 160px;
}

/* 行の操作（`[⋯]`）。内容の長さに依存しないので固定幅 */
th.actions-col {
  width: 48px;
}

td.actions-col {
  padding-top: var(--pb-space-2);
  padding-bottom: var(--pb-space-2);
  text-align: right;
}

.table.english-dates th:nth-child(5) {
  width: 210px;
}

th {
  padding: var(--pb-space-2) var(--pb-space-3);
  border-bottom: 1px solid var(--pb-border);
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 600;
  text-align: left;
}

th.num {
  text-align: right;
}

.sort {
  display: inline-flex;
  align-items: center;
  gap: var(--pb-space-1);
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.caret {
  display: inline-block;
  min-width: 1em;
}

td {
  padding: var(--pb-space-3);
  border-bottom: 1px solid var(--pb-line);
  vertical-align: top;
}

td.num {
  text-align: right;
  /* 桁を揃える。等幅にすると行ごとに数字の幅が変わらない */
  font-variant-numeric: tabular-nums;
}

.updated {
  color: var(--pb-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.row {
  cursor: pointer;
}

.row:hover {
  background: var(--pb-hover);
}

.name-line {
  display: flex;
  align-items: baseline;
  gap: var(--pb-space-2);
  min-width: 0;
}

.name {
  overflow: hidden;
  color: var(--pb-text);
  font-weight: 600;
  text-decoration: none;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.name:hover {
  text-decoration: underline;
}

/* キーは URL・チケット番号・MCP のパスに出るため、名前の隣に併記する。
   狭いときは名前より先に省略する（主は名前。5.2） */
.key {
  flex: 0 100 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--pb-text-muted);
  font-size: 13px;
}

/* 開けない行（所属しないプロジェクト）。リンクでないので指の形にしない */
.row.unreachable {
  cursor: default;
}

.row.unreachable .name:hover {
  text-decoration: none;
}

/* 状態を色だけで示さない（9.2）。未所属もアーカイブも文字で出す */
.unaffiliated,
.archived {
  flex: none;
  white-space: nowrap;
  padding: 0 var(--pb-space-2);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  color: var(--pb-text-muted);
  font-size: 12px;
}

.description {
  display: block;
  margin-top: var(--pb-space-1);
  overflow: hidden;
  color: var(--pb-text-muted);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.error {
  margin: var(--pb-space-3) 0 0;
  color: var(--pb-danger-text);
  font-size: 13px;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

/* ── 読み込み中（6.2）───────────────────────────────────── */
.skeleton {
  display: block;
  height: 14px;
  border-radius: var(--pb-radius);
  background: var(--pb-hover);
}

.skeleton-row td:first-child .skeleton {
  width: 40%;
}

.skeleton-row td.num .skeleton {
  width: 32px;
  margin-left: auto;
}

/* ── ページング ────────────────────────────────────────── */
.pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--pb-space-3);
  margin-top: var(--pb-space-4);
  color: var(--pb-text-muted);
  font-size: 13px;
}

.page-button {
  height: 28px;
  padding: 0 var(--pb-space-3);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  background: var(--pb-surface);
  cursor: pointer;
}

.page-button:hover:not(:disabled) {
  background: var(--pb-hover);
}

.page-button:disabled {
  cursor: default;
  opacity: 0.5;
}

.page-number {
  font-variant-numeric: tabular-nums;
}
</style>
