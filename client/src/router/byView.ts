import { defineAsyncComponent, defineComponent, h } from 'vue'
import type { Component } from 'vue'

import { useUiStore } from '../stores/ui'

/**
 * 1つのルートに PC とモバイル表示の画面を並べる（`GuiDesign.md` 2.7.1「差し替えるもの」）。
 *
 * **URL・権限（`meta.permission`）・ルートの props は PC と共有する。** 出し分けるのは画面の部品だけで、
 * ルートの props と属性はそのまま渡す。モバイルの部品は使うときに読み込む（PC の利用者に配らない）。
 *
 * チケットを見る視点（バックログ・検索）は入れ物の `TicketViewsPage` が出し分けるので、これを使わない。
 */
export function byView(pc: Component, mobile: () => Promise<{ default: Component }>): Component {
  const Mobile = defineAsyncComponent(mobile)
  return defineComponent({
    name: 'ByView',
    inheritAttrs: false,
    setup(_, { attrs }) {
      const ui = useUiStore()
      return () => h(ui.mobile ? Mobile : pc, attrs)
    },
  })
}
