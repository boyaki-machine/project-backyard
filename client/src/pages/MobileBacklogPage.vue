<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import TicketDetailPane from '../components/TicketDetailPane.vue'
import Avatar from '../components/Avatar.vue'
import BottomSheet from '../components/mobile/BottomSheet.vue'
import ChipRow from '../components/mobile/ChipRow.vue'
import DragHandle from '../components/mobile/DragHandle.vue'
import EditModeButton from '../components/mobile/EditModeButton.vue'
import MobileTicketCard from '../components/mobile/MobileTicketCard.vue'
import SegmentedControl from '../components/mobile/SegmentedControl.vue'
import SwipeRow from '../components/mobile/SwipeRow.vue'
import { ApiError } from '../api/client'
import * as tagsApi from '../api/tags'
import type { Tag } from '../api/tags'
import * as ticketsApi from '../api/tickets'
import { backlogTicketTypes, statusCategoryLabels, statusMarks, ticketTypeLabels } from '../api/tickets'
import type { Ticket, TicketDetail, TicketTransitionOption, TicketType } from '../api/tickets'
import { useEditMode } from '../composables/useEditMode'
import { statusLabel } from '../lib/catalogLabels'
import { listAllEpics, sleeveMap, useEpicOfTicket } from '../lib/epicSleeve'
import { dropIndex, edgeScrollStep, isOnStage, matchesText, moveBody, orderRows, STATE_CHIPS } from '../lib/mobileBacklog'
import type { MobileGroup, OrderedRow, StateChip } from '../lib/mobileBacklog'
import { uiText } from '../locales/ui'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'
import { useUiStore } from '../stores/ui'

/**
 * バックログのモバイル表示（`GuiDesign.md` 2.7.5）。PC の `BacklogPage`（5.4）と URL・API・権限を共有し、
 * 出し方だけを変える。`TicketViewsPage` がモバイル表示のときにこちらを出す。
 *
 * - **オンステージとバックログは二段にせず、上の切替で出し分ける。** URL は PC の `staged` を流用し、
 *   無指定と `true` がオンステージ、`false` がバックログ（PC で開くと `false` は二段になる）
 * - 一覧を絞り込む入力欄は**今の一覧の中だけ**を手元で絞る（題名・番号・タグ・担当）。URL に載せない
 * - チップ：`自分の担当`（`assignee=me`）・`フィルタ`（シート。担当とグループ化）・状態（排他。
 *   `status_category` か `overdue`）。いずれも PC と同じクエリ名で URL に載せる
 * - 行はカード。左へスワイプで `状態` `担当`（シートで選ぶ）
 * - `並べ替え` の編集モードで、掴みしろを上下に動かす。**同じ親の兄弟どうしだけ**動かせる（9.4）
 * - 右下の `＋` から題名と種別だけで作り、作ったチケットの詳細へ移る
 * - iPad 縦は `1列` / `2列`（`pb.backlog_columns`。既定は1列）、iPad 横は一覧と詳細を並べる
 *
 * **チケット詳細も、この画面が持つ**（PC の 2.2.1 と同じく、一覧を再マウントさせない）。
 * スマホ・iPad 縦は一覧を隠して詳細だけを出し、戻ると一覧の取得結果とスクロール位置が残る。
 */
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const projectStore = useProjectStore()
const ui = useUiStore()
const edit = useEditMode()

const projectKey = computed(() => String(route.params.key ?? ''))
const detailSeq = computed<number | null>(() => {
  const s = Number(route.params.seq)
  return Number.isInteger(s) && s > 0 ? s : null
})
const layout = computed(() => ui.mobileLayout)
const sideBySide = computed(() => layout.value === 'tablet-landscape')
/** スマホ・iPad 縦で詳細を開いているときは一覧を隠す（スクロール位置を保つため外さない） */
const listShown = computed(() => sideBySide.value || detailSeq.value === null)

const canCreate = computed(() => auth.canInProject(projectKey.value, 'ticket.create'))
const canEdit = computed(() => auth.canInProject(projectKey.value, 'ticket.edit'))
const canTransition = computed(() => auth.canInProject(projectKey.value, 'ticket.transition'))
const canAssign = computed(() => canEdit.value && auth.canInProject(projectKey.value, 'ticket.assign'))
const members = computed(() => projectStore.current?.members ?? [])

// ── URL の条件（PC と同じクエリ名）──────────────────────────────

function q(name: string): string {
  const v = route.query[name]
  return typeof v === 'string' ? v : ''
}

/** クエリを差し替える。**`replace`**——条件の操作で履歴を積まない（PC の `setQuery` と同じ） */
function setQuery(patch: Record<string, string>): void {
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries({ ...route.query, ...patch })) {
    if (typeof v === 'string' && v !== '') next[k] = v
  }
  void router.replace({ path: route.path, query: next })
}

