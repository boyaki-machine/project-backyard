<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import BottomSheet from '../components/mobile/BottomSheet.vue'
import ChipRow from '../components/mobile/ChipRow.vue'
import MobileTicketCard from '../components/mobile/MobileTicketCard.vue'
import MobileTicketDetail from '../components/mobile/MobileTicketDetail.vue'
import SegmentedControl from '../components/mobile/SegmentedControl.vue'
import { ApiError } from '../api/client'
import * as tagsApi from '../api/tags'
import type { Tag } from '../api/tags'
import * as ticketsApi from '../api/tickets'
import { ticketTypeLabels } from '../api/tickets'
import type { SortOrder, Ticket, TicketDetail, TicketSort, TicketType } from '../api/tickets'
import { statusLabel } from '../lib/catalogLabels'
import { instantParam, seqBoundParam } from '../lib/rangeQuery'
import { addDaysPlainDate, formatDate, startOfDayInstant } from '../lib/datetime'
import { listOf, moreCount, SEARCH_LIST_KEYS, toggled } from '../lib/mobileHome'
import type { SearchListKey } from '../lib/mobileHome'
import { useListScrollRestore } from '../composables/useListScrollRestore'
import { uiText } from '../locales/ui'
import { useProjectStore } from '../stores/project'
import { useUiStore } from '../stores/ui'

/**
 * チケット検索のモバイル表示（`GuiDesign.md` 2.7.5「チケット検索」）。PC の `SearchPage`（5.13）と
 * URL・API・権限を共有し、出し方だけを変える。`TicketViewsPage` がモバイル表示のときにこちらを出す。
 *
 * - **入力欄を上に固定**し、条件はチップ（状態・種別・担当・タグ・エピック・その他の条件・並べ替え）。
 *   押すとシートで選ぶ。**条件のクエリ名と値は PC と同じ**（`status` `type` `assignee` `tag` `parent`
 *   `seq_from` `seq_to` `started_since` `started_before` `closed_since` `closed_before` `sort` `order` `q`）
 * - 常に `retired=true` を送る（5.13。完了して棚に戻ったものも探す）。既定は番号の降順
 * - 結果はカード。押すと詳細を `from=search` で開く。**一覧は消さずに隠すだけ**なので取り直さず、
 *   **戻るとスクロール位置を戻す**（隠している間にスクロールの枠が 0 へ戻るため、開く前に控える）
 * - iPad 横は一覧と詳細を並べる（バックログと同じ）
 */
const route = useRoute()
const router = useRouter()
const projectStore = useProjectStore()
const ui = useUiStore()

const projectKey = computed(() => String(route.params.key ?? ''))
const detailSeq = computed<number | null>(() => {
  const s = Number(route.params.seq)
  return Number.isInteger(s) && s > 0 ? s : null
})
const sideBySide = computed(() => ui.mobileLayout === 'tablet-landscape')
const listShown = computed(() => sideBySide.value || detailSeq.value === null)

// ── URL クエリ（PC の 5.13 と同じ名前）──────────────────────────

function queryValue(name: string): string {
  const v = route.query[name]
  return typeof v === 'string' ? v : ''
}

/** 番号の範囲。**数でなければ空**——そのまま送るとサーバが 422 を返し、結果が出ない（`lib/rangeQuery.ts`） */
function seqQuery(name: string): string {
  return seqBoundParam(queryValue(name))
}

/** 期間の端（エポックミリ秒）。**数でなければ空**（同上） */
function instantQuery(name: string): string {
  return instantParam(queryValue(name))
}

/** 検索の条件（`from` を除いたクエリ）。詳細を開くときも閉じるときも持ち回る */
const searchQuery = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    if (k !== 'from' && typeof v === 'string' && v !== '') out[k] = v
  }
  return out
})
const isPristine = computed(() => Object.keys(searchQuery.value).length === 0)

/** クエリを書き換える。空の値はキーごと落とす。条件の操作を履歴に積まない（`replace`） */
function setQuery(patch: Record<string, string>): void {
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries({ ...route.query, ...patch })) {
    if (typeof v === 'string' && v !== '') next[k] = v
  }
  void router.replace({ path: route.path, query: next })
}

