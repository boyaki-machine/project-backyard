import { computed, ref, watch, type Ref } from 'vue'

import { getAgentUsage, listAgentRuns } from '../api/agentUsage'
import type { AgentUsage, AgentUsageRunList } from '../api/agentUsage'
import { uiNumber, uiText } from '../locales/ui'
import { useAuthStore } from '../stores/auth'

/**
 * 進捗分析の「エージェント実績」の取得と表示の値（`GuiDesign.md` 2.7.5「進捗分析」）。
 *
 * **PC（`InsightsPage`）とモバイル表示（`MobileInsightsPage`）で共有する。** 出し分けるのは並べ方だけで、
 * 取得・期間・未計測の書き方は同じにする。
 */
export function useAgentUsage(key: Ref<string>) {
  const auth = useAuthStore()
  const canRead = computed(() => auth.canInProject(key.value, 'analytics.view'))
  const from = ref('')
  const to = ref('')
  const summary = ref<AgentUsage | null>(null)
  const runs = ref<AgentUsageRunList | null>(null)
  const loading = ref(false)
  const error = ref('')
  let request = 0

  /** 日別のグラフの目盛りの上限。実行と評価の多い方にそろえる（0 で割らない） */
  const maxTokens = computed(() =>
    Math.max(1, ...(summary.value?.daily.map((day) => Math.max(day.run_tokens, day.evaluation_tokens)) ?? [])),
  )

  async function fetch(page = 1, initial = false): Promise<void> {
    const mine = ++request
    if (!canRead.value) {
      summary.value = null
      runs.value = null
      loading.value = false
      return
    }
    loading.value = true
    error.value = ''
    const project = key.value
    const period = initial ? {} : { from_date: from.value, to_date: to.value }
    try {
      const [usage, details] = await Promise.all([getAgentUsage(project, period), listAgentRuns(project, { ...period, page })])
      if (mine !== request) return
      summary.value = usage
      runs.value = details
      from.value = usage.from_date
      to.value = usage.to_date
    } catch (err) {
      if (mine !== request) return
      summary.value = null
      runs.value = null
      error.value = err instanceof Error ? err.message : uiText('実績を取得できませんでした')
    } finally {
      if (mine === request) loading.value = false
    }
  }

  watch(
    [key, canRead],
    () => {
      from.value = ''
      to.value = ''
      void fetch(1, true)
    },
    { immediate: true },
  )

  return { canRead, from, to, summary, runs, loading, error, maxTokens, fetch }
}

/** 合計。**全件が未計測なら「未計測」**と書き、0 と書かない */
export function measured(sum: number, count: number, missing: number): string {
  return count > 0 && count === missing ? uiText('未計測') : uiNumber(sum)
}

/** 1件の値。null は「未計測」 */
export function value(n: number | null): string {
  return n === null ? uiText('未計測') : uiNumber(n)
}

const resultSources: Record<string, string> = {
  completed: '完了の報告',
  partial: '一部完了の報告',
  blocked: '進められない報告',
  failed: '失敗',
  abandoned: '放棄',
}

export function resultLabel(status: string): string {
  return uiText(resultSources[status] ?? status)
}
