<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'

import MainMenuIcon from './MainMenuIcon.vue'
import ProjectSwitcher from './ProjectSwitcher.vue'
import SideMenuToggle from './SideMenuToggle.vue'
import UserMenu from './UserMenu.vue'
import NotificationIcon from './NotificationIcon.vue'
import UnreadCount from './UnreadCount.vue'
import { useNotificationStore } from '../stores/notifications'
import { readViewEnabled } from '../api/projects'
import { uiText } from '../locales/ui'
import { viewPlugins } from '../plugins/registry'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'
import { useUiStore } from '../stores/ui'

/**
 * メインメニュー（GuiDesign.md 2.2 / 4章）。
 *
 * 上から ブランド行／グローバル／プロジェクト／管理／（余白）／ユーザー行。
 * 旧ヘッダの機能は最上行（ロゴ→ホーム）と最下行（ユーザーメニュー）が引き受ける（2.2）。
 *
 * 出し分けは 4.3 の表に従う。**オペレータには「管理」セクションの見出しごと
 * 表示しない**（押せないメニューによる混乱を避ける）。
 *
 * 未実装の項目（カンバン）は表示しない。構想の画面（承認キュー・認証プロバイダなど）はルートも無い（10章）。
 * （4.1）。**アプリケーション設定は実装済みなので出す。**
 * **チケットを見る視点は5つあるが（4.1.1）、実装済みなのはバックログ・
 * ガント（5.14）・チケット検索（5.13）**である。
 *
 * **Docs は手順22b で出した**（4.3 の表。必要権限は `doc.view`）。**`doc.view` は
 * `project_viewer` まで全ロールが持つ**ので、プロジェクトに到達できる人には
 * 常に見える——出し分けが効くのは項目ではなく画面の中のボタンである
 * （`DbDesign.md` 8.1.4、`GuiDesign.md` 5.10）。
 *
 * チケットの未完了件数バッジ（4.1 の `[12]`）は出していない。供給は
 * `GET /tickets?assignee=me&open=true&per_page=1` で可能だが、メニューは
 * 全画面に出るのでプロジェクトを開くたびに1往復増える。**軽い供給源
 * （手順19 の `stats`）が入ってから足す**。
 */
const auth = useAuthStore()
const ui = useUiStore()
const notifications = useNotificationStore()
const projectStore = useProjectStore()
const route = useRoute()
const { t } = useI18n()

/** 選択中のプロジェクト。URL の :key から決まる（3.2 の /p/:key/...） */
const projectKey = computed(() => {
  const key = route.params.key
  return typeof key === 'string' && key !== '' ? key : null
})

/** プロジェクト領域全体：プロジェクト選択中、かつ project.view（4.3） */
const showProject = computed(
  () => projectKey.value !== null && auth.canInProject(projectKey.value, 'project.view'),
)

/**
 * ビューの表示設定（`settings.views`。4.3・5.9.1）。**メニューが `:key` の変化で自分で取る**
 * （7.1）——各画面の `current` は離れるときに捨てられるので、別の欄に保つ。
 */
watch(
  projectKey,
  (key) => {
    if (key !== null && auth.canInProject(key, 'project.view')) void projectStore.loadViewSettings(key)
  },
  { immediate: true },
)
const viewSettings = computed(() => (projectKey.value === null ? undefined : projectStore.viewSettingsOf(projectKey.value)))

/** ガント：`views.gantt` が `false` でなければ出す（既定は出す） */
const showGantt = computed(() => readViewEnabled(viewSettings.value, 'gantt', true))

/** プラグインのビュー（登録表）。`views.<key>` で出す（既定は登録表が決める） */
const pluginItems = computed(() =>
  viewPlugins
    .filter((p) => readViewEnabled(viewSettings.value, p.menu.settingKey, p.menu.defaultVisible))
    .map((p) => ({ id: p.id, segment: p.route.segment, permission: p.route.permission, icon: p.menu.icon, label: uiText(p.menu.label) })),
)

/** アプリケーション設定：system.settings か、書き出しだけの system.backup（4.3、5.12） */
const showAppSettings = computed(() => auth.can('system.settings') || auth.can('system.backup'))

/** 管理セクション：管理の項目のいずれかを出す場合に見出しごと（4.3） */
const showAdmin = computed(
  () => auth.can('user.manage') || auth.can('auditlog.view') || showAppSettings.value,
)
</script>

