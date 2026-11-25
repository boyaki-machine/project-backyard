<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import PendingConfirmBar from '../PendingConfirmBar.vue'
import MobileRail from './MobileRail.vue'
import MobileTabBar from './MobileTabBar.vue'
import MobileTopBar from './MobileTopBar.vue'
import { isTabRoot, isTicketDetail, isWideView, screenTitle } from '../../lib/mobileNav'
import { useNotificationStore } from '../../stores/notifications'
import { usePendingStore } from '../../stores/pending'
import { useUiStore } from '../../stores/ui'

/**
 * モバイル表示のシェル（`GuiDesign.md` 2.7.3）。`AppShell` の隣に置き、`App.vue` が切り替える。
 *
 * | 端末 | 構成 |
 * |---|---|
 * | スマホ・iPad 縦 | 上部バー＋画面＋下部タブ5つ |
 * | iPad 横 | 左のレール（236px）＋上部バー＋画面（一覧と詳細の並べ方は各画面が持つ） |
 *
 * **URL・権限・API・ストアは PC と共有する**（2.7.1）。差し替えるのはシェルと画面の部品だけで、
 * モバイル用の部品が無い画面は PC の部品をそのまま出す。
 *
 * **Android の端末の「戻る」は、ブラウザの履歴＝ルーターの履歴を1つ戻す**（2.7.2）。
 * 画面の遷移をすべてルーターに載せているので、ここで横取りしない。
 */
const ui = useUiStore()
const route = useRoute()
const pendingStore = usePendingStore()
const notificationStore = useNotificationStore()

const layout = computed(() => ui.mobileLayout)
const phoneLandscape = computed(() => layout.value === 'phone' && ui.landscape)

/**
 * 下部タブを隠す画面（2.7.3）：チケット詳細（コメント欄を下に固定する）と、
 * スマホを横にしたガント・タイムライン（高さを空ける）。iPad 横はレールなので、そもそも出さない。
 */
const showTabs = computed(() => {
  if (layout.value === 'tablet-landscape') return false
  if (isTicketDetail(route.path)) return false
  if (phoneLandscape.value && isWideView(route.path)) return false
  return true
})

/** 大見出し（30px）。タブの先頭の画面だけに出す。スマホの横持ちは高さが無いので出さない */
const showLarge = computed(() => isTabRoot(route.path) && !phoneLandscape.value && screenTitle(route.path) !== '')

/** スクロールで大見出しが畳まれたか。畳まれたら画面名を上部バーの中央へ移す（原則1） */
const collapsed = ref(false)
const LARGE_COLLAPSE_PX = 24

/**
 * **どの要素がスクロールしても拾う**（捕捉の段で受ける。`scroll` は泡立たない）。
 * PC の部品をそのまま出す画面は、自分の中にスクロールの枠を持つため。
 */
function onScroll(e: Event) {
  const el = e.target
  if (!(el instanceof HTMLElement)) return
  collapsed.value = el.scrollTop > LARGE_COLLAPSE_PX
}

watch(
  () => route.path,
  () => {
    collapsed.value = false
  },
)

onMounted(() => {
  pendingStore.start()
  notificationStore.start()
})
onUnmounted(() => {
  pendingStore.stop()
  notificationStore.stop()
})
</script>

<template>
  <div class="m-shell" :class="[layout, { 'phone-land': phoneLandscape }]" data-testid="mobile-shell" :data-layout="layout">
    <MobileRail v-if="layout === 'tablet-landscape'" />
    <div class="m-main">
      <MobileTopBar :title-shown="!showLarge || collapsed" :with-project-chip="layout !== 'tablet-landscape'" />
      <main class="m-content" :class="{ 'with-bar': pendingStore.pending }" @scroll.capture.passive="onScroll">
        <h1 v-if="showLarge" class="m-large" :class="{ collapsed }" data-testid="mobile-large-title">{{ screenTitle(route.path) }}</h1>
        <div class="m-page">
          <RouterView />
        </div>
      </main>
      <MobileTabBar v-if="showTabs" />
    </div>
    <PendingConfirmBar />
  </div>
</template>

<style scoped>
.m-shell {
  display: flex;
  height: 100%;
  padding-right: env(safe-area-inset-right);
  background: var(--pb-bg);
  /* 本文 15px（2.7.4）。PC の 14px より1段大きくする */
  font-size: 15px;
}

/* レールが無いときは、左のセーフエリア（横持ちのカメラ）も避ける */
.m-shell:not(.tablet-landscape) {
  padding-left: env(safe-area-inset-left);
}

.m-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  height: 100%;
}

.m-content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.m-content.with-bar {
  padding-bottom: 6rem;
}

.m-large {
  flex: none;
  margin: 2px 16px 10px;
  font-size: 30px;
  font-weight: 760;
  letter-spacing: -0.01em;
  line-height: 1.2;
  transition: opacity 0.15s;
}

.m-large.collapsed {
  opacity: 0;
}

/* PC の部品は高さ 100% で自分のスクロール枠を持つので、画面の高さを渡す */
.m-page {
  flex: 1 0 100%;
  min-height: 0;
}

@media (prefers-reduced-motion: reduce) {
  .m-large {
    transition: none;
  }
}

/* 入力欄は 16px（iOS は 16px 未満の入力欄に触れると画面を拡大する。2.7.4） */
.m-shell :deep(input:not([type='checkbox'], [type='radio'], [type='range'])),
.m-shell :deep(select),
.m-shell :deep(textarea) {
  font-size: 16px;
}
</style>
