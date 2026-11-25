import { computed, ref, watch, type Component, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'

import { readViewEnabled } from '../api/projects'
import { uiText } from '../locales/ui'
import { viewPlugins } from '../plugins/registry'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'

/**
 * モバイル表示のメニュー項目（`GuiDesign.md` 2.7.3）。iPad 横のレールと「その他」の画面が使う。
 *
 * **出し分けは PC のメインメニュー（`SideMenu.vue`）と同じ規則**（4.3）——権限の無い項目は出さない。
 * プロジェクト領域は `project.view`、各項目はルートの必要権限（`routes.ts` の `meta.permission`）で決める。
 */

export type MenuIconName =
  | 'projects' | 'dashboard' | 'backlog' | 'gantt' | 'clock' | 'search' | 'insights'
  | 'docs' | 'project-settings' | 'accounts' | 'audit' | 'app-settings'

export interface MobileMenuItem {
  id: string
  to: string
  label: string
  /** `MainMenuIcon` の名前か、プラグインのアイコン（文字か部品） */
  icon: MenuIconName | { plugin: string | Component }
}

/**
 * 最後に開いたプロジェクト。通知・その他などプロジェクトの外の画面で、タブの先と切替に使う。
 * **端末に保存する**（`pb.last_project`）——ホーム画面から開き直すたびに、プロジェクトを選び直させない。
 */
const LAST_PROJECT_KEY = 'pb.last_project'
const lastProjectKey = ref<string | null>(localStorage.getItem(LAST_PROJECT_KEY))

function rememberProject(key: string) {
  lastProjectKey.value = key
  localStorage.setItem(LAST_PROJECT_KEY, key)
}

/**
 * いま使うプロジェクト。URL の `:key` があればそれ、無ければ最後に開いたもの。
 * **到達できなくなったプロジェクト（外された・消された）は使わない。**
 */
export function useMobileProject() {
  const route = useRoute()
  const auth = useAuthStore()

  const routeKey = computed(() => {
    const key = route.params.key
    return typeof key === 'string' && key !== '' ? key : null
  })

  watch(
    routeKey,
    (key) => {
      if (key !== null) rememberProject(key)
    },
    { immediate: true },
  )

  const projectKey = computed(() => {
    const key = routeKey.value ?? lastProjectKey.value
    if (key === null || !auth.canInProject(key, 'project.view')) return null
    return key
  })

  /** プロジェクトの外の画面で切り替えたときは、画面を移らずに使う先だけを変える */
  function remember(key: string) {
    rememberProject(key)
  }

  return { projectKey, routeKey, remember }
}

export function useMobileMenu(projectKey: Ref<string | null>) {
  const auth = useAuthStore()
  const projectStore = useProjectStore()
  const { t } = useI18n()

  // ビューの表示設定（`settings.views`。4.3・5.9.1）。SideMenu と同じく、ここで自分で取る
  watch(
    projectKey,
    (key) => {
      if (key !== null && auth.canInProject(key, 'project.view')) void projectStore.loadViewSettings(key)
    },
    { immediate: true },
  )

  const viewSettings = computed(() => (projectKey.value === null ? undefined : projectStore.viewSettingsOf(projectKey.value)))

  function can(permission: string): boolean {
    return projectKey.value !== null && auth.canInProject(projectKey.value, permission)
  }

  /** 4.1 の並び（ダッシュボード → 視点 → 進捗分析 → Docs → 設定）。エージェント連携は設定の次 */
  const projectItems = computed<MobileMenuItem[]>(() => {
    const key = projectKey.value
    if (key === null || !can('project.view')) return []
    const base = `/p/${key}`
    const items: (MobileMenuItem | null)[] = [
      { id: 'dashboard', to: base, label: t('menu.main.dashboard'), icon: 'dashboard' },
      can('ticket.view') ? { id: 'backlog', to: `${base}/backlog`, label: t('menu.main.backlog'), icon: 'backlog' } : null,
      readViewEnabled(viewSettings.value, 'gantt', true) && can('ticket.view') && can('plan.view')
        ? { id: 'gantt', to: `${base}/gantt`, label: t('menu.main.gantt'), icon: 'gantt' }
        : null,
      ...viewPlugins
        .filter((p) => readViewEnabled(viewSettings.value, p.menu.settingKey, p.menu.defaultVisible))
        .filter(() => can('ticket.view'))
        .filter((p) => can(p.route.permission))
        .map((p) => ({ id: p.id, to: `${base}/${p.route.segment}`, label: uiText(p.menu.label), icon: { plugin: p.menu.icon } })),
      can('ticket.view') ? { id: 'search', to: `${base}/search`, label: t('menu.main.search'), icon: 'search' } : null,
      can('analytics.view') ? { id: 'insights', to: `${base}/insights`, label: t('menu.main.insights'), icon: 'insights' } : null,
      can('doc.view') ? { id: 'docs', to: `${base}/docs`, label: t('menu.main.docs'), icon: 'docs' } : null,
      ['project.edit', 'project.planning.manage', 'project.membership.manage', 'role.manage'].some(can)
        ? { id: 'settings', to: `${base}/settings`, label: t('menu.main.projectSettings'), icon: 'project-settings' }
        : null,
      can('agent.setup') ? { id: 'agents', to: `${base}/settings/agents`, label: uiText('エージェント連携'), icon: 'project-settings' } : null,
    ]
    return items.filter((i): i is MobileMenuItem => i !== null)
  })

  /** 管理（4.3）。オペレータには見出しごと出さない */
  const adminItems = computed<MobileMenuItem[]>(() => {
    const items: (MobileMenuItem | null)[] = [
      auth.can('user.manage') ? { id: 'accounts', to: '/admin/users', label: t('menu.main.accounts'), icon: 'accounts' } : null,
      auth.can('auditlog.view') ? { id: 'audit', to: '/admin/audit', label: t('menu.main.auditLog'), icon: 'audit' } : null,
      auth.can('system.settings') || auth.can('system.backup')
        ? { id: 'app-settings', to: '/admin/settings', label: t('menu.main.appSettings'), icon: 'app-settings' }
        : null,
    ]
    return items.filter((i): i is MobileMenuItem => i !== null)
  })

  return { projectItems, adminItems }
}
