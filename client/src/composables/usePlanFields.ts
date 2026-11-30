import type { Ref } from 'vue'

import type { TicketDetail, UpdateTicketRequest } from '../api/tickets'
import { formatPlan, instantOfLocalInput, localInputOf, planDate, planInstant } from '../lib/datetime'
import { useProjectStore } from '../stores/project'

/**
 * チケット詳細の予定日時（`GuiDesign.md` 5.5、7.5「予定日時の出し方」。pb-217）。
 *
 * 終日は基準タイムゾーン（プロジェクトの `planTimezone`）の日付、時刻付きは見る人の日時で
 * 出し入れする。**送るのは呼ぶ側**——欄の編集（`startEdit` / `commitEdit`）と保存（`selectField`）は
 * 詳細の他の欄と共有しているので、ここは値の変換と「終日」の切り替えの組み立てだけを持つ。
 */
export function usePlanFields(
  ticket: Ref<TicketDetail | null>,
  selectField: (patch: UpdateTicketRequest, field: string) => Promise<void>,
) {
  const projectStore = useProjectStore()

  /** 予定の1端を入力欄の文字列にする。終日は基準タイムゾーンの日付、時刻付きは見る人の日時 */
  function planInputOf(ms: number | null, isEnd: boolean): string {
    if (ms === null || ticket.value === null) return ''
    return ticket.value.all_day ? planDate(ms, projectStore.planTimezone, isEnd) : localInputOf(ms)
  }

  /** 入力欄の文字列を瞬間へ戻す（planInputOf の逆） */
  function planInstantOf(raw: string, isEnd: boolean): number | null {
    if (ticket.value?.all_day ?? true) return planInstant(raw, projectStore.planTimezone, isEnd)
    return instantOfLocalInput(raw)
  }

  /** 予定の1端の表示 */
  function planLabel(ms: number | null, isEnd: boolean): string {
    if (ms === null || ticket.value === null) return '—'
    return formatPlan(ms, ticket.value.all_day, projectStore.planTimezone, isEnd)
  }

  /**
   * 「終日」の切り替え。**終日にするときは両端を日の境界へ丸める**——開始はその日の0時、
   * 期限はその日の終わり（翌日の0時）。サーバは終日で0時でない値を 422 で弾く（9.3.1）。
   * 時刻付きにするときは値をそのまま保つ（0時の日時として見える）。
   */
  async function toggleAllDay(next: boolean): Promise<void> {
    const t = ticket.value
    if (t === null || t.all_day === next) return
    const patch: UpdateTicketRequest = { all_day: next }
    if (next) {
      const tz = projectStore.planTimezone
      if (t.start_at !== null) patch.start_at = planInstant(planDate(t.start_at, tz), tz)
      if (t.due_at !== null) patch.due_at = planInstant(planDate(t.due_at, tz, true), tz, true)
    }
    await selectField(patch, 'all_day')
  }

  return { planInputOf, planInstantOf, planLabel, toggleAllDay }
}