function clearAll(): void {
  keyword.value = ''
  void router.replace({ path: route.path, query: detailSeq.value !== null ? { from: 'search' } : {} })
}

const selected = (k: SearchListKey) => listOf(route.query[k])

// ── 並べ替え（既定は番号の降順。5.13）───────────────────────────

const SORTS: TicketSort[] = ['seq', 'title', 'status', 'priority', 'due_at', 'closed_at']
const sortLabels = computed<Record<string, string>>(() => ({
  seq: uiText('番号'),
  title: uiText('タイトル'),
  status: uiText('状態'),
  priority: uiText('優先度'),
  due_at: uiText('期限'),
  closed_at: uiText('完了日'),
}))
const sort = computed<TicketSort>(() => {
  const v = queryValue('sort') as TicketSort
  return SORTS.includes(v) ? v : 'seq'
})
const order = computed<SortOrder>(() => {
  const v = queryValue('order')
  if (v === 'asc' || v === 'desc') return v
  return sort.value === 'seq' && queryValue('sort') === '' ? 'desc' : 'asc'
})

function pickSort(next: TicketSort): void {
  const desc = next === 'seq' || next === 'due_at' || next === 'closed_at'
  setQuery({ sort: next, order: desc ? 'desc' : 'asc' })
}

const orderModel = computed({
  get: () => order.value,
  set: (v: string) => setQuery({ sort: sort.value, order: v }),
})

// ── キーワード（打つのが止まってから送る。変換中は送らない。5.13）────────

const KEYWORD_DEBOUNCE_MS = 400
const keyword = ref(queryValue('q'))
let keywordTimer: ReturnType<typeof setTimeout> | undefined
let keywordPending = false
let composing = false

function commitKeyword(): void {
  clearTimeout(keywordTimer)
  keywordTimer = undefined
  keywordPending = false
  const v = keyword.value.trim() === '' ? '' : keyword.value
  if (v !== queryValue('q')) setQuery({ q: v })
}

function onKeywordInput(): void {
  keywordPending = true
  if (composing) return
  clearTimeout(keywordTimer)
  keywordTimer = setTimeout(commitKeyword, KEYWORD_DEBOUNCE_MS)
}

function onCompositionStart(): void {
  composing = true
}

function onCompositionEnd(): void {
  composing = false
  onKeywordInput()
}

function onKeywordKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  commitKeyword()
  ;(e.target as HTMLInputElement).blur()
}

watch(
  () => queryValue('q'),
  (next) => {
    if (!keywordPending && next !== keyword.value) keyword.value = next
  },
)
onBeforeUnmount(() => clearTimeout(keywordTimer))

// ── データ ───────────────────────────────────────────────────

const tickets = ref<Ticket[]>([])
const total = ref(0)
const loading = ref(false)
const loaded = ref(false)
const error = ref<string | null>(null)
const tags = ref<Tag[]>([])
const epics = ref<Ticket[]>([])
const statuses = computed(() => projectStore.current?.workflow?.statuses ?? [])
const members = computed(() => projectStore.current?.members ?? [])
let fetchSeq = 0

function messageOf(e: unknown): string {
  if (e instanceof ApiError) return e.details.length > 0 ? e.details.map((d) => d.message).join(' / ') : e.message
  return uiText('予期しないエラーが発生しました')
}

async function loadTickets(): Promise<void> {
  const mine = ++fetchSeq
  const key = projectKey.value
  if (key === '') return
  loading.value = true
  error.value = null
  try {
    const res = await ticketsApi.listTickets(key, {
      retired: 'true',
      q: queryValue('q'),
      seq_from: seqQuery('seq_from'),
      seq_to: seqQuery('seq_to'),
      status: selected('status').join(','),
      type: selected('type').join(','),
      assignee: selected('assignee').join(','),
      tag: selected('tag').join(','),
      parent: selected('parent').join(','),
      started_since: instantQuery('started_since'),
      started_before: instantQuery('started_before'),
      closed_since: instantQuery('closed_since'),
      closed_before: instantQuery('closed_before'),
      sort: sort.value,
      order: order.value,
    })
    if (mine !== fetchSeq) return
    tickets.value = res.items
    total.value = res.total
    loaded.value = true
  } catch (e) {
    if (mine !== fetchSeq) return
    error.value = messageOf(e)
    tickets.value = []
    total.value = 0
  } finally {
    if (mine === fetchSeq) loading.value = false
  }
}

