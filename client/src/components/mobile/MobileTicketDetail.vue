<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'

import Avatar from '../Avatar.vue'
import AssigneeSheet from './AssigneeSheet.vue'
import BottomSheet from './BottomSheet.vue'
import StatusSheet from './StatusSheet.vue'
import { ApiError } from '../../api/client'
import * as commentsApi from '../../api/comments'
import { defaultCommentKind } from '../../api/comments'
import type { TicketComment } from '../../api/comments'
import * as dodApi from '../../api/dod'
import type { TicketDoDItem } from '../../api/dod'
import { linkLabel } from '../../api/links'
import type { ProjectMember } from '../../api/projects'
import type { Tag } from '../../api/tags'
import * as ticketsApi from '../../api/tickets'
import {
  executionModeLabels,
  executionModeOptions,
  priorityLabels,
  priorityOrder,
  statusMarks,
  ticketTypeLabels,
} from '../../api/tickets'
import type {
  Ticket,
  TicketDetail,
  TicketExecutionMode,
  TicketPriority,
  TicketTransitionOption,
  UpdateTicketRequest,
} from '../../api/tickets'
import { statusLabel } from '../../lib/catalogLabels'
import { formatDateTime, formatPlan, instantOfLocalInput, isPastDue, localInputOf, planDate, planInstant } from '../../lib/datetime'
import { renderMarkdown } from '../../lib/markdown'
import { canSendComment, dodProgress, editorPatch, nextTransition } from '../../lib/mobileTicket'
import { uiText } from '../../locales/ui'
import { useAuthStore } from '../../stores/auth'
import { useProjectStore } from '../../stores/project'

/**
 * チケット詳細のモバイル表示（`GuiDesign.md` 2.7.5「チケット詳細」）。PC の `TicketDetailPane`（5.5）と
 * URL・API・権限を共有し、出し方だけを変える。
 *
 * - **状態は先頭の大きなボタン**（押すとシート）。隣の `◯◯へ` で次の状態へ1回で進める
 *   （選び方は `lib/mobileTicket.ts` の `nextTransition`。完了へは出さない）
 * - **メタ情報は1列のリスト。** 担当・予定・エピック・タグはシート、優先度・実行モードは端末の
 *   ピッカー（2.7.4「選択肢」）。実行者（エージェント）は破線の紫で人と区別する
 * - 完了条件は押して付け外し。子チケットと関連チケットは**読むだけ**で、押すとその詳細を開く
 * - **コメント欄は画面の下に固定する**（下部タブはシェルが隠す。2.7.3）
 * - 題名と説明の編集は**全画面のエディタ**（上部バーの右の編集ボタン）
 *
 * **ここに無い項目（参考リンク・履歴・作業記録・自律実行・削除・親や見積りの編集）は PC の画面で扱う**
 * （2.7.5）。末尾にそう1行出す。
 */
const props = defineProps<{
  projectKey: string
  seq: number
  /** 担当の選択肢（`GET /projects/:key` の `members[]`） */
  members: ProjectMember[]
  tags: Tag[]
  /** エピックの選択肢（`GET /tickets?type=epic`） */
  epics: Ticket[]
}>()

const emit = defineEmits<{
  /** 変更が確定した。一覧側が該当行だけ差し替える */
  updated: [ticket: TicketDetail]
}>()

const route = useRoute()
const auth = useAuthStore()
const projectStore = useProjectStore()

const canEdit = computed(() => auth.canInProject(props.projectKey, 'ticket.edit'))
const canAssign = computed(() => auth.canInProject(props.projectKey, 'ticket.assign'))
const canTransition = computed(() => auth.canInProject(props.projectKey, 'ticket.transition'))
const canComment = computed(() => auth.canInProject(props.projectKey, 'comment.create'))
const canViewPlan = computed(() => auth.canInProject(props.projectKey, 'plan.view'))

function messageOf(e: unknown): string {
  if (e instanceof ApiError) return e.details[0]?.message ?? e.message
  return uiText('予期しないエラーが発生しました')
}

// ── 取得 ─────────────────────────────────────────────────────

const ticket = ref<TicketDetail | null>(null)
const loadError = ref<string | null>(null)
const busy = ref(false)
/** 先頭の状態の行・メタのリストの直下に出す失敗（6.4。トーストを使わない） */
const error = ref<string | null>(null)
/** 遷移の候補。`◯◯へ` を出すために開いたときにも引く（9.7） */
const transitions = ref<TicketTransitionOption[] | null>(null)

async function load(): Promise<void> {
  loadError.value = null
  try {
    ticket.value = await ticketsApi.getTicket(props.projectKey, props.seq)
    void loadTransitions()
  } catch (e) {
    loadError.value = messageOf(e)
  }
}

