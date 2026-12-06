<script setup lang="ts">
/**
 * チケット詳細の「子チケット」（`GuiDesign.md` 5.5「子チケット」）。一覧・担当の変更・追加。
 * `TicketDetailPane` から切り出した（pb-429）。
 *
 * 0件なら区画ごと出さないが、追加のモーダルは `[⋯]` の「子チケットを追加」からも開くので、
 * 部品は常に置いておく（詳細が `openNew()` を呼ぶ）。詳細の状態（`ticket`・`busy`）は
 * 詳細と共有する（`ticketDetailContext.ts`）。
 */
import { computed, ref } from 'vue'

import ActorSelect from './ActorSelect.vue'
import type { ActorSelectOption } from './ActorSelect.vue'
import Avatar from './Avatar.vue'
import NewTicketModal from './NewTicketModal.vue'
import type { NewTicketDefaults } from './NewTicketModal.vue'
import type { ProjectMember } from '../api/projects'
import type { Tag } from '../api/tags'
import * as ticketsApi from '../api/tickets'
import { ticketTypeIcons, ticketTypeLabels } from '../api/tickets'
import type { CreateTicketRequest, Ticket } from '../api/tickets'
import { statusLabel } from '../lib/catalogLabels'
import type { TicketDetailContext } from './ticketDetailContext'

const props = defineProps<{
  ctx: TicketDetailContext
  projectKey: string
  /** 詳細が開いているチケット（ルートの `seq`） */
  seq: number
  canEdit: boolean
  /** 子チケットの追加（`ticket.create`） */
  canCreate: boolean
  members: ProjectMember[]
  tags: Tag[]
  /** 親の候補（詳細の `candidates`）。このチケット自身を探すのに使う */
  candidates: Ticket[]
  /** 担当の選択肢。詳細の担当欄と同じ語彙（メンバー＋未割当） */
  assigneeOptions: ActorSelectOption[]
}>()

const ctx = props.ctx
const { ticket, busy, toApiError, movedAway, ticketTo } = ctx

/**
 * 5.4.3 と同じモーダルを、**親をこのチケットに固定して**開く。
 *
 * **新しい API は要らない**——`POST /tickets`（9.3）に `parent_seq` を添える
 * だけである。選択肢（メンバー・タグ・スプリント・親の候補）は詳細ペインが
 * 既に props で受け取っているので、開くたびに往復が増えない。
 */
const showNewChild = ref(false)
const newChildErrors = ref<Record<string, string>>({})

function openNewChild(): void {
  newChildErrors.value = {}
  showNewChild.value = true
}

/**
 * 親の候補。**このチケット自身に固定する**ので1件だけ渡す。
 * **エピックなら親チケット欄には渡さず、エピック欄を固定する**（5.4.3「親チケットとエピック」）
 */
const childParentCandidates = computed<Ticket[]>(() => {
  const t = ticket.value
  if (t === null || t.type === 'epic') return []
  const self = props.candidates.find((c) => c.seq === t.seq)
  return self ? [self] : []
})

/** エピック欄の候補。**エピックの子を作るときだけ**、このチケット自身を1件渡す */
const childEpicCandidates = computed<Ticket[]>(() =>
  ticket.value?.type === 'epic' ? [ticket.value] : [],
)

const newChildDefaults = computed<NewTicketDefaults>(() => {
  const t = ticket.value
  if (t === null) return {}
  return t.type === 'epic' ? { epic_seq: t.seq } : { parent_seq: t.seq }
})

/**
 * 子チケットを作る。
 *
 * **作ったあとは詳細を取り直す**——`children` はサーバが組み立てるもので
 * （9.5.1）、応答は作った子チケットのほうだからである。参照の追加（手元へ
 * 差し込む）とはここが違う。
 */
async function createChild(body: CreateTicketRequest): Promise<void> {
  const t = ticket.value
  if (t === null) return

  busy.value = true
  newChildErrors.value = {}
  try {
    const child = await ticketsApi.createTicket(props.projectKey, { ...body, parent_seq: t.seq })
    showNewChild.value = false
    await ctx.load()
    // **`updated` ではなく `created` を流す**。親の行を差し替えるだけでは
    // **作った子が一覧に一度も現れない**——バックログは詳細を開いたまま子を
    // 増やせるので、リロードするまで見えない状態が残っていた。
    ctx.created(child)
  } catch (e) {
    const err = toApiError(e)
    if (err.details.length > 0) {
      newChildErrors.value = Object.fromEntries(err.details.map((d) => [d.field, d.message]))
    } else {
      showNewChild.value = false
      ctx.fail('children', err.message)
    }
  } finally {
    busy.value = false
  }
}

