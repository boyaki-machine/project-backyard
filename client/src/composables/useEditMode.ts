import { onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

/**
 * 編集モード（`GuiDesign.md` 2.7.4）。**ドラッグで編集する画面**（バックログの並べ替え・ガント）は、
 * 上部バーの `並べ替え` / `編集` を押してから動かし、`完了` で抜ける。
 *
 * 普段は掴みしろを出さず、指の動きはすべてスクロールに渡す。編集中だけ掴みしろ（`DragHandle`）が
 * 指を取る（`touch-action: none`）。**画面を移ったら抜ける**（編集中のまま別の画面へ持ち越さない）。
 *
 * 使い方：画面で `const edit = useEditMode()` とし、上部バーに `<EditModeButton v-model="edit.editing.value" />`、
 * 行に `<DragHandle v-if="edit.editing.value" />` を置く。
 */
export function useEditMode() {
  const editing = ref(false)
  const route = useRoute()

  function enter() {
    editing.value = true
  }

  function exit() {
    editing.value = false
  }

  function toggle() {
    editing.value = !editing.value
  }

  const stop = watch(
    () => route.path,
    () => exit(),
  )
  onBeforeUnmount(stop)

  return { editing, enter, exit, toggle }
}