type Stage = 'stage' | 'backlog'
const stage = computed<Stage>({
  get: () => (q('staged') === 'false' ? 'backlog' : 'stage'),
  set: (v) => setQuery({ staged: v === 'backlog' ? 'false' : '' }),
})

const assignee = computed(() => (['me', 'none'].includes(q('assignee')) ? q('assignee') : ''))

const stateChip = computed<StateChip>(() => {
  if (q('overdue') === 'true') return 'overdue'
  const c = q('status_category')
  return (STATE_CHIPS as string[]).includes(c) ? (c as StateChip) : 'all'
})

function setStateChip(v: StateChip): void {
  setQuery({
    status_category: v === 'all' || v === 'overdue' ? '' : v,
    overdue: v === 'overdue' ? 'true' : '',
  })
}

const group = computed<MobileGroup>(() => (q('group') === 'epic' || q('group') === 'tag' ? (q('group') as MobileGroup) : ''))

/** 一覧を絞り込む入力欄。URL に載せない（今の一覧の中だけを手元で絞る） */
const text = ref('')

// ── 取得 ──────────────────────────────────────────────────

const tickets = ref<Ticket[]>([])
const total = ref(0)
const loading = ref(false)
const loaded = ref(false)
const error = ref<string | null>(null)
let fetchSeq = 0

function messageOf(e: unknown): string {
  return e instanceof ApiError ? e.message : uiText('予期しないエラーが発生しました')
}

/** 一覧の上限（5.4.2）。超えた分は件数の隣で伝える */
const PER_PAGE = 200

async function loadTickets(): Promise<void> {
  const mine = ++fetchSeq
  const key = projectKey.value
  if (key === '') return
  loading.value = true
  error.value = null
  try {
    const res = await ticketsApi.listTickets(key, {
      type: backlogTicketTypes.join(','),
      assignee: assignee.value,
      status_category: stateChip.value === 'all' || stateChip.value === 'overdue' ? undefined : stateChip.value,
      overdue: stateChip.value === 'overdue' ? 'true' : undefined,
      // 完了を選んだときだけ棚に戻ったものも返す（PC の 5.4 と同じ）
      retired: stateChip.value === 'done' ? 'true' : undefined,
      sort: 'sort_key',
      order: 'asc',
      per_page: PER_PAGE,
    })
    if (mine !== fetchSeq) return
    tickets.value = res.items
    total.value = res.total
    loaded.value = true
  } catch (e) {
    if (mine !== fetchSeq) return
    error.value = messageOf(e)
    tickets.value = []
  } finally {
    if (mine === fetchSeq) loading.value = false
  }
}

const tags = ref<Tag[]>([])
const epics = ref<Ticket[]>([])
const allEpics = ref<Ticket[]>([])
const epicByTicket = useEpicOfTicket(tickets, allEpics, projectKey)
const sleeveOf = computed(() => sleeveMap(allEpics.value))

async function loadVocabulary(): Promise<void> {
  const key = projectKey.value
  const [t, e, a] = await Promise.allSettled([
    tagsApi.listTags(key),
    ticketsApi.listTickets(key, { type: 'epic' }),
    listAllEpics(key),
  ])
  if (key !== projectKey.value) return
  if (t.status === 'fulfilled') tags.value = t.value.items
  if (e.status === 'fulfilled') epics.value = e.value.items
  if (a.status === 'fulfilled') allEpics.value = a.value
}

watch(
  () => [projectKey.value, assignee.value, stateChip.value] as const,
  ([key], [prevKey]) => {
    if (key !== prevKey) {
      text.value = ''
      void projectStore.fetchCurrent(key)
      void loadVocabulary()
    }
    void loadTickets()
  },
)

onMounted(() => {
  void projectStore.fetchCurrent(projectKey.value)
  void loadVocabulary()
  void loadTickets()
})

onUnmounted(() => {
  projectStore.clearCurrent()
})

// ── 一覧の組み立て ──────────────────────────────────────────

const onStage = computed(() => tickets.value.filter(isOnStage))
const onShelf = computed(() => tickets.value.filter((t) => !isOnStage(t)))
const visible = computed(() =>
  (stage.value === 'stage' ? onStage.value : onShelf.value).filter((t) => matchesText(t, projectKey.value, text.value)),
)
const rows = computed(() => orderRows(visible.value))

interface Section {
  key: string
  label: string
  /** エピックの色（グループの見出しの点） */
  color?: string
  rows: OrderedRow[]
}