async function loadVocabulary(): Promise<void> {
  const key = projectKey.value
  const [t, e] = await Promise.allSettled([tagsApi.listTags(key), ticketsApi.listTickets(key, { type: 'epic', retired: 'true' })])
  if (t.status === 'fulfilled') tags.value = t.value.items
  if (e.status === 'fulfilled') epics.value = e.value.items
}

/** 検索の条件が変わったときだけ取り直す。詳細の開閉では取り直さない（一覧とスクロール位置が残る） */
const fetchKey = computed(() => `${projectKey.value}?${new URLSearchParams(searchQuery.value).toString()}`)
watch(fetchKey, () => void loadTickets(), { immediate: true })
watch(projectKey, () => void loadVocabulary(), { immediate: true })
onMounted(() => void projectStore.fetchCurrent(projectKey.value))
onUnmounted(() => projectStore.clearCurrent())
watch(projectKey, (key) => void projectStore.fetchCurrent(key))

// ── チップとシート ────────────────────────────────────────────

type Sheet = SearchListKey | 'more' | 'sort'
const sheet = ref<Sheet | null>(null)

interface Option {
  value: string
  label: string
}

const options = computed<Record<SearchListKey, Option[]>>(() => ({
  status: statuses.value.map((s) => ({ value: s.key, label: statusLabel(s.key, s.name) })),
  type: (['epic', 'story', 'task'] as TicketType[]).map((t) => ({ value: t, label: ticketTypeLabels[t] })),
  assignee: [{ value: 'none', label: uiText('未割当') }, ...members.value.map((m) => ({ value: m.actor_id, label: m.display_name }))],
  tag: [{ value: 'none', label: uiText('未分類') }, ...tags.value.map((t) => ({ value: t.id, label: t.name }))],
  parent: epics.value.map((e) => ({ value: String(e.seq), label: e.title })),
}))

const listLabels = computed<Record<SearchListKey, string>>(() => ({
  status: uiText('状態'),
  type: uiText('種別'),
  assignee: uiText('担当'),
  tag: uiText('タグ'),
  parent: uiText('エピック'),
}))

const chips = computed(() => [
  ...SEARCH_LIST_KEYS.map((k) => {
    const n = selected(k).length
    return { id: k, label: listLabels.value[k], count: n > 0 ? n : undefined, pressed: n > 0 }
  }),
  { id: 'more', label: uiText('その他の条件'), count: moreCount(route.query) || undefined, pressed: moreCount(route.query) > 0 },
  { id: 'sort', label: `${uiText('並べ替え')}：${sortLabels.value[sort.value]}${order.value === 'asc' ? '↑' : '↓'}`, pressed: queryValue('sort') !== '' },
  ...(isPristine.value ? [] : [{ id: 'clear', label: uiText('条件を解除') }]),
])

function onChip(id: string): void {
  if (id === 'clear') {
    clearAll()
    return
  }
  if (id === 'more') resetMore()
  sheet.value = id as Sheet
}

function toggleOption(k: SearchListKey, value: string): void {
  setQuery({ [k]: toggled(selected(k), value).join(',') })
}

// その他の条件：番号の範囲と、着手日・完了日の期間（PC と同じく瞬間で URL に載せる。7.5）
const more = ref<{ seqFrom: string | number; seqTo: string | number; startedFrom: string; startedTo: string; closedFrom: string; closedTo: string }>({ seqFrom: '', seqTo: '', startedFrom: '', startedTo: '', closedFrom: '', closedTo: '' })

function sinceDate(name: string): string {
  const v = instantQuery(name)
  return v === '' ? '' : formatDate(Number(v))
}