<template>
  <nav
    class="menu"
    :class="{ collapsed: !ui.narrow && ui.menuCollapsed }"
    :aria-label="t('menu.main.label')"
  >
    <div class="brand">
      <SideMenuToggle />
      <RouterLink v-if="ui.narrow || !ui.menuCollapsed" class="brand-name" to="/projects">
        Project Backyard
      </RouterLink>
    </div>

    <div class="sections">
      <!-- 通知（GuiDesign.md 5.16）。**グローバルの先頭**に置き、どの画面からも1回で開く。
           未読数は行の右端、折りたたみではアイコンの右上に重ねる（2.3） -->
      <RouterLink
        class="item"
        to="/notifications"
        :title="t('menu.main.notifications')"
        :aria-label="notifications.unread > 0
          ? t('menu.main.notificationsUnread', { count: notifications.unread })
          : t('menu.main.notifications')"
      >
        <span class="icon" aria-hidden="true">
          <span class="icon-box">
            <NotificationIcon />
            <UnreadCount v-if="!ui.narrow && ui.menuCollapsed" :count="notifications.unread" narrow overlay />
          </span>
        </span>
        <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.notifications') }}</span>
        <UnreadCount v-if="ui.narrow || !ui.menuCollapsed" class="count" :count="notifications.unread" />
      </RouterLink>
      <RouterLink
        class="item"
        to="/projects"
        :title="t('menu.main.projects')"
        :aria-label="t('menu.main.projects')"
      >
        <span class="icon" aria-hidden="true"><MainMenuIcon name="projects" /></span>
        <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.projects') }}</span>
      </RouterLink>

      <template v-if="showProject && projectKey">
        <ProjectSwitcher v-if="ui.narrow || !ui.menuCollapsed" :current-key="projectKey" />
        <div v-else class="rail-sep" aria-hidden="true"></div>

        <RouterLink
          class="item"
          :to="`/p/${projectKey}`"
          :title="t('menu.main.dashboard')"
          :aria-label="t('menu.main.dashboard')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="dashboard" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.dashboard') }}</span>
        </RouterLink>
        <RouterLink
          v-if="auth.canInProject(projectKey, 'ticket.view')"
          class="item"
          :to="`/p/${projectKey}/backlog`"
          :title="t('menu.main.backlog')"
          :aria-label="t('menu.main.backlog')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="backlog" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.backlog') }}</span>
        </RouterLink>
        <!-- ガント（4.1 / 5.14）。**バックログの次に置く**——4.1 の図は間にカンバンを
             挟むが、まだ出していない。必要権限は `ticket.view` と `plan.view`（4.3、Design.md 6.4.6） -->
        <RouterLink
          v-if="showGantt && auth.canInProject(projectKey, 'ticket.view') && auth.canInProject(projectKey, 'plan.view')"
          class="item"
          :to="`/p/${projectKey}/gantt`"
          :title="t('menu.main.gantt')"
          :aria-label="t('menu.main.gantt')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="gantt" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.gantt') }}</span>
        </RouterLink>
        <!-- プラグインのビュー（登録表。5.15「プラグインの境界」）。ガントの次に置く。
             出すかはプロジェクトの `settings.views` で決まる（4.3） -->
        <template v-for="p in pluginItems" :key="p.id">
          <RouterLink
            v-if="auth.canInProject(projectKey, 'ticket.view') && auth.canInProject(projectKey, p.permission)"
            class="item"
            :to="`/p/${projectKey}/${p.segment}`"
            :title="p.label"
            :aria-label="p.label"
          >
            <span class="icon" aria-hidden="true">
              <template v-if="typeof p.icon === 'string'">{{ p.icon }}</template>
              <component :is="p.icon" v-else />
            </span>
            <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ p.label }}</span>
          </RouterLink>
        </template>
        <!-- チケット検索（4.1 / 5.13）。必要権限は同じ `ticket.view`（4.3） -->
        <RouterLink
          v-if="auth.canInProject(projectKey, 'ticket.view')"
          class="item"
          :to="`/p/${projectKey}/search`"
          :title="t('menu.main.search')"
          :aria-label="t('menu.main.search')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="search" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.search') }}</span>
        </RouterLink>
        <!-- 進捗分析（4.3）。集計だけを読む画面なので `analytics.view`（Design.md 6.4.6） -->
        <RouterLink
          v-if="auth.canInProject(projectKey, 'analytics.view')"
          class="item"
          :to="`/p/${projectKey}/insights`"
          :title="t('menu.main.insights')"
          :aria-label="t('menu.main.insights')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="insights" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.insights') }}</span>
        </RouterLink>
        <!-- Docs（4.3 の表。手順22b）。**プロジェクト設定より上に置く**——
             4.1 の並びが「視点 → Docs → 設定」で、設定は最後に来る -->
        <RouterLink
          v-if="auth.canInProject(projectKey, 'doc.view')"
          class="item"
          :to="`/p/${projectKey}/docs`"
          :title="t('menu.main.docs')"
          :aria-label="t('menu.main.docs')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="docs" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.docs') }}</span>
        </RouterLink>
        <RouterLink
          v-if="['project.edit', 'project.planning.manage', 'project.membership.manage', 'role.manage'].some((p) => auth.canInProject(projectKey!, p))"
          class="item"
          :to="`/p/${projectKey}/settings`"
          :title="t('menu.main.projectSettings')"
          :aria-label="t('menu.main.projectSettings')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="project-settings" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.projectSettings') }}</span>
        </RouterLink>
      </template>

      <template v-if="showAdmin">
        <p v-if="ui.narrow || !ui.menuCollapsed" class="section">─── {{ t('menu.main.administration') }} ────────</p>
        <div v-else class="rail-sep" aria-hidden="true"></div>

        <RouterLink
          v-if="auth.can('user.manage')"
          class="item"
          to="/admin/users"
          :title="t('menu.main.accounts')"
          :aria-label="t('menu.main.accounts')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="accounts" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.accounts') }}</span>
        </RouterLink>
        <RouterLink
          v-if="auth.can('auditlog.view')"
          class="item"
          to="/admin/audit"
          :title="t('menu.main.auditLog')"
          :aria-label="t('menu.main.auditLog')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="audit" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.auditLog') }}</span>
        </RouterLink>
        <RouterLink
          v-if="showAppSettings"
          class="item"
          to="/admin/settings"
          :title="t('menu.main.appSettings')"
          :aria-label="t('menu.main.appSettings')"
        >
          <span class="icon" aria-hidden="true"><MainMenuIcon name="app-settings" /></span>
          <span v-if="ui.narrow || !ui.menuCollapsed" class="label">{{ t('menu.main.appSettings') }}</span>
        </RouterLink>
      </template>
    </div>

    <UserMenu />
  </nav>