async function loadTransitions(): Promise<void> {
  const t = ticket.value
  if (t === null || !canTransition.value) return
  transitions.value = null
  try {
    const res = await ticketsApi.listTransitions(props.projectKey, t.seq)
    if (ticket.value?.seq === t.seq) transitions.value = res.items
  } catch (e) {
    statusError.value = messageOf(e)
  }
}

function apply(next: TicketDetail): void {
  ticket.value = next
  emit('updated', next)
}

// ── 状態（9.6）────────────────────────────────────────────────

const next = computed(() => (ticket.value ? nextTransition(ticket.value.status.category, transitions.value) : null))
const statusError = ref<string | null>(null)

async function transition(to: TicketTransitionOption): Promise<void> {
  const t = ticket.value
  if (t === null || busy.value) return
  busy.value = true
  statusError.value = null
  try {
    apply(await ticketsApi.transitionTicket(props.projectKey, t.seq, { to: to.key }))
    closeSheet()
    void loadTransitions()
  } catch (e) {
    statusError.value = messageOf(e)
  } finally {
    busy.value = false
  }
}

// ── シート ───────────────────────────────────────────────────

type Sheet = 'status' | 'assignee' | 'schedule' | 'epic' | 'tags'
const sheet = ref<Sheet | null>(null)

function openSheet(kind: Sheet): void {
  error.value = null
  statusError.value = null
  if (kind === 'schedule') resetScheduleDraft()
  sheet.value = kind
}

function closeSheet(): void {
  sheet.value = null
}

/**
 * `PATCH` を1回送る（9.5.2）。`If-Match` は直前の応答の `version`。失敗はシートの中か
 * メタのリストの直下に出し、値は戻さない（応答が来るまで画面の値は変えていない）。
 */
async function save(patch: UpdateTicketRequest, closeAfter = true): Promise<boolean> {
  const t = ticket.value
  if (t === null || busy.value) return false
  busy.value = true
  error.value = null
  try {
    apply(await ticketsApi.updateTicket(props.projectKey, t.seq, t.version, patch))
    if (closeAfter) closeSheet()
    return true
  } catch (e) {
    error.value = messageOf(e)
    return false
  } finally {
    busy.value = false
  }
}

async function assign(actorId: string | null): Promise<void> {
  if ((ticket.value?.assignee?.id ?? null) === actorId) {
    closeSheet()
    return
  }
  await save({ assignee_id: actorId })
}

// 優先度・実行モード：端末のピッカーで選んだ時点で送る（2.7.4「選択肢」）
const priorityOptions = [...priorityOrder].reverse() as TicketPriority[]

function onPriority(value: string): void {
  void save({ priority: value === '' ? null : (value as TicketPriority) }, false)
}

function onExecutionMode(value: string): void {
  // 自律実行は選択肢に出さない（始めるのは PC の画面。PATCH では設定できない）
  void save({ execution_mode: value as Exclude<TicketExecutionMode, 'delegated'> }, false)
}

// 予定：開始と期日を1枚のシートで直す（7.5「予定日時の出し方」。PC と同じ変換）
const startDraft = ref('')
const dueDraft = ref('')

function planInputOf(ms: number | null, isEnd: boolean): string {
  if (ms === null || ticket.value === null) return ''
  return ticket.value.all_day ? planDate(ms, projectStore.planTimezone, isEnd) : localInputOf(ms)
}

function planInstantOf(raw: string, isEnd: boolean): number | null {
  if (ticket.value?.all_day ?? true) return planInstant(raw, projectStore.planTimezone, isEnd)
  return instantOfLocalInput(raw)
}

function planLabel(ms: number | null, isEnd: boolean): string {
  if (ms === null || ticket.value === null) return '—'
  return formatPlan(ms, ticket.value.all_day, projectStore.planTimezone, isEnd)
}

function resetScheduleDraft(): void {
  startDraft.value = planInputOf(ticket.value?.start_at ?? null, false)
  dueDraft.value = planInputOf(ticket.value?.due_at ?? null, true)
}

async function saveSchedule(): Promise<void> {
  const t = ticket.value
  if (t === null) return
  const patch: UpdateTicketRequest = {}
  for (const [field, raw, isEnd] of [['start_at', startDraft.value, false], ['due_at', dueDraft.value, true]] as const) {
    if (raw === planInputOf(t[field], isEnd)) continue
    const ms = raw === '' ? null : planInstantOf(raw, isEnd)
    if (raw !== '' && ms === null) {
      error.value = uiText('日付または日時の形式で入力してください')
      return
    }
    patch[field] = ms
  }
  if (Object.keys(patch).length === 0) {
    closeSheet()
    return
  }
  await save(patch)
}

const overdue = computed(() => ticket.value !== null && isPastDue(ticket.value.due_at) && ticket.value.closed_at === null)

// エピック：親（エピック以外）が無いときだけ選べる（5.5「エピック欄」）
const parentTicket = computed(() => {
  const p = ticket.value?.parent
  return p && p.type !== 'epic' ? p : null
})
const epicSelectable = computed(() => canEdit.value && parentTicket.value === null)

