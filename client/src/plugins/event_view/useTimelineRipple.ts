import { computed, ref, shallowRef } from 'vue'
import type { Ref } from 'vue'

import type { ApiError } from '../../api/client'
import { uiText } from '../../locales/ui'
import * as tlApi from './api'
import { fmtDur, fmtSigned, shortTitle } from './format'
import { expectOf, keyOf, laneTop } from './model'
import type { RescheduleChange, RescheduleRequest, RescheduleResult, RowLayout, TlTicket } from './model'
import { clock } from './time'

/** 試算の影（行の中の位置と、添える文字） */
export interface GhostView {
  key: string
  x: number
  w: number
  y: number
  cls: string
  label: string
}

/** 連鎖のずらしが画面から借りるもの。一覧と描き直しの上書きは画面と共有する */
export interface TimelineRippleDeps {
  projectKey: Readonly<Ref<string>>
  tickets: Ref<TlTicket[]>
  /** 試算の応答待ちのバー・ドラッグ中に描く位置。試算が返ったら空にする */
  pending: Ref<Set<number>>
  override: Ref<Map<number, { s: number | null; e: number | null }>>
  /** 自分が確定した版（定期取得で「他の人の変更」と取り違えないため） */
  myVersions: Map<number, number>
  /** 操作の結果（通知の行）。試算を始めたら消す */
  result: Ref<{ kind: 'ok' | 'error'; text: string } | null>
  setResult: (kind: 'ok' | 'error', text: string) => void
  flushDeferred: () => void
  toApiError: (e: unknown) => ApiError
  reloadNow: () => Promise<void>
  ticketOf: (seq: number) => TlTicket | undefined
  X: (t: number) => number
  spanX: (s: number | null, e: number | null) => { x: number; w: number }
  scrollLeft: Readonly<Ref<number>>
  bodyW: Readonly<Ref<number>>
  viewTz: Readonly<Ref<string>>
  withSec: Readonly<Ref<boolean>>
}

interface Trial {
  seq: number
  title: string
  /** `align` は依存を作った直後に、きっかけを動かさずに後ろをそろえる（5.15「依存を引く」） */
  op: 'end' | 'start' | 'now' | 'compact' | 'align'
  /** `align` のとき、作った依存（`FS pb-218 → pb-220`） */
  note: string
  version: number
  body: RescheduleRequest
  from: number | null
  to: number | null
  result: RescheduleResult | null
  stale: boolean
  showAlt: boolean
}

/**
 * 連鎖のずらし（`GuiDesign.md` 5.15「連鎖のずらし（試算の影 → 確定）」、`ApiDesign.md` 9.17）。`TimelinePage` から切り出した（pb-431）。
 *
 * 端を離す・`[いままで延ばす]`・`[ここで詰める]`・依存を作った直後に**試算（`dry_run`）→ 影 → `[確定]`**と進める。
 * 計算はサーバが持つ。確定が 409 なら取り直して試算し直し、もう一度確認を求める。
 */
