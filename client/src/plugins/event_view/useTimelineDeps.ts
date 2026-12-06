import { computed, ref, shallowRef } from 'vue'
import type { Ref } from 'vue'

import type { ApiError } from '../../api/client'
import { lagText } from '../../lib/lagText'
import { uiText } from '../../locales/ui'
import * as tlApi from './api'
import { BAR_H, depEndAt, depPath, depTypeOf, depViolated, depWouldCycle, isDepType } from './model'
import type { Bar, DepBox, DepEnd, DepPath, DepType, TlLink, TlTicket } from './model'

/** 依存線と、依存を引く操作が見るバー（`TimelinePage` の `BarView` の一部） */
interface DepBarView {
  bar: Bar
  x: number
  w: number
  y: number
}

/** 依存線と、依存を引く操作が画面から借りるもの */
export interface TimelineDepsDeps {
  projectKey: Readonly<Ref<string>>
  links: Readonly<Ref<TlLink[]>>
  /** 当日（`day`）だけ線を引き、引ける。版の推移（`step`）では引かない */
  mode: Readonly<Ref<'day' | 'step'>>
  rowViews: Readonly<Ref<{ row: { height: number }; bars: DepBarView[] }[]>>
  canPlan: Readonly<Ref<boolean>>
  /** 試算の確認中・確定の応答待ちのあいだは引けない */
  trialOpen: Readonly<Ref<boolean>>
  committing: Readonly<Ref<boolean>>
  scroller: Readonly<Ref<HTMLDivElement | null>>
  /** 行の見出しの幅・時間軸の高さ */
  labelW: number
  axisH: number
  /** 操作の結果（通知の行）。引き始めたら消す */
  result: Ref<{ kind: 'ok' | 'error'; text: string } | null>
  onScroll: () => void
  flushDeferred: () => void
  setResult: (kind: 'ok' | 'error', text: string) => void
  toApiError: (e: unknown) => ApiError
  reloadNow: () => Promise<void>
  ticketOf: (seq: number) => TlTicket | undefined
  /** 依存を作ったら、先行を動かさずに後ろをそろえる試算を出す */
  alignAfter: (seq: number, note: string) => Promise<void>
  openDetail: (seq: number, e?: MouseEvent) => void
}

interface DepLine {
  key: string
  path: DepPath
  bad: boolean
  hot: boolean
  tag: string
  tagW: number
  title: string
}

interface LinkDrag {
  src: number
  srcEnd: DepEnd
  /** ポインタ（本体の座標） */
  x: number
  y: number
  target: number | null
  targetEnd: DepEnd
  type: DepType
  /** 落とせない理由。落とせるなら空 */
  reason: string
}

/**
 * 依存線と、バーからバーへ依存を引く操作（`GuiDesign.md` 5.15「依存線」「依存を引く」）。
 * `TimelinePage` から切り出した（pb-431）。
 *
 * 線は当日の表示だけに引く。同じ行で接している FS は継ぎ目の ◆ で示すので線にしない。
 * 引いて落とす前に、自分自身・同じ依存・輪になる依存を画面で止め、作れたら後ろをそろえる試算へ渡す。
 */
