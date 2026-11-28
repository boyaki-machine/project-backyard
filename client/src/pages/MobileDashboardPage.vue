<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import MobileTicketCard from '../components/mobile/MobileTicketCard.vue'
import { ApiError } from '../api/client'
import * as dashboardApi from '../api/dashboard'
import type { ProjectStats, TicketTrends } from '../api/dashboard'
import * as ticketsApi from '../api/tickets'
import { backlogTicketTypes, statusCategoryLabels, statusCategoryOrder, statusMarks } from '../api/tickets'
import type { StatusCategory, Ticket } from '../api/tickets'
import { openSeries, sparkPoints } from '../lib/mobileHome'
import { uiText } from '../locales/ui'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'
import { useUiStore } from '../stores/ui'

/**
 * ホーム（ダッシュボード）のモバイル表示（`GuiDesign.md` 2.7.5「ホーム」）。PC の `DashboardPage`（5.3）と
 * URL・API・権限を共有し、出し方だけを変える。
 *
 * - オンステージの状態別の件数を**タイル**（スマホは 2×2、タブレットは横に4つ）。押すとバックログを
 *   その状態で開く（`status_category`。モバイルのバックログの状態のチップと同じ条件）
 * - **要対応は件数だけ**（5.3 と同じ 更新なし・期限超過・未割当）。**押して開かない**——モバイルの
 *   バックログは `stale` と `open` の条件を持たず、押した先の件数が合わないため
 * - 自分の担当（5件まで。カード）と、未完了の推移（未着手＋着手中の折れ線。4週）
 *
 * ブロックは、データ源の閲覧権限が無ければ出さず API も呼ばない（5.3。`analytics.view` / `ticket.view`）。
 * 1本落ちてもそのブロックだけをエラーにする。
 */
const props = defineProps<{ projectKey: string }>()

const auth = useAuthStore()
const router = useRouter()
const projectStore = useProjectStore()
const ui = useUiStore()

const canViewAnalytics = computed(() => auth.canInProject(props.projectKey, 'analytics.view'))
const canViewTickets = computed(() => auth.canInProject(props.projectKey, 'ticket.view'))

const MINE_PER_PAGE = 5
const TREND_PERIOD = '4w' as const
const SPARK_W = 320
const SPARK_H = 80

function messageOf(e: unknown): string {
  return e instanceof ApiError ? e.message : uiText('通信に失敗しました')
}

const stats = ref<ProjectStats | null>(null)
const statsError = ref('')
const mine = ref<Ticket[]>([])
const mineTotal = ref(0)
const mineError = ref('')
const trends = ref<TicketTrends | null>(null)
const trendsError = ref('')

async function loadStats(): Promise<void> {
  if (!canViewAnalytics.value) return
  statsError.value = ''
  try {
    stats.value = await dashboardApi.getProjectStats(props.projectKey)
  } catch (e) {
    statsError.value = messageOf(e)
  }
}

async function loadMine(): Promise<void> {
  if (!canViewTickets.value) return
  mineError.value = ''
  try {
    const res = await ticketsApi.listTickets(props.projectKey, {
      assignee: 'me',
      open: 'true',
      type: backlogTicketTypes.join(','),
      per_page: MINE_PER_PAGE,
    })
    mine.value = res.items
    mineTotal.value = res.total
  } catch (e) {
    mineError.value = messageOf(e)
  }
}

async function loadTrends(): Promise<void> {
  if (!canViewAnalytics.value) return
  trendsError.value = ''
  try {
    trends.value = await dashboardApi.getTicketTrends(props.projectKey, TREND_PERIOD)
  } catch {
    trendsError.value = uiText('チケットの状態別推移を取得できませんでした')
  }
}

watch(
  () => props.projectKey,
  () => {
    stats.value = null
    mine.value = []
    trends.value = null
    // 基準タイムゾーン（カードの期限）と表示名のために、プロジェクトも取る（PC と同じ）
    void Promise.allSettled([projectStore.fetchCurrent(props.projectKey), loadStats(), loadMine(), loadTrends()])
  },
  { immediate: true },
)

// ── タイル ───────────────────────────────────────────────────

const tiles = computed(() =>
  statusCategoryOrder.map((c) => ({ category: c, count: stats.value?.onstage.by_category[c] ?? 0 })),
)

function openTile(c: StatusCategory): void {
  if (!canViewTickets.value) return
  void router.push({ path: `/p/${props.projectKey}/backlog`, query: { status_category: c } })
}

// ── 要対応（件数だけ）──────────────────────────────────────────

const attention = computed(() => {
  const s = stats.value
  if (s === null) return []
  const rows: { key: string; text: string; count: number }[] = []
  if (s.stale.count > 0) rows.push({ key: 'stale', text: uiText('{value0}日以上更新なし', { value0: s.stale.threshold_days }), count: s.stale.count })
  if (s.overdue > 0) rows.push({ key: 'overdue', text: uiText('期限超過'), count: s.overdue })
  if (s.unassigned > 0) rows.push({ key: 'unassigned', text: uiText('未割当'), count: s.unassigned })
  return rows
})

// ── 未完了の推移 ─────────────────────────────────────────────

const series = computed(() => openSeries(trends.value?.daily ?? []))
const points = computed(() => sparkPoints(series.value, SPARK_W, SPARK_H))
const firstDay = computed(() => trends.value?.daily[0]?.date.slice(5).replace('-', '/') ?? '')