const sections = computed<Section[]>(() => {
  if (group.value === '') return [{ key: 'all', label: '', rows: rows.value }]
  const buckets = new Map<string, Section>()
  const put = (key: string, label: string, row: OrderedRow, color?: string) => {
    const b = buckets.get(key)
    if (b) b.rows.push(row)
    else buckets.set(key, { key, label, rows: [row], color })
  }
  for (const row of rows.value) {
    const flat = { ...row, depth: 0 }
    if (group.value === 'epic') {
      const epic = epicByTicket.value.get(row.ticket.seq)
      if (epic) put(`e${epic.seq}`, epic.title, flat, sleeveOf.value(epic.seq).color)
      else put('none', uiText('エピックなし'), flat)
    } else if (row.ticket.tags.length === 0) {
      put('none', uiText('未分類'), flat)
    } else {
      // 複数のタグを持つチケットは各グループに出る（5.4.1 と同じ）
      for (const tag of row.ticket.tags) put(tag.id, tag.name, flat)
    }
  }
  // 語彙の順に並べ、「エピックなし」「未分類」は末尾に置く
  const order = group.value === 'epic' ? allEpics.value.map((e) => `e${e.seq}`) : tags.value.map((t) => t.id)
  const rank = (k: string) => (k === 'none' ? Infinity : order.indexOf(k) === -1 ? order.length : order.indexOf(k))
  return [...buckets.values()].sort((a, b) => rank(a.key) - rank(b.key))
})

/** iPad 縦の列の数（2.7.5）。その端末のブラウザに保存する */
const COLUMNS_KEY = 'pb.backlog_columns'
function readColumns(): '1' | '2' {
  try {
    return localStorage.getItem(COLUMNS_KEY) === '2' ? '2' : '1'
  } catch {
    return '1'
  }
}
const columns = ref<'1' | '2'>(readColumns())
watch(columns, (v) => {
  try {
    localStorage.setItem(COLUMNS_KEY, v)
  } catch {
    // 保存できなくても、この表示の間は切り替わる
  }
})
const twoColumns = computed(() => layout.value === 'tablet-portrait' && columns.value === '2')
const inlineCards = computed(() => layout.value === 'tablet-portrait' && columns.value === '1')

const stageOptions = computed(() => [
  { value: 'stage' as Stage, label: uiText('オンステージ {value0}', { value0: onStage.value.length }) },
  { value: 'backlog' as Stage, label: uiText('バックログ {value0}', { value0: onShelf.value.length }) },
])
const columnOptions = computed(() => [
  { value: '1' as const, label: uiText('1列') },
  { value: '2' as const, label: uiText('2列') },
])

const chips = computed(() => [
  { id: 'mine', label: uiText('自分の担当'), pressed: assignee.value === 'me' },
  { id: 'filter', label: uiText('フィルタ'), count: filterCount.value || undefined, pressed: filterCount.value > 0 },
  ...STATE_CHIPS.map((s) => ({
    id: `state:${s}`,
    label:
      s === 'all' ? uiText('すべて') : s === 'overdue' ? `⚠ ${uiText('期限超過')}` : `${statusMarks[s]} ${statusCategoryLabels[s]}`,
    pressed: stateChip.value === s,
  })),
])

/** フィルタのシートで選んでいる条件の数（チップに出す）。`自分の担当` はチップ側で見える */
const filterCount = computed(() => (assignee.value === 'none' ? 1 : 0) + (group.value !== '' ? 1 : 0))

function onChip(id: string): void {
  if (id === 'mine') setQuery({ assignee: assignee.value === 'me' ? '' : 'me' })
  else if (id === 'filter') sheet.value = { kind: 'filter' }
  else if (id.startsWith('state:')) setStateChip(id.slice(6) as StateChip)
}

// ── 詳細へ ──────────────────────────────────────────────────

/**
 * カードを押したら詳細へ。**スマホ・iPad 縦は `push`**（端末の「戻る」で一覧へ戻る）、
 * iPad 横は一覧の隣で開き直すだけなので `replace`（PC の 5.4 と同じ。たどるたびに履歴を積まない）。
 */
function openTicket(t: Ticket): void {
  if (edit.editing.value) return
  const to = { path: `/p/${projectKey.value}/tickets/${t.seq}`, query: route.query }
  if (sideBySide.value) void router.replace(to)
  else void router.push(to)
}

function closeDetail(): void {
  void router.replace({ path: `/p/${projectKey.value}/backlog`, query: route.query })
}

function replaceRow(next: Pick<Ticket, 'seq'> & Partial<Ticket>): void {
  tickets.value = tickets.value.map((t) => (t.seq === next.seq ? { ...t, ...next } : t))
}

function onDetailUpdated(next: TicketDetail): void {
  replaceRow(next)
}

function onDetailDeleted(seq: number): void {
  tickets.value = tickets.value.filter((t) => t.seq !== seq)
  closeDetail()
  void loadTickets()
}

// ── シート（状態・担当・フィルタ・新規）─────────────────────────

type Sheet =
  | { kind: 'status'; ticket: Ticket }
  | { kind: 'assignee'; ticket: Ticket }
  | { kind: 'filter' }
  | { kind: 'new' }