export function useTimelineDeps(deps: TimelineDepsDeps) {
  const {
    projectKey, links, mode, rowViews, canPlan, trialOpen, committing, scroller, labelW: LW, axisH: AH,
    result, onScroll, flushDeferred, setResult, toApiError, reloadNow, ticketOf, alignAfter, openDetail,
  } = deps

  // ── 依存線（5.15「依存線」。pb-332）──────────────────────────────

  /** ポインタを載せたバー（その依存線を濃く太くする） */
  const hoverSeq = ref<number | null>(null)

  /** 各バーの位置（本体の座標。y は行の上端からのバーの中ほど） */
  const barBoxes = computed(() => {
    const out = new Map<number, DepBox & { bar: Bar }>()
    let top = 0
    for (const rv of rowViews.value) {
      for (const v of rv.bars) {
        if (!v.bar.gone) out.set(v.bar.seq, { xs: v.x, xf: v.x + v.w, y: top + v.y + BAR_H / 2, bar: v.bar })
      }
      top += rv.row.height
    }
    return out
  })

  function depWhat(type: DepType): string {
    switch (type) {
      case 'FS':
        return uiText('隙間を空けない')
      case 'SS':
        return uiText('開始をそろえる')
      case 'FF':
        return uiText('終了をそろえる')
      case 'SF':
        return uiText('開始に終了をそろえる')
    }
  }


  const depLines = computed<DepLine[]>(() => {
    if (mode.value !== 'day') return []
    const boxes = barBoxes.value
    const out: DepLine[] = []
    for (const l of links.value) {
      if (!isDepType(l.link_type)) continue
      const a = boxes.get(l.source_seq)
      const b = boxes.get(l.target_seq)
      if (!a || !b) continue
      // 同じ行で接している FS は継ぎ目の ◆ で示す（rowViews の fs）
      if (l.link_type === 'FS' && a.bar.epic === b.bar.epic && a.bar.e !== null && b.bar.s !== null && b.bar.s - a.bar.e <= 0) continue
      const bad = depViolated(l, a.bar, b.bar)
      const lag = lagText(l.lag_days, l.lag_seconds)
      const tag = [bad ? '⚠' : '', l.link_type !== 'FS' ? l.link_type : '', lag].filter((w) => w !== '').join(' ')
      out.push({
        key: l.id,
        path: depPath(l.link_type, a, b),
        bad,
        hot: hoverSeq.value === l.source_seq || hoverSeq.value === l.target_seq,
        tag,
        tagW: tag.length * 6.2 + 6,
        title: uiText('{type}：{a} → {b}（{what}{lag}）', {
          type: l.link_type,
          a: a.bar.title,
          b: b.bar.title,
          what: depWhat(l.link_type),
          lag: lag ? ` ${lag}` : '',
        }),
      })
    }
    return out
  })

  // ── 依存を引く（5.15「依存を引く」。pb-332）────────────────────────


  const linkDrag = shallowRef<LinkDrag | null>(null)
  /** 依存を引いた後の click を、詳細を開く操作として扱わない */
  let suppressClick = false

  function canLinkFrom(v: DepBarView): boolean {
    return mode.value === 'day' && canPlan.value && !v.bar.gone && !trialOpen.value && !committing.value
  }

  /** 画面の座標を本体の座標（`X()` と同じ原点、y は行の上端から）にする */
  function toBody(clientX: number, clientY: number): { x: number; y: number } {
    const canvas = scroller.value?.querySelector('.tl-canvas')
    const r = canvas?.getBoundingClientRect()
    return r ? { x: clientX - r.left - LW, y: clientY - r.top - AH } : { x: 0, y: 0 }
  }

  /** 掴んだ端・指した端の座標 */
  function endPoint(seq: number, end: DepEnd): { x: number; y: number } | null {
    const b = barBoxes.value.get(seq)
    return b ? { x: end === 'S' ? b.xs : b.xf, y: b.y } : null
  }

  const linkDragView = computed(() => {
    const d = linkDrag.value
    if (!d) return null
    const from = endPoint(d.src, d.srcEnd)
    if (!from) return null
    const to = d.target !== null && d.reason === '' ? endPoint(d.target, d.targetEnd) : null
    const label = d.target === null ? '' : d.reason !== '' ? d.reason : `${d.type} ${projectKey.value}-${d.src} → ${projectKey.value}-${d.target}`
    return { from, to, x: d.x, y: d.y, label, ng: d.target !== null && d.reason !== '' }
  })

  function onBarDown(ev: PointerEvent, v: DepBarView): void {
    if (ev.button !== 0 || !canLinkFrom(v)) return
    const el = ev.currentTarget as HTMLElement
    const rect = el.getBoundingClientRect()
    const srcEnd = depEndAt(ev.clientX, rect.left, rect.right, { s: v.bar.s !== null, e: v.bar.e !== null })
    const x0 = ev.clientX
    const y0 = ev.clientY
    let started = false
    ev.preventDefault()
    el.setPointerCapture(ev.pointerId)
    const move = (m: PointerEvent) => {
      if (!started) {
        // 3px 未満はクリック（選んで詳細を開く）
        if (Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return
        started = true
        result.value = null
      }
      edgeScroll(m.clientX)
      const p = toBody(m.clientX, m.clientY)
      const hit = (document.elementFromPoint(m.clientX, m.clientY) as HTMLElement | null)?.closest<HTMLElement>('.bar[data-seq]')
      const tseq = hit ? Number(hit.dataset.seq) : Number.NaN
      const tbox = Number.isInteger(tseq) ? barBoxes.value.get(tseq) : undefined
      if (!hit || !tbox) {
        linkDrag.value = { src: v.bar.seq, srcEnd, x: p.x, y: p.y, target: null, targetEnd: 'S', type: depTypeOf(srcEnd, 'S'), reason: '' }
        return
      }
      const hr = hit.getBoundingClientRect()
      const targetEnd = depEndAt(m.clientX, hr.left, hr.right, { s: tbox.bar.s !== null, e: tbox.bar.e !== null })
      const type = depTypeOf(srcEnd, targetEnd)
      let reason = ''
      if (tseq === v.bar.seq) reason = uiText('自分自身には引けません')
      else if (links.value.some((l) => l.source_seq === v.bar.seq && l.target_seq === tseq && l.link_type === type)) reason = uiText('同じ依存がすでにあります')
      else if (depWouldCycle(links.value, v.bar.seq, tseq)) reason = uiText('依存が輪になるため引けません')
      linkDrag.value = { src: v.bar.seq, srcEnd, x: p.x, y: p.y, target: tseq, targetEnd, type, reason }
    }
    const end = (commit: boolean) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      const d = linkDrag.value
      linkDrag.value = null
      if (started) suppressClick = true
      flushDeferred()
      if (commit && d && d.target !== null && d.reason === '') void createDependency(d)
    }
    const up = () => end(true)
    const cancel = () => end(false)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
  }

  /** 本体の左右の端 32px に寄せると横へ送る（5.15「依存を引く」） */
  function edgeScroll(clientX: number): void {
    const el = scroller.value
    if (!el) return
    const r = el.getBoundingClientRect()
    if (clientX < r.left + LW + 32) el.scrollLeft -= 16
    else if (clientX > r.right - 32) el.scrollLeft += 16
    onScroll()
  }

  function onBarClick(v: DepBarView, e: MouseEvent): void {
    if (suppressClick) {
      suppressClick = false
      return
    }
    if (v.bar.gone || mode.value === 'step') return
    openDetail(v.bar.seq, e)
  }

  /** 作れたら、先行を動かさずに連鎖の試算を出す（そろえる。9.17.2） */
  async function createDependency(d: LinkDrag): Promise<void> {
    const label = `${d.type} ${projectKey.value}-${d.src} → ${projectKey.value}-${d.target}`
    try {
      await tlApi.createDependency(projectKey.value, d.src, d.target!, d.type)
    } catch (e) {
      setResult('error', toApiError(e).message)
      return
    }
    await reloadNow()
    const t = ticketOf(d.src)
    if (!t || t.start_at === null || t.due_at === null || trialOpen.value) {
      setResult('ok', uiText('依存を作りました（{value0}）', { value0: label }))
      return
    }
    await alignAfter(d.src, label)
  }

  return { hoverSeq, depLines, linkDrag, linkDragView, onBarDown, onBarClick }
}