async function pickEpic(seq: number | null): Promise<void> {
  if ((ticket.value?.epic?.seq ?? null) === seq) {
    closeSheet()
    return
  }
  await save({ parent_seq: seq })
}

// タグ：付け外しのたびに送り、シートは開いたまま（`tag_ids` は丸ごと置き換える。9.5.2）
const tagIds = computed(() => new Set((ticket.value?.tags ?? []).map((t) => t.id)))

async function toggleTag(id: string): Promise<void> {
  const nextIds = new Set(tagIds.value)
  if (nextIds.has(id)) nextIds.delete(id)
  else nextIds.add(id)
  await save({ tag_ids: [...nextIds] }, false)
}

// ── 完了条件（9.9）───────────────────────────────────────────

const dodError = ref<string | null>(null)

async function toggleDoD(item: TicketDoDItem): Promise<void> {
  const t = ticket.value
  if (t === null || busy.value || !canEdit.value) return
  busy.value = true
  dodError.value = null
  try {
    const updated = await dodApi.updateDoD(props.projectKey, t.seq, item.id, { is_satisfied: !item.is_satisfied })
    const i = t.dod.findIndex((d) => d.id === item.id)
    if (i >= 0) t.dod[i] = updated
    emit('updated', t)
  } catch (e) {
    dodError.value = messageOf(e)
  } finally {
    busy.value = false
  }
}

// ── 子と関連（読むだけ）────────────────────────────────────────

/** 押した先の詳細も、今の一覧（`from` とその条件）の上に開く（3.2） */
function ticketTo(seq: number) {
  return { path: `/p/${props.projectKey}/tickets/${seq}`, query: route.query }
}

// ── コメント（9.8）───────────────────────────────────────────

/** **古い順に持つ**（描く順）。取得は `desc` で、入れるときに反転する（PC の `TicketComments` と同じ） */
const comments = ref<TicketComment[]>([])
const commentPage = ref(1)
const commentPages = ref(1)
const commentError = ref<string | null>(null)
const COMMENTS_PER_PAGE = 50

async function loadComments(page = 1): Promise<void> {
  commentError.value = null
  try {
    const res = await commentsApi.listComments(props.projectKey, props.seq, { order: 'desc', per_page: COMMENTS_PER_PAGE, page })
    const older = [...res.items].reverse()
    comments.value = page === 1 ? older : [...older, ...comments.value]
    commentPage.value = page
    commentPages.value = res.total_pages
  } catch (e) {
    commentError.value = messageOf(e)
  }
}

const draft = ref('')
const sending = ref(false)
const sendError = ref<string | null>(null)
const draftRef = useTemplateRef<HTMLTextAreaElement>('draftRef')
const scroller = useTemplateRef<HTMLElement>('scroller')

