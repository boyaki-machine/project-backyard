<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'

import MainMenuIcon from '../MainMenuIcon.vue'
import NotificationIcon from '../NotificationIcon.vue'
import UnreadCount from '../UnreadCount.vue'
import { useMobileProject } from '../../composables/useMobileMenu'
import { tabOf, tabPath, type MobileTab } from '../../lib/mobileNav'
import { uiText } from '../../locales/ui'
import { useNotificationStore } from '../../stores/notifications'

/**
 * 下部タブ（`GuiDesign.md` 2.7.3。スマホと iPad 縦）。`ホーム` `バックログ` `検索` `通知` `その他`。
 *
 * プロジェクトの要るタブ（ホーム・バックログ・検索）は、いま開いているか最後に開いたプロジェクトへ進む。
 * 1つも開いていなければプロジェクト一覧へ進む。未読の数は通知のタブに重ね、99+ で止める（5.16）。
 */
const route = useRoute()
const { t } = useI18n()
const notifications = useNotificationStore()
const { projectKey } = useMobileProject()

const current = computed(() => tabOf(route.path, route.query.from))

const tabs = computed<{ id: MobileTab; label: string }[]>(() => [
  { id: 'home', label: uiText('ホーム') },
  { id: 'backlog', label: t('menu.main.backlog') },
  { id: 'search', label: uiText('検索') },
  { id: 'notifications', label: t('menu.main.notifications') },
  { id: 'more', label: uiText('その他') },
])
</script>

<template>
  <nav class="tabbar" :aria-label="t('menu.main.label')" data-testid="mobile-tabbar">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.id"
      class="tab"
      :data-tab="tab.id"
      :to="tabPath(tab.id, projectKey)"
      :aria-current="current === tab.id ? 'page' : undefined"
    >
      <span class="icon" aria-hidden="true">
        <MainMenuIcon v-if="tab.id === 'home'" name="dashboard" />
        <MainMenuIcon v-else-if="tab.id === 'backlog'" name="backlog" />
        <MainMenuIcon v-else-if="tab.id === 'search'" name="search" />
        <NotificationIcon v-else-if="tab.id === 'notifications'" />
        <svg v-else viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
          <circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" />
        </svg>
        <UnreadCount v-if="tab.id === 'notifications'" class="count" :count="notifications.unread" narrow />
      </span>
      <span class="label">{{ tab.label }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.tabbar {
  display: grid;
  flex: none;
  grid-template-columns: repeat(5, 1fr);
  padding: 0 6px env(safe-area-inset-bottom);
  border-top: 1px solid var(--pb-line);
  background: color-mix(in oklch, var(--pb-bg) 82%, transparent);
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
}

.tab {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  min-height: 50px;
  padding: 6px 0 5px;
  color: var(--pb-text-muted);
  font-size: 10.5px;
  font-weight: 550;
  text-decoration: none;
}

.tab[aria-current='page'] {
  color: var(--pb-accent);
  font-weight: 700;
}

.icon {
  position: relative;
  display: grid;
  place-items: center;
  width: 48px;
  height: 30px;
  border-radius: 15px;
}

.tab[aria-current='page'] .icon {
  background: var(--pb-elevated);
}

.icon :deep(svg) {
  width: 22px;
  height: 22px;
}

.count {
  position: absolute;
  top: -2px;
  left: calc(50% + 6px);
}
</style>