export function useTimelineRipple(deps: TimelineRippleDeps) {
  const {
    projectKey, tickets, pending, override, myVersions, result, setResult, flushDeferred, toApiError,
    reloadNow, ticketOf, X, spanX, scrollLeft, bodyW, viewTz, withSec,
  } = deps

  const trial = shallowRef<Trial | null>(null)
  const committing = ref(false)

  const activeChanges = computed<RescheduleChange[]>(() => {
    const t = trial.value
    if (!t?.result) return []
    if (t.showAlt && t.result.alternative) return t.result.alternative.changes
    return t.result.changes
  })

  async function startTrial(seq: number, op: Trial['op'], edge?: { start_at?: number; due_at?: number }, note = ''): Promise<void> {
    const t = ticketOf(seq)
    if (!t) return
    const body: RescheduleRequest =
      op === 'compact'
        ? { op: 'compact', on_block: 'reject', dry_run: true }
        : { op: 'move', on_block: 'reject', dry_run: true, ...edge }
    const isStart = op === 'start'
    const tr: Trial = {
      seq,
      title: t.title,
      op,
      note,
      version: t.version,
      body,
      from: op === 'align' ? null : isStart ? t.start_at : t.due_at,
      to: op === 'align' ? null : isStart ? (edge?.start_at ?? null) : (edge?.due_at ?? null),
      result: null,
      stale: false,
      showAlt: false,
    }
    result.value = null
    trial.value = tr
    pending.value = new Set([seq])
    await runTrial(tr)
  }

  async function runTrial(tr: Trial): Promise<void> {
    try {
      const res = await tlApi.reschedule(projectKey.value, tr.seq, tr.version, tr.body)
      if (trial.value !== tr) return
      const target = res.changes.find((c) => c.seq === tr.seq)
      if (target) {
        tr.from = tr.op === 'start' ? target.before.start_at : target.before.due_at
        tr.to = tr.op === 'start' ? target.after.start_at : target.after.due_at
      }
      // 依存を作った直後で、そろえるものが無ければ試算を出さない
      if (tr.op === 'align' && res.result === 'ok' && res.changes.length === 0) {
        trial.value = null
        setResult('ok', uiText('依存を作りました（{value0}）', { value0: tr.note }))
        flushDeferred()
        return
      }
      trial.value = { ...tr, result: res }
    } catch (e) {
      if (trial.value !== tr) return
      trial.value = null
      setResult('error', toApiError(e).message)
      flushDeferred()
    } finally {
      pending.value = new Set()
      override.value = new Map()
    }
  }

  function cancelTrial(): void {
    if (trial.value === null || committing.value) return
    // 依存を作った直後なら、依存は残して予定だけ動かさない
    if (trial.value.op === 'align') setResult('ok', uiText('依存を作りました（{value0}）。予定は動かしていません', { value0: trial.value.note }))
    trial.value = null
    pending.value = new Set()
    override.value = new Map()
    flushDeferred()
  }

  async function commitTrial(useAlt = false): Promise<void> {
    const tr = trial.value
    const res = tr?.result
    if (!tr || !res || committing.value) return
    if (useAlt && !res.alternative) return
    if (!useAlt && res.result !== 'ok') return
    if (useAlt) trial.value = { ...tr, showAlt: true }
    const changes = useAlt ? res.alternative!.changes : res.changes
    const body: RescheduleRequest = {
      ...tr.body,
      dry_run: false,
      on_block: useAlt ? 'shrink' : 'reject',
      expect: expectOf(changes, tr.seq),
    }
    committing.value = true
    try {
      const done = await tlApi.reschedule(projectKey.value, tr.seq, tr.version, body)
      const items = done.items ?? []
      for (const it of items) myVersions.set(it.seq, it.version)
      if (items.length > 0) {
        const by = new Map(items.map((i) => [i.seq, i]))
        tickets.value = tickets.value.map((t) => (by.has(t.seq) ? { ...t, ...by.get(t.seq)! } : t))
      }
      trial.value = null
      setResult('ok', uiText('確定しました（{value0}件を動かしました）', { value0: done.changes.length }))
    } catch (e) {
      const err = toApiError(e)
      if (err.status === 409) {
        // 他の人が先に動かした（`stale_plan`）か、きっかけの版が違う。取り直して試算し直し、もう一度確認を求める
        await reloadNow()
        const fresh = ticketOf(tr.seq)
        if (fresh) {
          const again: Trial = { ...tr, version: fresh.version, result: null, stale: true, showAlt: false }
          trial.value = again
          committing.value = false
          await runTrial(again)
          if (trial.value) trial.value = { ...trial.value, stale: true }
          return
        }
      }
      trial.value = null
      setResult('error', err.message)
    } finally {
      committing.value = false
      flushDeferred()
    }
  }

  function ghostsFor(r: RowLayout): GhostView[] {
    const t = trial.value
    if (!t?.result) return []
    const out: GhostView[] = []
    const alt = t.showAlt && t.result.alternative !== null
    for (const c of activeChanges.value) {
      const bar = r.bars.find((b) => b.seq === c.seq)
      if (!bar) continue
      const y = laneTop(r.lane.get(keyOf(bar)) ?? 0)
      const x = X(c.after.start_at)
      const w = Math.max(3, X(c.after.due_at) - x)
      const ds = c.after.start_at - c.before.start_at
      const de = c.after.due_at - c.before.due_at
      let label: string
      if (c.seq === t.seq) {
        label =
          t.op === 'start'
            ? uiText('開始 {value0}', { value0: clock(viewTz.value, c.after.start_at, withSec.value) })
            : uiText('終了 {value0}', { value0: clock(viewTz.value, c.after.due_at, withSec.value) })
      } else if (ds === de) {
        label = fmtSigned(ds)
      } else {
        label = [ds !== 0 ? uiText('始{value0}', { value0: fmtSigned(ds) }) : '', de !== 0 ? uiText('終{value0}', { value0: fmtSigned(de) }) : '']
          .filter((p) => p !== '')
          .join(' ')
      }
      out.push({ key: `g${c.seq}`, x, w, y, cls: `${c.seq === t.seq ? 'src' : ''} ${alt ? 'sug' : ''}`, label })
    }
    const block = t.result.block
    if (t.result.result === 'blocked' && block && !alt) {
      const bar = r.bars.find((b) => b.seq === block.seq)
      if (bar) {
        const { x, w } = spanX(bar.s, bar.e)
        const label =
          block.code === 'overlaps_previous'
            ? uiText('前は動かしません')
            : uiText('{value0} 足りません', { value0: fmtDur(block.short_ms) })
        out.push({ key: `b${block.seq}`, x, w, y: laneTop(r.lane.get(keyOf(bar)) ?? 0), cls: 'block', label })
      }
    }
    return out
  }

  /** 影が画面の外にあれば、その時刻（`[13:20 の影へ →]`） */
  const farGhost = computed<number | null>(() => {
    const t = trial.value
    if (!t?.result) return null
    let at: number | null = null
    for (const c of activeChanges.value) at = Math.max(at ?? 0, c.after.start_at)
    if (at === null) return null
    const x = X(at)
    return x < scrollLeft.value || x > scrollLeft.value + bodyW.value - 40 ? at : null
  })

  /** 試算の通知の中身 */
  const trialNotice = computed(() => {
    const t = trial.value
    if (!t) return null
    const what = t.op === 'start' ? uiText('開始') : uiText('終了')
    const opName =
      t.op === 'now' ? uiText('［いままで延ばす］') : t.op === 'compact' ? uiText('［ここで詰める］') : t.op === 'align' ? uiText('［依存に合わせる］') : ''
    const head =
      t.op === 'align'
        ? uiText('依存を作りました（{value0}）', { value0: t.note })
        : t.from !== null && t.to !== null
        ? uiText('{value0} の{value1} {value2} → {value3}（{value4}）', {
            value0: shortTitle(t.title),
            value1: what,
            value2: clock(viewTz.value, t.from, withSec.value),
            value3: clock(viewTz.value, t.to, withSec.value),
            value4: fmtSigned(t.to - t.from),
          })
        : shortTitle(t.title)
    if (!t.result) return { kind: 'pending' as const, opName, head, tail: uiText('試算しています…'), alt: '' }
    if (t.result.result === 'ok') {
      const moved = t.result.changes.filter((c) => c.seq !== t.seq)
      const names = moved.map((c) => shortTitle(ticketOf(c.seq)?.title ?? `${projectKey.value}-${c.seq}`, 8)).join('・')
      const tk = ticketOf(t.seq)
      const tail =
        moved.length > 0
          ? t.op === 'align'
            ? uiText('依存に合わせて{value0}件が動きます（{value1}）', { value0: moved.length, value1: names })
            : uiText('後ろの{value0}件が動きます（{value1}）', { value0: moved.length, value1: names })
          : !tk?.no_overlap
            ? uiText('時間重複チェック無しなので、ほかは動きません')
            : t.to !== null && t.from !== null && t.to < t.from
            ? uiText('後ろは動きません（隙間が空きます）')
            : uiText('隙間で吸収し、後ろは動きません')
      return { kind: 'ok' as const, opName, head, tail, alt: '' }
    }
    const msg = t.result.block?.message ?? ''
    let alt = ''
    if (t.result.alternative) {
      const shrunk = t.result.alternative.changes.filter((c) => c.reason === 'shrink' && c.seq !== t.seq)
      alt = shrunk
        .map((c) =>
          uiText('{value0} を {value1}', {
            value0: shortTitle(ticketOf(c.seq)?.title ?? `${projectKey.value}-${c.seq}`, 8),
            value1: fmtDur(c.after.due_at - c.after.start_at),
          }),
        )
        .join('、')
      if (alt === '') alt = uiText('縮めて')
    }
    return { kind: 'blocked' as const, opName, head, tail: msg, alt }
  })

  return { trial, committing, activeChanges, startTrial, cancelTrial, commitTrial, ghostsFor, farGhost, trialNotice }
}