const sheet = ref<Sheet | null>(null)
const sheetBusy = ref(false)
const sheetError = ref<string | null>(null)
const transitions = ref<TicketTransitionOption[] | null>(null)

function closeSheet(): void {
  sheet.value = null
  sheetError.value = null
  transitions.value = null
}

/** 遷移の候補は**開いたときに行ごとに引く**（9.7。PC の一覧と同じ） */
async function openStatus(t: Ticket, done: () => void): Promise<void> {
  done()
  sheet.value = { kind: 'status', ticket: t }
  sheetError.value = null
  transitions.value = null
  try {
    const res = await ticketsApi.listTransitions(projectKey.value, t.seq)
    if (sheet.value?.kind === 'status' && sheet.value.ticket.seq === t.seq) transitions.value = res.items
  } catch (e) {
    sheetError.value = messageOf(e)
  }
}

function openAssignee(t: Ticket, done: () => void): void {
  done()
  sheet.value = { kind: 'assignee', ticket: t }
  sheetError.value = null
}

/** 選んだ時点で送る（PC の一覧と同じく確認を挟まない）。結果はカードのバッジが変わることで見える（6.4） */
async function transition(t: Ticket, to: TicketTransitionOption): Promise<void> {
  if (!to.allowed || sheetBusy.value) return
  sheetBusy.value = true
  sheetError.value = null
  try {
    replaceRow(await ticketsApi.transitionTicket(projectKey.value, t.seq, { to: to.key }))
    closeSheet()
  } catch (e) {
    sheetError.value = messageOf(e)
  } finally {
    sheetBusy.value = false
  }
}

async function assign(t: Ticket, actorId: string | null): Promise<void> {
  if (sheetBusy.value) return
  if ((t.assignee?.id ?? null) === actorId) {
    closeSheet()
    return
  }
  sheetBusy.value = true
  sheetError.value = null
  try {
    replaceRow(await ticketsApi.updateTicket(projectKey.value, t.seq, t.version, { assignee_id: actorId }))
    closeSheet()
  } catch (e) {
    sheetError.value = messageOf(e)
  } finally {
    sheetBusy.value = false
  }
}

const assigneeOptions = computed(() => [
  { value: '', label: uiText('全員') },
  { value: 'me', label: uiText('自分') },
  { value: 'none', label: uiText('未割当') },
])
const groupOptions = computed(() => [
  { value: '' as MobileGroup, label: uiText('なし') },
  { value: 'epic' as MobileGroup, label: uiText('エピック') },
  { value: 'tag' as MobileGroup, label: uiText('タグ') },
])
const assigneeModel = computed({ get: () => assignee.value, set: (v: string) => setQuery({ assignee: v }) })
const groupModel = computed({ get: () => group.value, set: (v: MobileGroup) => setQuery({ group: v }) })

// 新規（題名と種別だけ。2.7.5）
const newTitle = ref('')
const newType = ref<TicketType>('task')
const typeOptions = computed(() => [
  { value: 'task' as TicketType, label: ticketTypeLabels.task },
  { value: 'story' as TicketType, label: ticketTypeLabels.story },
])

// 打ち始めたら「タイトルを入力してください」を消す（直した後まで残さない）
watch(newTitle, () => {
  if (sheet.value?.kind === 'new') sheetError.value = null
})

function openNew(): void {
  newTitle.value = ''
  newType.value = 'task'
  sheet.value = { kind: 'new' }
  sheetError.value = null
}

/** 作ったら、作ったチケットの詳細へ移る（6.4。トーストを使わない） */
async function createNew(): Promise<void> {
  const title = newTitle.value.trim()
  if (title === '') {
    sheetError.value = uiText('タイトルを入力してください')
    return
  }
  if (sheetBusy.value) return
  sheetBusy.value = true
  sheetError.value = null
  try {
    const created = await ticketsApi.createTicket(projectKey.value, { type: newType.value, title })
    closeSheet()
    void loadTickets()
    void router.push({ path: `/p/${projectKey.value}/tickets/${created.seq}`, query: route.query })
  } catch (e) {
    sheetError.value = messageOf(e)
  } finally {
    sheetBusy.value = false
  }
}

// ── 並べ替え（編集モード。2.7.4）──────────────────────────────

/** グループ化しているときは並べ替えない（同じチケットが複数のグループに出うる） */
const canReorder = computed(() => canEdit.value && group.value === '' && listShown.value)
watch(canReorder, (ok) => {
  if (!ok) edit.exit()
})

const listEl = useTemplateRef<HTMLElement>('list')

interface Drag {
  seq: number
  siblings: Ticket[]
  from: number
  to: number
  startY: number
  /** 指の位置（画面の座標）。端に寄っている間、指が止まっていても一覧を送るので覚えておく */
  y: number
  /** 一覧を送った量（掴んでからのスクロールの差） */
  scrolled: number
  dy: number
  /** 兄弟のカードの高さ＋間隔。動かした先の分だけ他のカードをずらす */
  step: number
  /** 掴んだ時点の兄弟のカードの上下の中点（画面の座標） */
  mids: number[]
}
const drag = ref<Drag | null>(null)
const moving = ref(false)