function beforeDate(name: string): string {
  const v = instantQuery(name)
  return v === '' ? '' : (addDaysPlainDate(formatDate(Number(v)), -1) ?? '')
}

function sinceParam(date: string): string {
  return date === '' ? '' : String(startOfDayInstant(date) ?? '')
}

/** 期間の終わりの日付を「翌日の0時未満」として載せる（その日を含める） */
function beforeParam(date: string): string {
  const next = date === '' ? null : addDaysPlainDate(date, 1)
  return next === null ? '' : String(startOfDayInstant(next) ?? '')
}

function resetMore(): void {
  more.value = {
    seqFrom: seqQuery('seq_from'),
    seqTo: seqQuery('seq_to'),
    startedFrom: sinceDate('started_since'),
    startedTo: beforeDate('started_before'),
    closedFrom: sinceDate('closed_since'),
    closedTo: beforeDate('closed_before'),
  }
}

/** 両端を1回の `setQuery` で載せる（端ごとに分けると先の端が消える。PC と同じ） */
function applyMore(): void {
  const m = more.value
  setQuery({
    // Vue は type="number" の欄の値を数値で返すので、文字列にしてから扱う
    seq_from: String(m.seqFrom ?? '').trim(),
    seq_to: String(m.seqTo ?? '').trim(),
    started_since: sinceParam(m.startedFrom),
    started_before: beforeParam(m.startedTo),
    closed_since: sinceParam(m.closedFrom),
    closed_before: beforeParam(m.closedTo),
  })
  sheet.value = null
}

function clearMore(): void {
  more.value = { seqFrom: '', seqTo: '', startedFrom: '', startedTo: '', closedFrom: '', closedTo: '' }
  applyMore()
}

const orderOptions = computed(() => [
  { value: 'asc', label: uiText('昇順') },
  { value: 'desc', label: uiText('降順') },
])

// ── 詳細と、戻ったときのスクロール位置 ────────────────────────────

const root = useTemplateRef<HTMLElement>('root')
let savedScroll = 0

function scroller(): HTMLElement | null {
  return root.value?.closest<HTMLElement>('.m-content') ?? null
}

/**
 * 一覧を縦に送っている枠。iPad 横は一覧の枠（`.list-pane`）、それ以外はシェルの本文（`.m-content`）。
 * 戻る／進むで来たら、離れたときの位置へ戻す（GuiDesign.md 3.3）
 */
function listScroller(): HTMLElement | null {
  let el: HTMLElement | null = root.value?.querySelector<HTMLElement>('.list-pane') ?? null
  while (el) {
    const oy = getComputedStyle(el).overflowY
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el
    el = el.parentElement
  }
  return null
}
useListScrollRestore({ el: listScroller, ready: () => loaded.value })

function openTicket(t: Ticket): void {
  const to = { path: `/p/${projectKey.value}/tickets/${t.seq}`, query: { ...searchQuery.value, from: 'search' } }
  if (sideBySide.value) {
    void router.replace(to)
    return
  }
  savedScroll = scroller()?.scrollTop ?? 0
  void router.push(to)
}

/** 詳細から一覧へ戻ったら、控えたスクロール位置へ戻す（一覧を隠している間に枠が 0 へ戻る） */
watch(detailSeq, async (now, before) => {
  if (sideBySide.value || now !== null || before === null) return
  await nextTick()
  const el = scroller()
  if (el) el.scrollTop = savedScroll
})

function onDetailUpdated(next: TicketDetail): void {
  tickets.value = tickets.value.map((t) => (t.seq === next.seq ? { ...t, ...next } : t))
}
</script>

