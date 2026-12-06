<script setup lang="ts">
import { computed } from 'vue'
import { RouterView, useRoute } from 'vue-router'

import AppShell from './components/AppShell.vue'
import MobileShell from './components/mobile/MobileShell.vue'
import { useAuthStore } from './stores/auth'
import { useUiStore } from './stores/ui'

/**
 * ルート直下のコンポーネント。
 *
 * 認証済みの画面は AppShell（メインメニュー＋コンテンツペイン。GuiDesign.md 2.2）
 * で包む。**ログイン画面はメインメニューを表示しない**（5.1 のレイアウト例外）。
 * 未認証で見える画面（/login・ガードが弾いた先の /403 /404）も同様に素で描く。
 *
 * **タッチの端末（または表示モードで `モバイル` を選んだ端末）は MobileShell で包む**（2.7.1）。
 * 同じ SPA の中でシェルだけを差し替え、URL・ストア・API は共有する。
 */
const route = useRoute()
const auth = useAuthStore()
const ui = useUiStore()

const withShell = computed(() => auth.isAuthenticated && route.path !== '/login')
</script>

<template>
  <MobileShell v-if="withShell && ui.mobile" />
  <AppShell v-else-if="withShell" />
  <RouterView v-else />
</template>