function cardEl(seq: number): HTMLElement | null {
  return listEl.value?.querySelector<HTMLElement>(`[data-row-seq="${seq}"]`) ?? null
}

/** 一覧のスクロールの枠。iPad 横は一覧の枠、それ以外はシェルの本文（`.m-content`） */
function scroller(): HTMLElement | null {
  let el: HTMLElement | null = listEl.value
  while (el) {
    const oy = getComputedStyle(el).overflowY
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el
    el = el.parentElement
  }
  return null
}

let scrollEl: HTMLElement | null = null
let scrollStart = 0
let frame = 0

/** 指の位置とスクロールの差から、動かしているカードのずれと落とす先を決め直す */
function recompute(d: Drag): void {
  d.scrolled = scrollEl ? scrollEl.scrollTop - scrollStart : 0
  d.dy = d.y - d.startY + d.scrolled
  d.to = dropIndex(d.mids, d.from, d.mids[d.from]! + d.dy)
}

/** 端に寄っている間、1コマごとに一覧を送る（指が止まっていても送り続ける） */
function tick(): void {
  frame = 0
  const d = drag.value
  if (!d || !scrollEl) return
  const r = scrollEl.getBoundingClientRect()
  const step = edgeScrollStep(d.y, r.top, r.bottom)
  if (step === 0) return
  const before = scrollEl.scrollTop
  scrollEl.scrollTop = before + step
  if (scrollEl.scrollTop === before) return
  recompute(d)
  frame = requestAnimationFrame(tick)
}

function stopAutoScroll(): void {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
}

function onHandleDown(e: PointerEvent, row: OrderedRow): void {
  if (moving.value) return
  e.preventDefault()
  const siblings = rows.value.filter((r) => r.parentKey === row.parentKey).map((r) => r.ticket)
  const from = siblings.findIndex((t) => t.seq === row.ticket.seq)
  const rects = siblings.map((t) => cardEl(t.seq)?.getBoundingClientRect())
  if (from < 0 || rects.some((r) => r === undefined)) return
  const mine = rects[from]!
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  scrollEl = scroller()
  scrollStart = scrollEl?.scrollTop ?? 0
  drag.value = {
    seq: row.ticket.seq,
    siblings,
    from,
    to: from,
    startY: e.clientY,
    y: e.clientY,
    scrolled: 0,
    dy: 0,
    step: mine.height + 8,
    mids: rects.map((r) => r!.top + r!.height / 2),
  }
}

function onHandleMove(e: PointerEvent): void {
  const d = drag.value
  if (!d) return
  d.y = e.clientY
  recompute(d)
  if (!frame) frame = requestAnimationFrame(tick)
}

async function onHandleUp(): Promise<void> {
  const d = drag.value
  drag.value = null
  stopAutoScroll()
  if (!d) return
  const body = moveBody(d.siblings, d.from, d.to)
  if (!body) return
  moving.value = true
  error.value = null
  try {
    const res = await ticketsApi.moveTicket(projectKey.value, d.seq, body)
    replaceRow({ seq: d.seq, sort_key: res.sort_key, version: res.version, staged_at: res.staged_at })
  } catch (e) {
    error.value = messageOf(e)
    void loadTickets()
  } finally {
    moving.value = false
  }
}

function onHandleCancel(): void {
  drag.value = null
  stopAutoScroll()
}

onUnmounted(stopAutoScroll)

/** ドラッグ中のずらし（px）。動かしているカードは指に付いて動き、間のカードは1枚分ずれる */
function shiftOf(seq: number): number {
  const d = drag.value
  if (!d) return 0
  if (seq === d.seq) return d.dy
  const i = d.siblings.findIndex((t) => t.seq === seq)
  if (i < 0) return 0
  if (d.from < d.to && i > d.from && i <= d.to) return -d.step
  if (d.to < d.from && i >= d.to && i < d.from) return d.step
  return 0
}

const emptyText = computed(() =>
  text.value.trim() !== ''
    ? uiText('「{value0}」を含むものがありません', { value0: text.value.trim() })
    : uiText('フィルタを外すと全件が出ます'),
)
</script>

