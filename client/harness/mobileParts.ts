/**
 * 試験用の頁（`client/mobile-parts.html`）の入口。製品の `main.ts` と同じく、ストア・i18n・`$ui`・
 * テーマを用意してから部品を載せる。**ルーターは使わない**（`useEditMode` が要るので、空のルーターを付ける）。
 */
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { i18n } from '../src/i18n'
import { uiText } from '../src/locales/ui'
import { useUiStore } from '../src/stores/ui'
import '../src/styles/tokens.css'
import '../src/styles/base.css'
import MobilePartsHarness from './MobilePartsHarness.vue'

const app = createApp(MobilePartsHarness)
app.config.globalProperties.$ui = uiText
app.use(createPinia())
app.use(i18n)
app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] }))
useUiStore().init()
app.mount('#app')