</template>

<style scoped>
.menu {
  display: flex;
  flex-direction: column;
  width: var(--pb-menu-w);
  height: 100%;
  border-right: 1px solid var(--pb-line);
  background: var(--pb-surface);
}

.menu.collapsed {
  width: var(--pb-menu-w-collapsed);
}

.brand {
  display: flex;
  flex: none;
  align-items: center;
  height: var(--pb-pageheader-h);
  border-bottom: 1px solid var(--pb-line);
}

.brand-name {
  overflow: hidden;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sections {
  flex: 1;
  /* 折りたたみ時（56px）に横スクロールバーが出ないよう、横方向は切る */
  overflow-x: hidden;
  overflow-y: auto;
  padding: var(--pb-space-2) 0;
}

.item {
  display: flex;
  align-items: center;
  height: var(--pb-row-h);
  color: var(--pb-text);
}

.item:hover {
  background: var(--pb-hover);
}

/* 現在地（vue-router が付ける） */
.item.router-link-active {
  background: var(--pb-active);
  font-weight: 600;
}

.icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: var(--pb-menu-w-collapsed);
  color: var(--pb-text-muted);
}

.icon-box {
  position: relative;
  display: inline-flex;
}

.count {
  margin-right: var(--pb-space-3);
}

.label {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.section {
  padding: var(--pb-space-3) var(--pb-space-3) var(--pb-space-1);
  overflow: hidden;
  color: var(--pb-text-muted);
  font-size: 13px;
  white-space: nowrap;
}

/* 折りたたみ時は見出しの文字を出せないので、区切り線だけを残す */
.rail-sep {
  margin: var(--pb-space-2) var(--pb-space-2);
  border-top: 1px solid var(--pb-line);
}
</style>