function openTicket(t: Ticket): void {
  void router.push(`/p/${props.projectKey}/tickets/${t.seq}`)
}
</script>

<template>
  <div class="md" data-testid="mobile-dashboard">
    <template v-if="canViewAnalytics">
      <p v-if="statsError" class="error" role="alert">{{ statsError }}</p>
      <div class="kpis" :class="{ four: ui.mobileLayout !== 'phone' }" data-testid="home-tiles" :aria-label="$ui('オンステージの状態別件数')">
        <component
          :is="canViewTickets ? 'button' : 'div'"
          v-for="t in tiles"
          :key="t.category"
          :type="canViewTickets ? 'button' : undefined"
          class="kpi"
          :class="{ hot: t.category === 'in_progress' }"
          data-testid="home-tile"
          :data-category="t.category"
          @click="openTile(t.category)"
        >
          <span class="l"><span aria-hidden="true">{{ statusMarks[t.category] }}</span> {{ statusCategoryLabels[t.category] }}</span>
          <span class="n">{{ stats ? t.count : '—' }}</span>
        </component>
      </div>

      <template v-if="attention.length > 0">
        <div class="gh"><span>{{ $ui('要対応') }}</span></div>
        <div class="group" data-testid="home-attention">
          <div v-for="a in attention" :key="a.key" class="gi" :class="{ warn: a.key === 'overdue' }" :data-key="a.key">
            <span class="lab">{{ a.text }}</span>
            <span class="v">{{ $ui('{value0}件', { value0: a.count }) }}</span>
          </div>
        </div>
      </template>
    </template>

    <template v-if="canViewTickets">
      <div class="gh">
        <span>{{ $ui('自分の担当') }}</span><span>{{ $ui('{value0}件', { value0: mineTotal }) }}</span>
      </div>
      <p v-if="mineError" class="error" role="alert">{{ mineError }}</p>
      <div class="cards" data-testid="home-mine">
        <button v-for="t in mine" :key="t.seq" type="button" class="card-btn" @click="openTicket(t)">
          <MobileTicketCard :ticket="t" :project-key="projectKey" :timezone="projectStore.planTimezone" />
        </button>
        <p v-if="!mineError && mine.length === 0" class="muted">{{ $ui('自分の担当はありません') }}</p>
        <RouterLink
          v-if="mineTotal > mine.length"
          class="more"
          :to="{ path: `/p/${projectKey}/backlog`, query: { assignee: 'me' } }"
          data-testid="home-mine-more"
        >
          {{ $ui('すべて見る（{value0}件）', { value0: mineTotal }) }}
        </RouterLink>
      </div>
    </template>

    <template v-if="canViewAnalytics">
      <div class="gh"><span>{{ $ui('未完了の推移（4週）') }}</span></div>
      <div class="group chart" data-testid="home-trend">
        <p v-if="trendsError" class="error" role="alert">{{ trendsError }}</p>
        <template v-else-if="series.length > 0">
          <svg
            class="spark"
            :viewBox="`0 -4 ${SPARK_W} ${SPARK_H + 8}`"
            preserveAspectRatio="none"
            role="img"
            :aria-label="$ui('未完了の件数は{value0}件から{value1}件', { value0: series[0]!, value1: series.at(-1)! })"
          >
            <polyline :points="`0,${SPARK_H} ${points} ${SPARK_W},${SPARK_H}`" fill="var(--pb-elevated)" stroke="none" />
            <polyline :points="points" fill="none" stroke="var(--pb-accent)" stroke-width="2" vector-effect="non-scaling-stroke" />
          </svg>
          <div class="legend">
            <span>{{ firstDay }}　{{ $ui('{value0}件', { value0: series[0]! }) }}</span>
            <span>{{ $ui('今日') }}　{{ $ui('{value0}件', { value0: series.at(-1)! }) }}</span>
          </div>
        </template>
        <p v-else class="muted">{{ $ui('読み込み中…') }}</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.md {
  padding: 0 16px 24px;
}

/* スマホは 2×2、タブレットは横に4つ（2.7.5） */
.kpis {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

/* 幅ではなく端末で決める（スマホは横に持っても 2×2） */
.kpis.four {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.kpi {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 76px;
  padding: 12px 14px;
  border: 1px solid var(--pb-line);
  border-radius: 16px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

button.kpi:active {
  background: var(--pb-elevated);
}

.kpi.hot {
  border-color: transparent;
  background: var(--pb-active);
}

.kpi .l {
  color: var(--pb-text-muted);
  font-size: 13px;
}

.kpi .n {
  font-size: 30px;
  font-variant-numeric: tabular-nums;
  font-weight: 760;
  line-height: 1.1;
}

.gh {
  display: flex;
  justify-content: space-between;
  margin: 22px 4px 8px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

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
  min-height: 48px;
  padding: 8px 14px;
  border-top: 1px solid var(--pb-line);
}

.gi:first-child {
  border-top: 0;
}

.gi .lab {
  flex: 1;
  min-width: 0;
}

.gi .v {
  flex: none;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
}

.gi.warn .v {
  color: var(--pb-danger-text);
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

.more {
  display: grid;
  place-items: center;
  min-height: 44px;
  color: var(--pb-accent);
  text-decoration: none;
}

.chart {
  padding: 12px 14px;
}

.spark {
  display: block;
  width: 100%;
  height: 92px;
}

.legend {
  display: flex;
  justify-content: space-between;
  margin-top: 6px;
  color: var(--pb-text-muted);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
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
</style>
