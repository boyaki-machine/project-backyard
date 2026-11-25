<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'

import Avatar from '../Avatar.vue'
import MainMenuIcon from '../MainMenuIcon.vue'
import NotificationIcon from '../NotificationIcon.vue'
import UnreadCount from '../UnreadCount.vue'
import MobileMenuIcon from './MobileMenuIcon.vue'
import MobileProjectChip from './MobileProjectChip.vue'
import { useMobileMenu, useMobileProject, type MobileMenuItem } from '../../composables/useMobileMenu'
import { isTicketDetail, parentPath } from '../../lib/mobileNav'
import { useAuthStore } from '../../stores/auth'
import { useNotificationStore } from '../../stores/notifications'

/**
 * iPad 横のレール（`GuiDesign.md` 2.7.3。幅 236px）。**並びは 4.1 と同じ**で、先頭にプロジェクトの切替、
 * 最下部にプロジェクト一覧と自分の設定。下部タブは出さない。
 */
const route = useRoute()
const { t } = useI18n()
const auth = useAuthStore()
const notifications = useNotificationStore()
const { projectKey } = useMobileProject()
const { projectItems, adminItems } = useMobileMenu(projectKey)

/** チケット詳細は、開いた一覧の項目を選ばれた状態にする */
const here = computed(() => (isTicketDetail(route.path) ? (parentPath(route) ?? route.path) : route.path))

function active(item: Pick<MobileMenuItem, 'id' | 'to'>): boolean {
  // ダッシュボード（/p/:key）は他の項目の前置きなので、完全一致だけ
  if (item.id === 'dashboard') return here.value === item.to
  return here.value === item.to || here.value.startsWith(`${item.to}/`)
}
</script>

<template>
  <nav class="rail" :aria-label="t('menu.main.label')" data-testid="mobile-rail">
    <MobileProjectChip block class="chip" />

    <RouterLink class="ri" to="/notifications" :aria-current="active({ id: 'n', to: '/notifications' }) ? 'page' : undefined">
      <span class="icon" aria-hidden="true"><NotificationIcon /></span>
      <span class="label">{{ t('menu.main.notifications') }}</span>
      <UnreadCount :count="notifications.unread" />
    </RouterLink>

    <RouterLink
      v-for="item in projectItems"
      :key="item.id"
      class="ri"
      :to="item.to"
      :aria-current="active(item) ? 'page' : undefined"
    >
      <span class="icon" aria-hidden="true"><MobileMenuIcon :icon="item.icon" /></span>
      <span class="label">{{ item.label }}</span>
    </RouterLink>

    <template v-if="adminItems.length > 0">
      <p class="sec">{{ t('menu.main.administration') }}</p>
      <RouterLink
        v-for="item in adminItems"
        :key="item.id"
        class="ri"
        :to="item.to"
        :aria-current="active(item) ? 'page' : undefined"
      >
        <span class="icon" aria-hidden="true"><MobileMenuIcon :icon="item.icon" /></span>
        <span class="label">{{ item.label }}</span>
      </RouterLink>
    </template>

    <div class="grow"></div>

    <RouterLink class="ri" to="/projects" :aria-current="active({ id: 'p', to: '/projects' }) ? 'page' : undefined">
      <span class="icon" aria-hidden="true"><MainMenuIcon name="projects" /></span>
      <span class="label">{{ t('menu.main.projects') }}</span>
    </RouterLink>
    <RouterLink class="ri" to="/more" :aria-current="active({ id: 'm', to: '/more' }) || here.startsWith('/me') ? 'page' : undefined">
      <span class="icon" aria-hidden="true"><Avatar :name="auth.actor?.display_name ?? ''" kind="user" :url="auth.actor?.avatar_url" :size="22" /></span>
      <span class="label">{{ auth.actor?.display_name }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.rail {
  display: flex;
  flex: 0 0 236px;
  flex-direction: column;
  width: 236px;
  overflow-y: auto;
  padding: calc(8px + env(safe-area-inset-top)) 10px calc(10px + env(safe-area-inset-bottom)) calc(10px + env(safe-area-inset-left));
  border-right: 1px solid var(--pb-line);
  background: var(--pb-surface);
}

.chip {
  margin: 4px 0 10px;
}

.ri {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 0 10px;
  border-radius: 10px;
  color: var(--pb-text);
  font-size: 15px;
  text-decoration: none;
}

.ri[aria-current='page'] {
  background: var(--pb-active);
  font-weight: 650;
}

.icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  color: var(--pb-text-muted);
}

.icon :deep(svg) {
  width: 20px;
  height: 20px;
}

.label {
  flex: 1;
  overflow: hidden;
  min-width: 0;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sec {
  margin: 14px 10px 4px;
  color: var(--pb-text-muted);
  font-size: 11.5px;
  letter-spacing: 0.06em;
}

.grow {
  flex: 1;
}
</style>