/**
 * 子チケットの担当を、一覧の行から変える（5.5「子チケット」）。
 *
 * **`children` は `version` を持たない**（`ApiDesign.md` 9.5.1 の `TicketChild` は
 * `seq` / `title` / `type` / `status` / `assignee` だけ）。`PATCH` は `If-Match` が
 * 必須なので（2.8）、**子の詳細を1回引いて `version` を得てから送る。**
 * `TicketChild` に `version` を足す案は採らなかった——**画面の都合でスキーマを
 * 広げるより、往復を1回増やすほうが安い。**
 *
 * **終わったら親の詳細を取り直す。** `children` はサーバが組み立てるものなので、
 * 応答（子のほう）を手元へ差し込んでも親の一覧は古いままである。
 */
async function setChildAssignee(childSeq: number, assigneeId: string | null): Promise<void> {
  if (!props.canEdit || busy.value) return
  const parentSeq = props.seq
  busy.value = true
  ctx.clearFail()
  try {
    const cur = await ticketsApi.getTicket(props.projectKey, childSeq)
    await ticketsApi.updateTicket(props.projectKey, childSeq, cur.version, {
      assignee_id: assigneeId,
    })
    await ctx.load()
    if (ticket.value !== null) ctx.updated(ticket.value)
  } catch (e) {
    if (movedAway(parentSeq)) return
    const err = toApiError(e)
    ctx.fail('children', err.details[0]?.message ?? err.message)
  } finally {
    busy.value = false
  }
}

defineExpose({ openNew: openNewChild })
</script>

<template>
  <!-- 子チケット（5.5「子チケット」）。**直下の子だけで、孫は含めない。**
       **子が無いときはセクションごと出さない**（空の見出しを置かない） -->
  <section v-if="ticket && ticket.children.length > 0" class="block">
    <div class="block-head">
      <h3 class="block-title">{{ $ui('子チケット (') }}{{ ticket.children.length }})</h3>
      <!-- **見出し右の追加**（5.5）。0件だとこのセクションごと消えるので、
           最初の1件は `[⋯]` から作る -->
      <button
        v-if="canCreate"
        type="button"
        class="block-add"
        @click="openNewChild"
      > {{ $ui('+ 追加') }} </button>
    </div>
    <ul class="children">
      <li v-for="c in ticket.children" :key="c.seq" class="child-row">
        <!-- **行クリックでその子の詳細を開く**（同じペインが差し替わる）。
             **担当のセルはリンクの外に出す**——`<select>` をリンクの
             中に置くと、開こうとしただけで子の詳細へ飛ぶ -->
        <RouterLink class="child" :to="ticketTo(c.seq)">
          <span class="type-icon" :title="ticketTypeLabels[c.type]" aria-hidden="true">
            {{ ticketTypeIcons[c.type] }}
          </span>
          <code class="child-id">{{ projectKey }}-{{ c.seq }}</code>
          <span class="child-title">{{ c.title }}</span>
          <span class="child-status">{{ statusLabel(c.status.key, c.status.name) }}</span>
        </RouterLink>
        <span class="child-assignee">
          <!-- 選択肢は親自身の担当欄と同じ語彙（プロジェクトのメンバー＋未割当） -->
          <ActorSelect
            v-if="canEdit"
            :value="c.assignee?.id ?? ''"
            :options="assigneeOptions"
            :disabled="busy"
            :label="$ui('{value0}-{value1} の担当', { value0: projectKey, value1: c.seq })"
            variant="compact" @change="setChildAssignee(c.seq, $event || null)"
          />
          <template v-else-if="c.assignee">
            <Avatar :name="c.assignee.display_name" :kind="c.assignee.kind" :id="c.assignee.id" :size="20" />
            {{ c.assignee.display_name }}
          </template>
          <span v-else class="muted">—</span>
        </span>
      </li>
    </ul>
  </section>

  <NewTicketModal
    v-if="showNewChild && ticket"
    :project-key="projectKey"
    :members="members"
    :tags="tags"
    :candidates="childParentCandidates"
    :epics="childEpicCandidates"
    :defaults="newChildDefaults"
    lock-parent
    :busy="busy"
    :field-errors="newChildErrors"
    @close="showNewChild = false"
    @save="createChild"
  />
</template>

<style scoped src="./ticketDetailBlocks.css"></style>

<style scoped>
/* ── 子チケット ───────────────────────────────────────────── */

.children {
  list-style: none;
}

/* **行は「リンク部分」と「担当のセル」の2つに割れている**。
   担当を変える操作がリンクの遷移と食い合わないようにするため */
.child-row {
  display: flex;
  align-items: center;
  gap: var(--pb-space-2);
  min-width: 0;
}

.child {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--pb-space-2);
  min-width: 0;
  padding: var(--pb-space-1) var(--pb-space-2);
  border-radius: var(--pb-radius);
}

.child:hover {
  background: var(--pb-hover);
}
</style>
