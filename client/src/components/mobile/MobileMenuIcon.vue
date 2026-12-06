<script setup lang="ts">
import MainMenuIcon from '../MainMenuIcon.vue'
import type { MobileMenuItem } from '../../composables/useMobileMenu'

/** モバイル表示のメニュー項目のアイコン。本体の項目は `MainMenuIcon`、プラグインは登録表のアイコン */
defineProps<{ icon: MobileMenuItem['icon'] }>()
</script>

<template>
  <MainMenuIcon v-if="typeof icon === 'string'" :name="icon" />
  <template v-else-if="typeof icon.plugin === 'string'">{{ icon.plugin }}</template>
  <component :is="icon.plugin" v-else />
</template>
