<script setup lang="ts">
import { uiText } from '../locales/ui'
/**
 * バックログの新規チケット（`GuiDesign.md` 5.4.3）。モーダル・初期値・作成。
 * `BacklogPage` から切り出した（pb-430）。
 *
 * `+ 新規チケット`・セクションの `+`・`c` キー・エピックのパネルの `[+ 新規エピック]` から
 * 画面が `open()` / `openEpic()` を呼ぶ。書き込み中の印と結果の欄は画面と共有する
 * （`backlogContext.ts`）。
 */
import { computed, ref, toRefs } from 'vue'

import NewTicketModal from './NewTicketModal.vue'
import type { NewTicketDefaults } from './NewTicketModal.vue'
import type { ProjectMember } from '../api/projects'
import type { Tag } from '../api/tags'
import * as ticketsApi from '../api/tickets'
import type { CreateTicketRequest, Ticket } from '../api/tickets'
import type { GroupAxis } from '../lib/ticketGroups'
import type { BacklogContext } from './backlogContext'

const props = defineProps<{
  ctx: BacklogContext
  projectKey: string
  members: ProjectMember[]
  tags: Tag[]
  /** いま一覧に出ているチケット（親の候補） */
  tickets: Ticket[]
  /** エピックの選択肢 */
  epics: Ticket[]
  /** エピックフィルタの選択（URL の `parent`） */
  epicSeqs: number[]
  /** グループ化の軸 */
  group: GroupAxis
}>()

const { busy, result, error, toApiError, loadTickets, reloadEpics } = props.ctx
const { projectKey, tickets, epicSeqs, group } = toRefs(props)
const epicSeqSet = computed(() => new Set(props.epics.map((e) => e.seq)))

const showNewModal = ref(false)
const newDefaults = ref<NewTicketDefaults>({})
/** 新規エピックとして開いているか（5.4.3「新規エピック」） */
const newEpicMode = ref(false)
const newFieldErrors = ref<Record<string, string>>({})

/**
 * 親チケットの選択肢（5.4.3）。**いま一覧に出ているチケット**から選ぶ。
 *
 * **エピックで絞り込み中は「そのエピック配下かつ未完了」に絞る**——絞り込んで
 * 作業しているときに、視野の外のチケットを親に選べても選ぶ理由がない。
 * **エピックは入れない**——エピック欄で選ぶ（5.4.3「親チケットとエピック」）。
 * 以前は、選択中のエピック自身をここへ足していた。
 */
const parentCandidates = computed<Ticket[]>(() => {
  if (epicSeqs.value.length === 0) return tickets.value
  return tickets.value.filter((t) => t.closed_at === null)
})

/**
 * グループ化中にセクション内から作成した場合、**その軸の値を初期値に入れる**（5.4.3）。
 *
 * 状態の軸だけは初期値を持たない——ワークフローの入口はサーバが決めるため、
 * モーダルに状態の欄そのものが無い（9.3）。
 *
 * **エピックを1つだけ選んでいるときは、そのエピックがエピック欄の初期値になる**（5.4）。
 * 2つ以上のときは入れない——どちらの配下に作るのかを決められない。
 */
function open(sectionKey?: string): void {
  const defaults: NewTicketDefaults = {}
  if (
    sectionKey !== undefined &&
    group.value !== '' &&
    sectionKey !== 'none' &&
    sectionKey !== 'top'
  ) {
    if (group.value === 'parent') {
      // エピックのセクションなら、エピック欄に入れる（親チケット欄の候補にエピックは無い。5.4.3）
      const seq = Number(sectionKey)
      if (epicSeqSet.value.has(seq)) defaults.epic_seq = seq
      else defaults.parent_seq = seq
    }
    if (group.value === 'tag') defaults.tag_ids = [sectionKey]
    // **スプリントの軸だけ初期値を持たない**。9.3 が `sprint_id` を
    // 受け付けなくなったためで、所属はスプリントを開始したときに決まる。
    // 状態の軸が初期値を持たないのと同じ形である。
    if (group.value === 'assignee') defaults.assignee_id = sectionKey
  }
  if (
    defaults.parent_seq === undefined &&
    defaults.epic_seq === undefined &&
    epicSeqs.value.length === 1
  ) {
    defaults.epic_seq = epicSeqs.value[0]
  }
  newEpicMode.value = false
  newDefaults.value = defaults
  newFieldErrors.value = {}
  result.value = ''
  showNewModal.value = true
}

/**
 * 新規エピック（5.4.3「新規エピック」）。`エピック[…]` のパネルから開く。
 *
 * **同じモーダルを種別エピックに固定して使う。** 初期値は持たない——絞り込み中の
 * エピックを親に入れると、エピックの入れ子ができる。
 */
function openEpic(): void {
  newEpicMode.value = true
  newDefaults.value = {}
  newFieldErrors.value = {}
  result.value = ''
  showNewModal.value = true
}

/**
 * 作成する。**チケット詳細へは飛ばさない。** 一覧を取り直し、結果を操作した場所に出す（6.4）。
 */
async function createTicket(body: CreateTicketRequest): Promise<void> {
  busy.value = true
  newFieldErrors.value = {}
  try {
    const created = await ticketsApi.createTicket(projectKey.value, body)
    showNewModal.value = false
    // **エピックは行に出ない**ので、取り直すのは語彙のほう（5.4.3「新規エピック」）
    if (created.type === 'epic') await reloadEpics()
    else await loadTickets()
    result.value = uiText("✓ {value0}-{value1}「{value2}」を作成しました", { value0: projectKey.value, value1: created.seq, value2: created.title })
  } catch (e) {
    const err = toApiError(e)
    if (err.status === 422) {
      // `field` は 2.5 の形式で必ず入る（`ErrorDetail` の required）
      const fields: Record<string, string> = {}
      for (const d of err.details) fields[d.field] = d.message
      newFieldErrors.value = fields
    }
    // 欄に紐づかない理由は、モーダルを閉じずに伝える必要がある。
    // 422 以外（403 など）はここで拾って画面上部へ出す。
    if (err.status !== 422) {
      showNewModal.value = false
      error.value = err
    }
  } finally {
    busy.value = false
  }
}

defineExpose({
  open,
  openEpic,
  /** モーダルが開いているか。開いている間、画面のキー操作は背後の一覧へ効かせない */
  isOpen: computed(() => showNewModal.value),
})
</script>

<template>
  <NewTicketModal
    v-if="showNewModal"
    :project-key="projectKey"
    :members="members"
    :tags="tags"
    :candidates="parentCandidates"
    :epics="epics"
    :epic-mode="newEpicMode"
    :defaults="newDefaults"
    :busy="busy"
    :field-errors="newFieldErrors"
    @close="showNewModal = false"
    @save="createTicket"
  />
</template>
