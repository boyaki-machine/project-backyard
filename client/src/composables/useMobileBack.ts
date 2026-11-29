import { onUnmounted, shallowRef, watchEffect } from 'vue'

/**
 * 上部バーの `‹ 戻る` と画面名を、画面の中の状態で差し替える（`GuiDesign.md` 2.7.3）。
 *
 * **URL を持たない画面の中の段**（プロジェクト設定の項目の画面。2.7.5）で使う。そこから戻る先は
 * 履歴でも親のルートでもなく、同じ画面の中のリストである。差し替えている間、上部バーはルートから
 * 求めた戻る先と画面名の代わりにこれを出す。**Android の端末の「戻る」は履歴を1つ戻すまま**（2.7.2）。
 */
export interface MobileBackOverride {
  /** `‹` の隣に出す、戻る先の画面名 */
  label: string
  /** 上部バーの中央に出す画面名 */
  title: string
  go: () => void
}

export const mobileBackOverride = shallowRef<MobileBackOverride | null>(null)

/**
 * `source` が値を返している間だけ差し替える。画面を離れたら外す（次の画面に残さない）。
 */
export function useMobileBack(source: () => MobileBackOverride | null): void {
  let mine: MobileBackOverride | null = null
  watchEffect(() => {
    const next = source()
    if (next === null) {
      if (mobileBackOverride.value === mine) mobileBackOverride.value = null
    } else {
      mobileBackOverride.value = next
    }
    mine = next
  })
  onUnmounted(() => {
    if (mine !== null && mobileBackOverride.value === mine) mobileBackOverride.value = null
  })
}
