import { nextTick, onBeforeUnmount, onMounted, watch } from 'vue'
import type { Router } from 'vue-router'
import { useRouter } from 'vue-router'

/**
 * 戻る・進むで一覧へ戻ったときのスクロール位置（`GuiDesign.md` 3.3）。
 *
 * - **手がかりは履歴の項目ごとに控えた、一覧の入れ物の `scrollTop`** である。ルータの `savedPosition` は
 *   ページ全体の位置しか持たず、バックログは一覧の入れ物（ページ本体）の中を送るので使えない
 * - **戻すのはブラウザの戻る／進む（popstate）で来たときだけ。** メニュー・リンク・アドレス欄・再読み込みは先頭から
 * - **控えはこのタブのメモリだけに持つ**（再読み込みで消えてよい）
 * - **戻すのは最初の一覧を描き終えてから。** 届かなければブラウザが届く一番下で止める
 */

/** 履歴の項目 → 控えた位置。キーは `history.state.position` と path（クエリは同じ項目の中で replace されるので含めない） */
const saved = new Map<string, number>()

/** いま表示している履歴の項目のキー。移り終えるたびに更新する（popstate の最中は `history.state` が行き先を指すため） */
let currentKey = ''
/** 次の移動が popstate から始まったか */
let pendingPop = false
/** 最後に移り終えた移動が popstate から来たか */
let arrivedByPop = false

function keyOf(path: string): string {
  const state = window.history.state as { position?: unknown } | null
  return `${typeof state?.position === 'number' ? state.position : '?'}:${path}`
}

/**
 * 最後に移り終えた移動が、ブラウザの戻る／進む（popstate）から来たか。
 * **`router.afterEach` の中で読むなら、`installListScroll` より後に足した afterEach から読む**（先に足したものは前の移動の値を読む）
 */
export function arrivedByHistory(): boolean {
  return arrivedByPop
}

/** ルータに1回だけ組み込む（`router/index.ts`） */
export function installListScroll(router: Router): void {
  router.options.history.listen(() => {
    pendingPop = true
  })
  router.afterEach((to, _from, failure) => {
    if (failure) {
      pendingPop = false
      return
    }
    arrivedByPop = pendingPop
    pendingPop = false
    currentKey = keyOf(to.path)
  })
  void router.isReady().then(() => {
    currentKey = keyOf(router.currentRoute.value.path)
  })
}

export interface ListScrollOptions {
  /** 一覧を縦に送る入れ物 */
  el: () => HTMLElement | null
  /** 一覧の取得を描ける状態になったか（最初の取得が終わった） */
  ready: () => boolean
}

/**
 * 一覧の画面から呼ぶ。マウントしている間、離れる前にいまの項目の位置を控え、
 * 戻る／進むで控えのある項目へ来たら（マウントしたときと、同じ画面のまま項目が替わったときの両方）位置を戻す。
 */
export function useListScrollRestore(opts: ListScrollOptions): void {
  const router = useRouter()
  let stopReady: (() => void) | null = null

  function restoreWhenReady(): void {
    stopReady?.()
    if (!arrivedByPop) return
    const top = saved.get(currentKey)
    if (top === undefined) return
    stopReady = watch(
      opts.ready,
      async (ok) => {
        if (!ok) return
        stopReady?.()
        stopReady = null
        await nextTick()
        const el = opts.el()
        if (el) el.scrollTop = top
      },
      { immediate: true },
    )
  }

  let removeBefore: (() => void) | null = null
  let removeAfter: (() => void) | null = null
  onMounted(() => {
    removeBefore = router.beforeEach(() => {
      const el = opts.el()
      if (el) saved.set(currentKey, el.scrollTop)
    })
    removeAfter = router.afterEach((_to, _from, failure) => {
      if (!failure) restoreWhenReady()
    })
    restoreWhenReady()
  })
  onBeforeUnmount(() => {
    removeBefore?.()
    removeAfter?.()
    stopReady?.()
  })
}