<template>
  <div ref="root" class="ms" :class="{ side: sideBySide, 'has-detail': !sideBySide && detailSeq !== null }" data-testid="mobile-search">
    <section v-show="listShown" class="list-pane">
      <div class="sticky-top">
        <label class="field">
          <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input
            v-model="keyword"
            type="search"
            enterkeyhint="search"
            :placeholder="$ui('タイトル・本文・番号で探す')"
            :aria-label="$ui('キーワード')"
            autocomplete="off"
            data-testid="search-keyword"
            @input="onKeywordInput"
            @compositionstart="onCompositionStart"
            @compositionend="onCompositionEnd"
            @keydown="onKeywordKeydown"
          />
        </label>
        <ChipRow :chips="chips" :label="$ui('検索の条件')" data-testid="search-chips" @toggle="onChip" />
      </div>

      <p v-if="error" class="error" role="alert" data-testid="search-error">{{ error }}</p>
      <p v-if="loaded && !error" class="count" data-testid="search-count">
        {{ $ui('{value0}件', { value0: total }) }}<template v-if="total > tickets.length">{{ $ui('（上限の{value0}件まで出しています）', { value0: tickets.length }) }}</template>
      </p>
      <div class="cards" data-testid="search-results">
        <button
          v-for="t in tickets"
          :key="t.seq"
          type="button"
          class="card-btn"
          :data-row-seq="t.seq"
          @click="openTicket(t)"
        >
          <MobileTicketCard :ticket="t" :project-key="projectKey" :timezone="projectStore.planTimezone" :selected="sideBySide && detailSeq === t.seq" />
        </button>
      </div>
      <p v-if="loaded && !error && tickets.length === 0" class="empty" data-testid="search-empty">
        <b>{{ $ui('見つかりません') }}</b>{{ $ui('別の言葉や条件で探してみてください') }}
      </p>
    </section>

    <section v-if="sideBySide" class="detail-pane">
      <MobileTicketDetail
        v-if="detailSeq !== null"
        :key="detailSeq"
        :project-key="projectKey"
        :seq="detailSeq"
        :members="members"
        :tags="tags"
        :epics="epics"
        @updated="onDetailUpdated"
      />
      <p v-else class="detail-empty">{{ $ui('チケットを選ぶと、ここに詳細が出ます') }}</p>
    </section>
    <section v-else-if="detailSeq !== null" class="detail-full">
      <MobileTicketDetail
        :key="detailSeq"
        :project-key="projectKey"
        :seq="detailSeq"
        :members="members"
        :tags="tags"
        :epics="epics"
        @updated="onDetailUpdated"
      />
    </section>

    <BottomSheet
      v-if="sheet !== null && sheet !== 'more' && sheet !== 'sort'"
      :title="listLabels[sheet]"
      @close="sheet = null"
    >
      <div class="opts" :data-testid="`search-sheet-${sheet}`">
        <button
          v-for="o in options[sheet]"
          :key="o.value"
          type="button"
          class="opt"
          role="menuitemcheckbox"
          :aria-checked="selected(sheet).includes(o.value)"
          :data-value="o.value"
          @click="toggleOption(sheet, o.value)"
        >
          <span class="opt-label">{{ o.label }}</span>
          <span v-if="selected(sheet).includes(o.value)" class="chk" aria-hidden="true">✓</span>
        </button>
        <p v-if="options[sheet].length === 0" class="muted">{{ $ui('選択肢がありません') }}</p>
      </div>
      <template #footer>
        <button type="button" class="big" data-testid="search-sheet-done" @click="sheet = null">
          {{ $ui('{value0}件を表示', { value0: total }) }}
        </button>
      </template>
    </BottomSheet>

    <BottomSheet v-else-if="sheet === 'sort'" :title="$ui('並べ替え')" @close="sheet = null">
      <div class="opts" data-testid="search-sheet-sort">
        <button
          v-for="s in SORTS"
          :key="s"
          type="button"
          class="opt"
          role="menuitemradio"
          :aria-checked="sort === s"
          :data-value="s"
          @click="pickSort(s)"
        >
          <span class="opt-label">{{ sortLabels[s] }}</span>
          <span v-if="sort === s" class="chk" aria-hidden="true">✓</span>
        </button>
      </div>
      <p class="flab">{{ $ui('向き') }}</p>
      <SegmentedControl v-model="orderModel" :options="orderOptions" :label="$ui('向き')" data-testid="search-order" />
      <template #footer>
        <button type="button" class="big" @click="sheet = null">{{ $ui('完了') }}</button>
      </template>
    </BottomSheet>

    <BottomSheet v-else-if="sheet === 'more'" :title="$ui('その他の条件')" @close="sheet = null">
      <form class="form" data-testid="search-sheet-more" @submit.prevent="applyMore">
        <p class="flab">{{ $ui('番号') }}</p>
        <div class="range">
          <input v-model="more.seqFrom" class="inp" type="number" inputmode="numeric" min="1" :aria-label="$ui('番号の下限')" data-testid="more-seq-from" />
          <span aria-hidden="true">〜</span>
          <input v-model="more.seqTo" class="inp" type="number" inputmode="numeric" min="1" :aria-label="$ui('番号の上限')" data-testid="more-seq-to" />
        </div>
        <p class="flab">{{ $ui('着手日') }}</p>
        <div class="range">
          <input v-model="more.startedFrom" class="inp" type="date" :aria-label="$ui('着手日の始まり')" data-testid="more-started-from" />
          <span aria-hidden="true">〜</span>
          <input v-model="more.startedTo" class="inp" type="date" :aria-label="$ui('着手日の終わり')" data-testid="more-started-to" />
        </div>
        <p class="flab">{{ $ui('完了日') }}</p>
        <div class="range">
          <input v-model="more.closedFrom" class="inp" type="date" :aria-label="$ui('完了日の始まり')" data-testid="more-closed-from" />
          <span aria-hidden="true">〜</span>
          <input v-model="more.closedTo" class="inp" type="date" :aria-label="$ui('完了日の終わり')" data-testid="more-closed-to" />
        </div>
        <button type="submit" class="big" data-testid="more-apply">{{ $ui('この条件で探す') }}</button>
        <button type="button" class="big sub" data-testid="more-clear" @click="clearMore">{{ $ui('番号と期間を外す') }}</button>
      </form>
    </BottomSheet>
  </div>