<template>
  <div class="mb" :class="[layout, { side: sideBySide }]" data-testid="mobile-backlog" :data-stage="stage">
    <EditModeButton v-if="canReorder" v-model="edit.editing.value" kind="reorder" />

    <section v-show="listShown" class="list-pane">
      <div class="toolbar">
        <div class="seg-row">
          <SegmentedControl v-model="stage" class="seg-stage" :options="stageOptions" :label="$ui('段')" data-testid="stage-switch" />
          <SegmentedControl
            v-if="layout === 'tablet-portrait'"
            v-model="columns"
            class="seg-cols"
            :options="columnOptions"
            :label="$ui('列の数')"
            data-testid="columns-switch"
          />
        </div>
        <label class="field">
          <span class="field-icon" aria-hidden="true">⌕</span>
          <input
            v-model="text"
            type="search"
            :placeholder="$ui('この一覧を絞り込む')"
            :aria-label="$ui('この一覧を絞り込む')"
            autocomplete="off"
            enterkeyhint="search"
            data-testid="backlog-text-filter"
          />
          <button v-if="text" type="button" class="clear" :aria-label="$ui('消す')" @click="text = ''">✕</button>
        </label>
        <ChipRow :chips="chips" :label="$ui('絞り込み')" data-testid="backlog-chips" @toggle="onChip" />
      </div>

      <p v-if="edit.editing.value" class="hint">{{ $ui('右端の掴みしろを上下に動かします。終わったら「完了」') }}</p>
      <p v-if="error" class="error" role="alert" data-testid="backlog-error">{{ error }}</p>

      <div ref="list" class="lists" :class="{ editing: edit.editing.value }">
        <p v-if="loaded" class="count" data-testid="backlog-count">
          {{ $ui('{value0}件', { value0: visible.length }) }}
          <template v-if="total > tickets.length">{{ $ui('（上限の{value0}件まで出しています）', { value0: tickets.length }) }}</template>
        </p>
        <div v-if="loaded && visible.length === 0" class="empty" data-testid="backlog-empty">
          <b>{{ $ui('該当するチケットはありません') }}</b>
          <span>{{ emptyText }}</span>
        </div>
        <template v-for="sec in sections" :key="sec.key">
          <h2 v-if="sec.label" class="gh" data-testid="backlog-group">
            <span class="dot" :style="{ background: sec.color ?? 'var(--pb-border)' }" aria-hidden="true"></span>
            <span class="gh-label">{{ sec.label }}</span>
            <span class="gh-count">{{ sec.rows.length }}</span>
          </h2>
          <div class="cards" :class="{ two: twoColumns }">
            <div
              v-for="row in sec.rows"
              :key="`${sec.key}:${row.ticket.seq}`"
              class="row"
              :class="{ dragging: drag?.seq === row.ticket.seq }"
              :style="{
                '--depth': row.depth,
                transform: drag ? `translateY(${shiftOf(row.ticket.seq)}px)` : undefined,
              }"
              :data-row-seq="row.ticket.seq"
            >
              <SwipeRow v-if="!edit.editing.value && (canTransition || canAssign)">
                <template #actions="{ close }">
                  <button
                    v-if="canTransition"
                    type="button"
                    class="act act-status"
                    data-testid="swipe-status"
                    @click="openStatus(row.ticket, close)"
                  >
                    {{ $ui('状態') }}
                  </button>
                  <button
                    v-if="canAssign"
                    type="button"
                    class="act act-assignee"
                    data-testid="swipe-assignee"
                    @click="openAssignee(row.ticket, close)"
                  >
                    {{ $ui('担当') }}
                  </button>
                </template>
                <MobileTicketCard
                  :ticket="row.ticket"
                  :project-key="projectKey"
                  :timezone="projectStore.planTimezone"
                  :epic-color="group === 'epic' ? null : epicByTicket.get(row.ticket.seq) ? sleeveOf(epicByTicket.get(row.ticket.seq)!.seq).color : null"
                  :inline="inlineCards"
                  :selected="sideBySide && detailSeq === row.ticket.seq"
                  role="link"
                  tabindex="0"
                  @click="openTicket(row.ticket)"
                  @keydown.enter="openTicket(row.ticket)"
                />
              </SwipeRow>
              <MobileTicketCard
                v-else
                :ticket="row.ticket"
                :project-key="projectKey"
                :timezone="projectStore.planTimezone"
                :epic-color="group === 'epic' ? null : epicByTicket.get(row.ticket.seq) ? sleeveOf(epicByTicket.get(row.ticket.seq)!.seq).color : null"
                :inline="inlineCards"
                :selected="sideBySide && detailSeq === row.ticket.seq"
                role="link"
                tabindex="0"
                @click="openTicket(row.ticket)"
                @keydown.enter="openTicket(row.ticket)"
              >
                <template v-if="edit.editing.value" #handle>
                  <DragHandle
                    :label="$ui('{value0}-{value1} を並べ替える', { value0: projectKey, value1: row.ticket.seq })"
                    @pointerdown="onHandleDown($event, row)"
                    @pointermove="onHandleMove"
                    @pointerup="onHandleUp"
                    @pointercancel="onHandleCancel"
                  />
                </template>
              </MobileTicketCard>
            </div>
          </div>
        </template>
      </div>

      <button
        v-if="canCreate && !edit.editing.value"
        type="button"
        class="fab"
        :aria-label="$ui('新しいチケット')"
        data-testid="backlog-new"
        @click="openNew"
      >
        ＋
      </button>
    </section>

    <section v-if="sideBySide" class="detail-pane" data-testid="backlog-detail-pane">
      <TicketDetailPane
        v-if="detailSeq !== null"
        :key="detailSeq"
        :project-key="projectKey"
        :seq="detailSeq"
        :members="members"
        :tags="tags"
        :workflow="projectStore.current?.workflow ?? null"
        :candidates="tickets"
        :epics="epics"
        @close="closeDetail"
        @updated="onDetailUpdated"
        @created="loadTickets"
        @deleted="onDetailDeleted"
      />
      <p v-else class="detail-empty">{{ $ui('チケットを選ぶと、ここに詳細が出ます') }}</p>
    </section>
    <section v-else-if="detailSeq !== null" class="detail-full">
      <TicketDetailPane
        :key="detailSeq"
        :project-key="projectKey"
        :seq="detailSeq"
        :members="members"
        :tags="tags"
        :workflow="projectStore.current?.workflow ?? null"
        :candidates="tickets"
        :epics="epics"
        @close="closeDetail"
        @updated="onDetailUpdated"
        @created="loadTickets"
        @deleted="onDetailDeleted"
      />
    </section>

    <BottomSheet
      v-if="sheet?.kind === 'status'"
      :title="$ui('{value0}-{value1} の状態', { value0: projectKey, value1: sheet.ticket.seq })"
      @close="closeSheet"
    >
      <div class="opts" data-testid="status-sheet">
        <div class="opt current" data-testid="status-current">
          <span class="opt-label">{{ statusMarks[sheet.ticket.status.category] }} {{ statusLabel(sheet.ticket.status.key, sheet.ticket.status.name) }}</span>
          <span class="chk" :aria-label="$ui('いまの状態')">✓</span>
        </div>
        <p v-if="transitions === null && !sheetError" class="muted">{{ $ui('読み込み中…') }}</p>
        <button
          v-for="o in transitions ?? []"
          :key="o.key"
          type="button"
          class="opt"
          role="menuitemradio"
          aria-checked="false"
          :disabled="!o.allowed || sheetBusy"
          :data-status="o.key"
          @click="transition(sheet.ticket, o)"
        >
          <span class="opt-label">{{ statusMarks[o.category] }} {{ statusLabel(o.key, o.name) }}</span>
          <small v-if="!o.allowed && o.reason" class="reason">{{ o.reason }}</small>
        </button>
        <p v-if="sheetError" class="error" role="alert">{{ sheetError }}</p>
      </div>
    </BottomSheet>

    <BottomSheet v-else-if="sheet?.kind === 'assignee'" :title="$ui('担当を選ぶ')" @close="closeSheet">
      <div class="opts" data-testid="assignee-sheet">
        <button
          v-for="m in members"
          :key="m.actor_id"
          type="button"
          class="opt"
          role="menuitemradio"
          :aria-checked="sheet.ticket.assignee?.id === m.actor_id"
          :disabled="sheetBusy"
          :data-actor="m.actor_id"
          @click="assign(sheet.ticket, m.actor_id)"
        >
          <Avatar :name="m.display_name" :kind="m.kind" :id="m.actor_id" :size="28" />
          <span class="opt-label">{{ m.display_name }}</span>
          <span v-if="sheet.ticket.assignee?.id === m.actor_id" class="chk" aria-hidden="true">✓</span>
        </button>
        <button
          type="button"
          class="opt"
          role="menuitemradio"
          :aria-checked="sheet.ticket.assignee === null"
          :disabled="sheetBusy"
          data-actor="none"
          @click="assign(sheet.ticket, null)"
        >
          <span class="opt-label">{{ $ui('未割当にする') }}</span>
          <span v-if="sheet.ticket.assignee === null" class="chk" aria-hidden="true">✓</span>
        </button>
        <p v-if="sheetError" class="error" role="alert">{{ sheetError }}</p>
      </div>
    </BottomSheet>

    <BottomSheet v-else-if="sheet?.kind === 'filter'" :title="$ui('フィルタ')" @close="closeSheet">
      <div class="form" data-testid="filter-sheet">
        <p class="flab">{{ $ui('担当') }}</p>
        <SegmentedControl v-model="assigneeModel" :options="assigneeOptions" :label="$ui('担当')" data-testid="filter-assignee" />
        <p class="flab">{{ $ui('グループ') }}</p>
        <SegmentedControl v-model="groupModel" :options="groupOptions" :label="$ui('グループ')" data-testid="filter-group" />
      </div>
      <template #footer>
        <button type="button" class="big" data-testid="filter-apply" @click="closeSheet">
          {{ $ui('{value0}件を表示', { value0: visible.length }) }}
        </button>
      </template>
    </BottomSheet>

    <BottomSheet v-else-if="sheet?.kind === 'new'" :title="$ui('新しいチケット')" @close="closeSheet">
      <form class="form" data-testid="new-sheet" @submit.prevent="createNew">
        <textarea
          v-model="newTitle"
          class="inp"
          rows="2"
          :placeholder="$ui('何をするか（タイトル）')"
          :aria-label="$ui('タイトル')"
          data-testid="new-title"
        ></textarea>
        <p class="flab">{{ $ui('種別') }}</p>
        <SegmentedControl v-model="newType" :options="typeOptions" :label="$ui('種別')" data-testid="new-type" />
        <p v-if="sheetError" class="error" role="alert" data-testid="new-error">{{ sheetError }}</p>
        <button type="submit" class="big" :disabled="sheetBusy" data-testid="new-submit">{{ $ui('作成') }}</button>
      </form>
    </BottomSheet>
  </div>
