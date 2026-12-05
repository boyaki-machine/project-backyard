import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import type { RouteLocationNormalized } from 'vue-router'
import { useRouter } from 'vue-router'

/**
 * 書きかけのまま離れる前に確かめる（`GuiDesign.md` 5.10「書きかけのまま離れるとき」）。
 *
 * - 画面の中の移動（木・メニュー・ブラウザの戻る／進む）は `asking` を立てて、画面の確認ダイアログの答えを待つ
 * - 再読み込み・タブを閉じる・アドレス欄は `beforeunload`（文言はブラウザが決める）
 * - ログイン画面へ移るとき（ログアウト・セッション切れ）は確かめない
 *
 * **`onBeforeRouteLeave` を使わず、マウントしている間だけ `router.beforeEach` を足す。**
 * Docs は2本のルート（`/p/:key/docs` と `/p/:key/docs/:path`）が同じ部品を使い回すので、
 * 部品の中で登録したルートの守りは、マウントしたときのルートにしか付かない。
 */
export interface LeaveGuardOptions {
  /** 書きかけがあるか */
  dirty: () => boolean
  /** 保存の送信中なら、送り終えるまで待つ。判定はその後で行う */
  settle: () => Promise<unknown>
  /** 移っても離れたことにならない先か（同じ文書の URL など）。真なら確かめない */
  stays: (to: RouteLocationNormalized, from: RouteLocationNormalized) => boolean
}

export interface LeaveGuard {
  /** 画面の確認ダイアログを出しているか */
  asking: Ref<boolean>
  /** 確認ダイアログの答え。`true` で破棄して移る、`false` で編集を続ける */
  answer: (leave: boolean) => void
}

export function useLeaveGuard(opts: LeaveGuardOptions): LeaveGuard {
  const router = useRouter()
  const asking = ref(false)
  let pending: ((leave: boolean) => void) | null = null

  function answer(leave: boolean): void {
    asking.value = false
    const resolve = pending
    pending = null
    resolve?.(leave)
  }

  async function check(to: RouteLocationNormalized, from: RouteLocationNormalized): Promise<boolean> {
    if (to.path === '/login') return true
    if (opts.stays(to, from)) return true
    await opts.settle()
    if (!opts.dirty()) return true
    // 確かめている間に次の移動が来たら、前の問いは「編集を続ける」で閉じる（移動は1つずつ）
    answer(false)
    asking.value = true
    return new Promise<boolean>((resolve) => {
      pending = resolve
    })
  }

  function onBeforeUnload(e: BeforeUnloadEvent): void {
    if (!opts.dirty()) return
    e.preventDefault()
    // 古いブラウザは returnValue が要る（文言は使われない）
    e.returnValue = ''
  }

  let removeGuard: (() => void) | null = null
  onMounted(() => {
    removeGuard = router.beforeEach((to, from) => check(to, from))
    window.addEventListener('beforeunload', onBeforeUnload)
  })
  onBeforeUnmount(() => {
    removeGuard?.()
    window.removeEventListener('beforeunload', onBeforeUnload)
    answer(false)
  })

  return { asking, answer }
}