</template>

<style scoped>
.ms {
  min-height: 100%;
}

/* 詳細はコメント欄を下に固定するので、画面の高さを渡す（2.7.5。バックログと同じ） */
.ms.has-detail {
  height: 100%;
}

.list-pane {
  padding: 0 16px 32px;
}

/* 入力欄とチップは上に固定する（2.7.5） */
.sticky-top {
  position: sticky;
  z-index: 2;
  top: 0;
  margin: 0 -16px;
  padding: 2px 16px 4px;
  background: var(--pb-bg);
}

.field {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 12px;
  border-radius: 12px;
  background: var(--pb-elevated);
  color: var(--pb-text-muted);
}

.field input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--pb-text);
  font-size: 16px;
  outline: none;
}

.count {
  margin: 8px 4px;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.card-btn {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  margin: 48px 0;
  color: var(--pb-text-muted);
  text-align: center;
}

.empty b {
  color: var(--pb-text);
}

.ms.side {
  display: grid;
  grid-template-columns: 390px minmax(0, 1fr);
  height: 100%;
}

.ms.side .list-pane {
  overflow-y: auto;
  min-height: 0;
  border-right: 1px solid var(--pb-line);
}

.detail-pane {
  overflow: hidden;
  min-height: 0;
}

.detail-full {
  height: 100%;
}

.detail-empty {
  display: grid;
  place-items: center;
  height: 100%;
  margin: 0;
  color: var(--pb-text-muted);
}

.opts {
  display: flex;
  flex-direction: column;
}

.opt {
  display: flex;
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

.opt-label {
  flex: 1;
  min-width: 0;
}

.chk {
  color: var(--pb-accent);
  font-weight: 700;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.flab {
  margin: 10px 0 4px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.range {
  display: flex;
  align-items: center;
  gap: 8px;
}

.inp {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  padding: 8px 10px;
  border: 1px solid var(--pb-line);
  border-radius: 12px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
  font-size: 16px;
}

.big {
  width: 100%;
  min-height: 48px;
  margin-top: 8px;
  border: 0;
  border-radius: 12px;
  background: var(--pb-accent);
  color: var(--pb-on-accent);
  font: inherit;
  font-weight: 700;
}

.big.sub {
  background: var(--pb-elevated);
  color: var(--pb-text);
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