</template>

<style scoped>
.mb {
  min-height: 100%;
}

.list-pane {
  padding: 0 16px 96px;
}

.toolbar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 10px;
}

.seg-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.seg-stage {
  flex: 1;
}

.seg-cols {
  flex: none;
  width: 130px;
}

.field {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  padding: 0 6px 0 12px;
  border: 1px solid var(--pb-line);
  border-radius: 12px;
  background: var(--pb-surface);
}

.field-icon {
  color: var(--pb-text-muted);
  font-size: 18px;
}

.field input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  color: var(--pb-text);
}

/* WebKit の標準の「消す」は出さない（右の ✕ と二重になる） */
.field input::-webkit-search-cancel-button {
  appearance: none;
}

.clear {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 18px;
  background: none;
  color: var(--pb-text-muted);
}

.hint,
.count {
  margin: 0 4px 8px;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.error {
  margin: 8px 4px;
  color: var(--pb-danger-text);
  font-size: 13.5px;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 48px 16px;
  color: var(--pb-text-muted);
  text-align: center;
}

.empty b {
  color: var(--pb-text);
}

.gh {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 16px 4px 8px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.gh-label {
  overflow: hidden;
  flex: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cards {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* iPad 縦の 2列（2.7.5）。字下げはしない */
.cards.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

/* 子は字下げする（3段まで。orderRows） */
.row {
  position: relative;
  margin-left: calc(var(--depth, 0) * 14px);
  transition: transform 0.15s;
}

.cards.two .row {
  margin-left: 0;
}

/* スワイプの下地をカードと同じ角丸で切る（角の外に下地が見えないように） */
.row :deep(.swipe-row) {
  overflow: hidden;
  border-radius: 14px;
}

.row.dragging {
  z-index: 2;
  box-shadow: 0 8px 24px color-mix(in oklch, var(--pb-text) 18%, transparent);
  border-radius: 14px;
  transition: none;
}

.lists.editing .row :deep(.card) {
  cursor: default;
}

/* スワイプで出す操作（2.7.4）。押せる大きさは 44px 以上 */
.act {
  width: 72px;
  border: 0;
  background: var(--pb-accent);
  color: var(--pb-on-accent);
  font: inherit;
  font-size: 13px;
  font-weight: 700;
}

.act-assignee {
  background: var(--pb-text-muted);
}

/* 右下の ＋。下部タブの上に置く（iPad 横はタブが無い） */
.fab {
  position: fixed;
  right: calc(16px + env(safe-area-inset-right));
  bottom: calc(50px + 16px + env(safe-area-inset-bottom));
  z-index: 5;
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border: 0;
  border-radius: 28px;
  background: var(--pb-accent);
  box-shadow: 0 6px 18px color-mix(in oklch, var(--pb-text) 22%, transparent);
  color: var(--pb-on-accent);
  font-size: 28px;
  line-height: 1;
}

/* iPad 横：一覧（390px）と詳細を並べる（2.7.3） */
.mb.side {
  display: grid;
  grid-template-columns: 390px minmax(0, 1fr);
  height: 100%;
}

.mb.side .list-pane {
  overflow-y: auto;
  min-height: 0;
  border-right: 1px solid var(--pb-line);
}

/* iPad 横は一覧の枠の右下に留める（枠がスクロールするので sticky） */
.mb.side .fab {
  position: sticky;
  right: auto;
  bottom: calc(24px + env(safe-area-inset-bottom));
  margin: 16px 0 0 auto;
}

.mb.side .list-pane {
  padding-bottom: 24px;
}

.detail-pane {
  overflow-y: auto;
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

/* シートの中身 */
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

.form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.flab {
  margin: 8px 0 0;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.inp {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--pb-line);
  border-radius: 12px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
  resize: none;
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

.big:disabled {
  opacity: 0.6;
}
</style>