/** 入力に合わせて高さを伸ばす（最大 120px。それ以上は中でスクロール） */
function fitDraft(): void {
  const el = draftRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`
}

async function send(): Promise<void> {
  if (!canSendComment(draft.value) || sending.value) return
  sending.value = true
  sendError.value = null
  try {
    const created = await commentsApi.createComment(props.projectKey, props.seq, { body_md: draft.value, kind: defaultCommentKind })
    comments.value = [...comments.value, created]
    draft.value = ''
    if (ticket.value) ticket.value.comment_count += 1
    await nextTick()
    fitDraft()
    // 書いたコメントが見えるところまで送る（結果は一覧に出ることで見える。6.4）
    scroller.value?.scrollTo({ top: scroller.value.scrollHeight })
  } catch (e) {
    sendError.value = messageOf(e)
  } finally {
    sending.value = false
  }
}

// ── 全画面のエディタ（題名と説明）──────────────────────────────

const editorOpen = ref(false)
const editTitle = ref('')
const editBody = ref('')
const editorError = ref<string | null>(null)
const titleRef = useTemplateRef<HTMLTextAreaElement>('titleRef')

async function openEditor(): Promise<void> {
  const t = ticket.value
  if (t === null) return
  editTitle.value = t.title
  editBody.value = t.body_md ?? ''
  editorError.value = null
  editorOpen.value = true
  await nextTick()
  titleRef.value?.focus()
}

async function saveEditor(): Promise<void> {
  const t = ticket.value
  if (t === null || busy.value) return
  const { patch, error: invalid } = editorPatch(t, { title: editTitle.value, body_md: editBody.value })
  if (invalid === 'empty_title') {
    editorError.value = uiText('タイトルを入力してください')
    return
  }
  if (patch === null) {
    editorOpen.value = false
    return
  }
  busy.value = true
  editorError.value = null
  try {
    apply(await ticketsApi.updateTicket(props.projectKey, t.seq, t.version, patch))
    editorOpen.value = false
  } catch (e) {
    // 失敗しても書いたものは捨てない（5.5 / 6.4）
    editorError.value = messageOf(e)
  } finally {
    busy.value = false
  }
}

// ── 起動 ─────────────────────────────────────────────────────

const body = computed(() => renderMarkdown(ticket.value?.body_md ?? ''))

onMounted(() => {
  void load()
  void loadComments()
})

watch(
  () => props.seq,
  () => {
    ticket.value = null
    transitions.value = null
    comments.value = []
    sheet.value = null
    editorOpen.value = false
    void load()
    void loadComments()
  },
)
</script>

<template>
  <div class="mtd" data-testid="mobile-ticket-detail" :data-seq="seq">
    <Teleport defer to="#pb-mobile-actions">
      <button
        v-if="ticket && canEdit"
        type="button"
        class="ib"
        :aria-label="$ui('題名と説明を直す')"
        data-testid="detail-edit"
        @click="openEditor"
      >
        <svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M11.5 2.5 13.5 4.5 5.5 12.5 2.5 13.5 3.5 10.5z" />
        </svg>
      </button>
    </Teleport>

    <div ref="scroller" class="scroll">
      <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
      <p v-else-if="!ticket" class="muted pad">{{ $ui('読み込み中…') }}</p>
      <template v-else>
        <div class="r-top">
          <code>{{ projectKey }}-{{ ticket.seq }}</code>
          <span>{{ ticketTypeLabels[ticket.type] }}</span>
        </div>
        <h2 class="d-title" data-testid="detail-title">{{ ticket.title }}</h2>

        <div class="status-row">
          <button
            type="button"
            class="status-btn"
            :disabled="!canTransition"
            data-testid="detail-status"
            :aria-label="$ui('状態：{value0}', { value0: statusLabel(ticket.status.key, ticket.status.name) })"
            @click="openSheet('status')"
          >
            <span class="badge" :class="`st-${ticket.status.category}`">
              <span class="mark" aria-hidden="true">{{ statusMarks[ticket.status.category] }}</span>{{ statusLabel(ticket.status.key, ticket.status.name) }}
            </span>
            <span v-if="canTransition" class="chev" aria-hidden="true">▾</span>
          </button>
          <button v-if="next" type="button" class="next-btn" :disabled="busy" data-testid="detail-next" @click="transition(next)">
            {{ $ui('{value0}へ', { value0: statusLabel(next.key, next.name) }) }}
          </button>
        </div>
        <p v-if="statusError && sheet !== 'status'" class="error" role="alert">{{ statusError }}</p>

        <div class="group" data-testid="detail-meta">
          <button v-if="canAssign" type="button" class="gi" data-testid="meta-assignee" @click="openSheet('assignee')">
            <span class="lab">{{ $ui('担当') }}</span>
            <span class="v">
              <template v-if="ticket.assignee">
                <Avatar :name="ticket.assignee.display_name" :kind="ticket.assignee.kind" :id="ticket.assignee.id" :size="22" />
                {{ ticket.assignee.display_name }}
              </template>
              <template v-else>{{ $ui('未割当') }}</template>
            </span>
            <span class="go" aria-hidden="true">›</span>
          </button>
          <div v-else class="gi" data-testid="meta-assignee">
            <span class="lab">{{ $ui('担当') }}</span>
            <span class="v">{{ ticket.assignee?.display_name ?? $ui('未割当') }}</span>
          </div>

          <div v-if="ticket.working_agent" class="gi" data-testid="meta-agent">
            <span class="lab">{{ $ui('実行者') }}</span>
            <span class="v">
              <span class="agent-chip">
                <Avatar :name="ticket.working_agent.display_name" :kind="ticket.working_agent.kind" :id="ticket.working_agent.id" :size="20" />
                {{ ticket.working_agent.display_name }}
              </span>
            </span>
          </div>

          <component
            :is="canEdit ? 'button' : 'div'"
            :type="canEdit ? 'button' : undefined"
            class="gi"
            data-testid="meta-schedule"
            @click="canEdit && openSheet('schedule')"
          >
            <span class="lab">{{ $ui('予定') }}</span>
            <span class="v num">
              {{ planLabel(ticket.start_at, false) }} →
              <b v-if="overdue" class="over">⚠ {{ planLabel(ticket.due_at, true) }}</b>
              <template v-else>{{ planLabel(ticket.due_at, true) }}</template>
            </span>
            <span v-if="canEdit" class="go" aria-hidden="true">›</span>
          </component>

          <label class="gi">
            <span class="lab">{{ $ui('優先度') }}</span>
            <select
              v-if="canEdit"
              class="pick"
              :value="ticket.priority ?? ''"
              :disabled="busy"
              data-testid="meta-priority"
              @change="onPriority(($event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ $ui('未設定') }}</option>
              <option v-for="p in priorityOptions" :key="p" :value="p">{{ priorityLabels[p] }}</option>
            </select>
            <span class="v" data-testid="meta-priority-value">{{ ticket.priority ? priorityLabels[ticket.priority] : $ui('未設定') }}</span>
            <span v-if="canEdit" class="go updown" aria-hidden="true">⌄</span>
          </label>

          <RouterLink v-if="parentTicket" :to="ticketTo(parentTicket.seq)" class="gi" data-testid="meta-parent">
            <span class="lab">{{ $ui('親') }}</span>
            <span class="v">{{ projectKey }}-{{ parentTicket.seq }} {{ parentTicket.title }}</span>
            <span class="go" aria-hidden="true">›</span>
          </RouterLink>

          <component
            :is="epicSelectable ? 'button' : 'div'"
            :type="epicSelectable ? 'button' : undefined"
            class="gi"
            data-testid="meta-epic"
            @click="epicSelectable && openSheet('epic')"
          >
            <span class="lab">{{ $ui('エピック') }}</span>
            <span class="v">{{ ticket.epic?.title ?? $ui('なし') }}</span>
            <span v-if="epicSelectable" class="go" aria-hidden="true">›</span>
          </component>

          <component
            :is="canEdit ? 'button' : 'div'"
            :type="canEdit ? 'button' : undefined"
            class="gi"
            data-testid="meta-tags"
            @click="canEdit && openSheet('tags')"
          >
            <span class="lab">{{ $ui('タグ') }}</span>
            <span class="v tags">
              <span v-for="g in ticket.tags" :key="g.id" class="tag">{{ g.name }}</span>
              <template v-if="ticket.tags.length === 0">{{ $ui('なし') }}</template>
            </span>
            <span v-if="canEdit" class="go" aria-hidden="true">›</span>
          </component>

          <label class="gi">
            <span class="lab">{{ $ui('実行モード') }}</span>
            <select
              v-if="canEdit && ticket.execution_mode !== 'delegated'"
              class="pick"
              :value="ticket.execution_mode"
              :disabled="busy"
              data-testid="meta-mode"
              @change="onExecutionMode(($event.target as HTMLSelectElement).value)"
            >
              <option v-for="m in executionModeOptions" :key="m" :value="m">{{ executionModeLabels[m] }}</option>
            </select>
            <span class="v" data-testid="meta-mode-value">{{ executionModeLabels[ticket.execution_mode] }}</span>
            <span v-if="canEdit && ticket.execution_mode !== 'delegated'" class="go updown" aria-hidden="true">⌄</span>
          </label>
        </div>
        <p v-if="error && sheet === null" class="error" role="alert" data-testid="meta-error">{{ error }}</p>

        <div class="gh"><span>{{ $ui('説明') }}</span></div>
        <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown を通した HTML だけを渡す -->
        <div v-if="ticket.body_md" class="md" data-testid="detail-body" v-html="body"></div>
        <p v-else class="muted">{{ $ui('説明はありません') }}</p>

        <div class="gh">
          <span>{{ $ui('完了条件') }}</span><span>{{ dodProgress(ticket.dod) }}</span>
        </div>
        <div v-if="ticket.dod.length > 0" class="group" data-testid="detail-dod">
          <button
            v-for="d in ticket.dod"
            :key="d.id"
            type="button"
            class="dod"
            :class="{ on: d.is_satisfied }"
            role="checkbox"
            :aria-checked="d.is_satisfied"
            :disabled="!canEdit || busy"
            @click="toggleDoD(d)"
          >
            <span class="box" aria-hidden="true">{{ d.is_satisfied ? '✓' : '' }}</span>
            <span class="dod-body">{{ d.body }}</span>
          </button>
        </div>
        <p v-else class="muted">{{ $ui('完了条件はありません') }}</p>
        <p v-if="dodError" class="error" role="alert">{{ dodError }}</p>

        <template v-if="ticket.children.length > 0">
          <div class="gh">
            <span>{{ $ui('子チケット') }}</span><span>{{ ticket.children.length }}</span>
          </div>
          <div class="group" data-testid="detail-children">
            <RouterLink v-for="c in ticket.children" :key="c.seq" :to="ticketTo(c.seq)" class="gi">
              <span class="lab mono">{{ c.seq }}</span>
              <span class="v grow">{{ c.title }}</span>
              <span class="badge" :class="`st-${c.status.category}`">
                <span class="mark" aria-hidden="true">{{ statusMarks[c.status.category] }}</span>{{ statusLabel(c.status.key, c.status.name) }}
              </span>
            </RouterLink>
          </div>
        </template>

        <template v-if="canViewPlan && ticket.links.length > 0">
          <div class="gh">
            <span>{{ $ui('関連チケット') }}</span><span>{{ ticket.links.length }}</span>
          </div>
          <div class="group" data-testid="detail-links">
            <RouterLink v-for="l in ticket.links" :key="l.id" :to="ticketTo(l.ticket.seq)" class="gi">
              <span class="lab">{{ linkLabel(l.link_type, l.direction, l.lag_days, l.lag_seconds) }}</span>
              <span class="v grow">{{ l.ticket.seq }} {{ l.ticket.title }}</span>
              <span class="go" aria-hidden="true">›</span>
            </RouterLink>
          </div>
        </template>

        <div class="gh">
          <span>{{ $ui('コメント') }}</span><span>{{ ticket.comment_count }}</span>
        </div>
        <button v-if="commentPage < commentPages" type="button" class="more" @click="loadComments(commentPage + 1)">
          {{ $ui('前のコメントを読む') }}
        </button>
        <div class="cmts" data-testid="detail-comments">
          <div v-for="c in comments" :key="c.id" class="cmt" :class="{ agent: c.origin === 'agent' }" data-testid="comment">
            <Avatar :name="c.author.display_name" :kind="c.author.kind" :id="c.author.id" :size="28" />
            <div class="bub">
              <div class="h">
                <b>{{ c.author.display_name }}</b>
                <span v-if="c.origin === 'agent'" class="ai">AI</span>
                <span>{{ formatDateTime(c.created_at) }}</span>
              </div>
              <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown を通した HTML だけを渡す -->
              <div v-if="c.body_md !== null" class="b md" v-html="renderMarkdown(c.body_md)"></div>
              <div v-else class="b deleted">{{ $ui('削除されました') }}</div>
            </div>
          </div>
          <p v-if="comments.length === 0 && !commentError" class="muted">{{ $ui('まだコメントはありません') }}</p>
          <p v-if="commentError" class="error" role="alert">{{ commentError }}</p>
        </div>

        <p class="foot" data-testid="detail-pc-note">
          {{ $ui('参考リンク・履歴・作業記録・自律実行・削除・親や見積りの編集は、PC版の画面で扱います') }}
        </p>
      </template>
    </div>

    <form v-if="ticket && canComment" class="composer" data-testid="detail-composer" @submit.prevent="send">
      <p v-if="sendError" class="error send-error" role="alert">{{ sendError }}</p>
      <div class="composer-row">
        <textarea
          ref="draftRef"
          v-model="draft"
          rows="1"
          :placeholder="$ui('コメントを書く')"
          :aria-label="$ui('コメント')"
          data-testid="comment-draft"
          @input="fitDraft"
        ></textarea>
        <button type="submit" class="send" :disabled="!canSendComment(draft) || sending" :aria-label="$ui('送信')" data-testid="comment-send">
          <svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
          </svg>
        </button>
      </div>
    </form>

    <template v-if="ticket">
      <StatusSheet
        v-if="sheet === 'status'"
        :title="$ui('{value0}-{value1} の状態', { value0: projectKey, value1: ticket.seq })"
        :current="ticket.status"
        :transitions="transitions"
        :busy="busy"
        :error="statusError"
        @pick="transition"
        @close="closeSheet"
      />

      <AssigneeSheet
        v-else-if="sheet === 'assignee'"
        :members="members"
        :current-id="ticket.assignee?.id ?? null"
        :busy="busy"
        :error="error"
        @pick="assign"
        @close="closeSheet"
      />

      <BottomSheet v-else-if="sheet === 'schedule'" :title="$ui('予定')" @close="closeSheet">
        <form class="form" data-testid="schedule-sheet" @submit.prevent="saveSchedule">
          <label class="flab" for="m-start">{{ $ui('開始') }}</label>
          <input id="m-start" v-model="startDraft" class="inp" :type="ticket.all_day ? 'date' : 'datetime-local'" data-testid="schedule-start" />
          <label class="flab" for="m-due">{{ $ui('期日') }}</label>
          <input id="m-due" v-model="dueDraft" class="inp" :type="ticket.all_day ? 'date' : 'datetime-local'" data-testid="schedule-due" />
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <button type="submit" class="big" :disabled="busy" data-testid="schedule-save">{{ $ui('保存') }}</button>
        </form>
      </BottomSheet>

      <BottomSheet v-else-if="sheet === 'epic'" :title="$ui('エピック')" @close="closeSheet">
        <div class="opts" data-testid="epic-sheet">
          <button
            v-for="e in epics"
            :key="e.seq"
            type="button"
            class="opt"
            role="menuitemradio"
            :aria-checked="ticket.epic?.seq === e.seq"
            :disabled="busy"
            :data-epic="e.seq"
            @click="pickEpic(e.seq)"
          >
            <span class="opt-label">{{ e.title }}</span>
            <span v-if="ticket.epic?.seq === e.seq" class="chk" aria-hidden="true">✓</span>
          </button>
          <button
            type="button"
            class="opt"
            role="menuitemradio"
            :aria-checked="ticket.epic === null"
            :disabled="busy"
            data-epic="none"
            @click="pickEpic(null)"
          >
            <span class="opt-label">{{ $ui('エピックなし') }}</span>
            <span v-if="ticket.epic === null" class="chk" aria-hidden="true">✓</span>
          </button>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
        </div>
      </BottomSheet>

      <BottomSheet v-else-if="sheet === 'tags'" :title="$ui('タグ')" @close="closeSheet">
        <div class="opts" data-testid="tags-sheet">
          <button
            v-for="g in tags"
            :key="g.id"
            type="button"
            class="opt"
            role="menuitemcheckbox"
            :aria-checked="tagIds.has(g.id)"
            :disabled="busy"
            :data-tag="g.id"
            @click="toggleTag(g.id)"
          >
            <span class="opt-label">{{ g.name }}</span>
            <span v-if="tagIds.has(g.id)" class="chk" aria-hidden="true">✓</span>
          </button>
          <p v-if="tags.length === 0" class="muted">{{ $ui('このプロジェクトにはタグがありません') }}</p>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
        </div>
        <template #footer>
          <button type="button" class="big" data-testid="tags-done" @click="closeSheet">{{ $ui('完了') }}</button>
        </template>
      </BottomSheet>
    </template>

    <Teleport to="body">
      <div v-if="editorOpen" class="editor" role="dialog" aria-modal="true" :aria-label="$ui('題名と説明を直す')" data-testid="detail-editor">
        <header class="ed-bar">
          <button type="button" class="ed-btn" data-testid="editor-cancel" @click="editorOpen = false">{{ $ui('キャンセル') }}</button>
          <span class="ed-title">{{ projectKey }}-{{ seq }}</span>
          <button type="button" class="ed-btn strong" :disabled="busy" data-testid="editor-save" @click="saveEditor">{{ $ui('保存') }}</button>
        </header>
        <div class="ed-body">
          <p v-if="editorError" class="error" role="alert" data-testid="editor-error">{{ editorError }}</p>
          <label class="flab" for="m-ed-title">{{ $ui('タイトル') }}</label>
          <textarea id="m-ed-title" ref="titleRef" v-model="editTitle" class="inp ed-t" rows="2" data-testid="editor-title"></textarea>
          <label class="flab" for="m-ed-body">{{ $ui('説明（Markdown）') }}</label>
          <textarea id="m-ed-body" v-model="editBody" class="inp ed-b" data-testid="editor-body"></textarea>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* 高さを受け取り、中身をスクロールさせて投稿欄を下に留める（2.7.5「コメント欄は画面の下に固定する」） */
.mtd {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.scroll {
  flex: 1;
  min-height: 0;
  padding: 0 16px 24px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.pad {
  padding: 16px 0;
}

.r-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.d-title {
  margin: 4px 0 12px;
  font-size: 21px;
  font-weight: 720;
  line-height: 1.35;
  text-wrap: pretty;
  overflow-wrap: anywhere;
}

.status-row {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
}

.status-btn {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  height: 48px;
  padding: 0 14px;
  border: 1px solid var(--pb-border);
  border-radius: 14px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
  font-size: 16px;
  font-weight: 700;
}

.status-btn:disabled {
  opacity: 1;
}

.chev {
  color: var(--pb-text-muted);
}

.next-btn {
  flex: none;
  height: 48px;
  padding: 0 16px;
  border: 0;
  border-radius: 14px;
  background: var(--pb-accent);
  color: var(--pb-on-accent);
  font: inherit;
  font-size: 15px;
  font-weight: 700;
}

.next-btn:disabled {
  opacity: 0.6;
}

/* 状態のバッジ（MobileTicketCard と同じ描き分け。8.7） */
.badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 13.5px;
  font-weight: 650;
  white-space: nowrap;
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

/* メタ情報の1列のリスト。グループは角丸 14px（2.7.8） */
.group {
  overflow: hidden;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
}

.gi {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 48px;
  padding: 8px 14px;
  border: 0;
  border-top: 1px solid var(--pb-line);
  background: none;
  color: var(--pb-text);
  font: inherit;
  text-align: left;
  text-decoration: none;
}

.gi:first-child {
  border-top: 0;
}

button.gi:active,
a.gi:active {
  background: var(--pb-elevated);
}

.lab {
  flex: none;
  width: 84px;
  color: var(--pb-text-muted);
  font-size: 14px;
}

.lab.mono {
  width: auto;
  min-width: 36px;
  font-family: var(--pb-font-mono, monospace);
  font-size: 12.5px;
}

.v {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  text-align: right;
  overflow-wrap: anywhere;
}

.v.grow {
  justify-content: flex-start;
  text-align: left;
}

.num {
  font-variant-numeric: tabular-nums;
}

.over {
  color: var(--pb-danger-text);
}

/*
 * 端末の標準のピッカー（2.7.4「選択肢」）。**値は普通の文字で出し（長くても折り返す）、透明な
 * select を行全体に重ねる。** select に値を描かせると、書体の幅しだいで選択肢の末尾が欠ける
 * （Pixel で「仕上げる」が切れた）。押すと端末の選択肢が開くのは同じ。基準は行（6.7）
 */
.gi {
  position: relative;
}

.pick {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  font-size: 16px;
}

.updown {
  font-size: 15px;
  line-height: 1;
}

.go {
  flex: none;
  color: var(--pb-text-muted);
  font-size: 18px;
}

.tag {
  padding: 1px 8px;
  border: 1px solid var(--pb-line);
  border-radius: 999px;
  font-size: 13px;
}

/* 実行者（エージェント）は破線の紫で人と区別する（5.5 と同じ） */
.agent-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px 2px 4px;
  border: 1px dashed var(--pb-ai-border);
  border-radius: 999px;
  background: var(--pb-ai-bg);
  color: var(--pb-ai-text);
}

.gh {
  display: flex;
  justify-content: space-between;
  margin: 22px 4px 8px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.md {
  font-size: 15px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.md :deep(p) {
  margin: 0 0 8px;
}

.md :deep(pre),
.md :deep(table) {
  display: block;
  max-width: 100%;
  overflow-x: auto;
}

.dod {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  min-height: 48px;
  padding: 12px 14px;
  border: 0;
  border-top: 1px solid var(--pb-line);
  background: none;
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.dod:first-child {
  border-top: 0;
}

.dod:disabled {
  opacity: 1;
}

.box {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  margin-top: 1px;
  border: 1.5px solid var(--pb-border);
  border-radius: 7px;
  color: var(--pb-on-accent);
  font-size: 13px;
}

.dod.on .box {
  border-color: var(--pb-accent);
  background: var(--pb-accent);
}

.dod.on .dod-body {
  color: var(--pb-text-muted);
  text-decoration: line-through;
}

.more {
  width: 100%;
  min-height: 44px;
  border: 0;
  background: none;
  color: var(--pb-accent);
  font: inherit;
}

.cmt {
  display: flex;
  gap: 10px;
  padding: 10px 2px;
}

.bub {
  flex: 1;
  min-width: 0;
}

.h {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.h b {
  color: var(--pb-text);
  font-size: 13.5px;
}

.ai {
  padding: 0 6px;
  border: 1px dashed var(--pb-ai-border);
  border-radius: 6px;
  background: var(--pb-ai-bg);
  color: var(--pb-ai-text);
  font-size: 11px;
  font-weight: 700;
}

.b {
  margin-top: 4px;
  padding: 8px 12px;
  border: 1px solid var(--pb-line);
  border-radius: 4px 14px 14px;
  background: var(--pb-surface);
  font-size: 14.5px;
}

.b.md {
  line-height: 1.6;
}

.b :deep(p:last-child) {
  margin-bottom: 0;
}

/* エージェントのコメントは破線の紫（5.5 と同じ） */
.cmt.agent .b {
  border: 1px dashed var(--pb-ai-border);
  background: var(--pb-ai-bg);
}

.b.deleted {
  color: var(--pb-text-muted);
  font-style: italic;
}

.foot {
  margin: 22px 4px 8px;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.muted {
  margin: 0 4px;
  color: var(--pb-text-muted);
  font-size: 13.5px;
}

.error {
  margin: 8px 4px;
  color: var(--pb-danger-text);
  font-size: 13.5px;
}

/* 投稿欄は画面の下に固定する。ホームバーを避ける（2.7.2 セーフエリア） */
.composer {
  flex: none;
  padding: 8px 12px calc(8px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--pb-line);
  background: color-mix(in oklch, var(--pb-bg) 82%, transparent);
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
}

.composer-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.composer textarea {
  flex: 1;
  min-width: 0;
  min-height: 42px;
  max-height: 120px;
  padding: 9px 16px;
  border: 1px solid var(--pb-border);
  border-radius: 21px;
  background: var(--pb-bg);
  color: var(--pb-text);
  font: inherit;
  font-size: 16px;
  line-height: 1.4;
  resize: none;
}

.composer textarea:focus {
  border-color: var(--pb-accent);
  outline: none;
}

.send-error {
  margin: 0 4px 6px;
}

.send {
  display: grid;
  flex: none;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 0;
  border-radius: 50%;
  background: var(--pb-accent);
  color: var(--pb-on-accent);
}

.send:disabled {
  opacity: 0.45;
}

.ib {
  display: grid;
  place-items: center;
  min-width: 44px;
  height: 44px;
  border: 0;
  background: none;
  color: var(--pb-accent);
}

/* シートの中身（AssigneeSheet / StatusSheet と同じ行の形） */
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
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--pb-line);
  border-radius: 12px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
  font-size: 16px;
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

/* 全画面のエディタ（2.7.5）。シートより上に重ね、セーフエリアを避ける */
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
  color: var(--pb-text-muted);
  font-size: 14px;
  font-weight: 650;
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

.ed-t {
  flex: none;
  font-weight: 650;
}

.ed-b {
  flex: 1;
  min-height: 0;
  line-height: 1.6;
  resize: none;
}
</style>
