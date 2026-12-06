/**
 * モバイル表示の画面の並び（`GuiDesign.md` 2.7.3）。
 *
 * **URL は PC と共有する**（2.7.1）。どのタブが選ばれているか・画面名・戻り先は、
 * ここでパスから決める。シェル（上部バー・下部タブ・レール）はこの規則だけを見る。
 */
import type { RouteLocationNormalizedLoaded } from 'vue-router'

import { i18n } from '../i18n'
import { uiText } from '../locales/ui'
import { viewPluginOf } from '../plugins/registry'
import { ticketViewOf } from './ticketViews'

/** 下部タブ（2.7.3。`ホーム` `バックログ` `検索` `通知` `その他`） */
export type MobileTab = 'home' | 'backlog' | 'search' | 'notifications' | 'more'

/** プロジェクトが要らない画面に居るとき、タブの先に使うプロジェクト */
export function tabPath(tab: MobileTab, projectKey: string | null): string {
  switch (tab) {
    case 'home':
      return projectKey === null ? '/projects' : `/p/${projectKey}`
    case 'backlog':
      return projectKey === null ? '/projects' : `/p/${projectKey}/backlog`
    case 'search':
      return projectKey === null ? '/projects' : `/p/${projectKey}/search`
    case 'notifications':
      return '/notifications'
    case 'more':
      return '/more'
  }
}

function keyOf(path: string): string | null {
  const m = /^\/p\/([^/]+)/.exec(path)
  return m === null ? null : decodeURIComponent(m[1])
}

/** そのパスがどのタブに属するか。チケット詳細は開いた一覧（`from`）のタブに属する */
export function tabOf(path: string, from?: unknown): MobileTab {
  if (path === '/notifications') return 'notifications'
  if (path === '/projects') return 'home'
  const key = keyOf(path)
  if (key !== null) {
    const rest = path.slice(`/p/${encodeURIComponent(key)}`.length)
    if (rest === '' || rest === '/') return 'home'
    if (rest === '/backlog') return 'backlog'
    if (rest === '/search') return 'search'
    if (/^\/tickets\/\d+$/.test(rest)) {
      const view = ticketViewOf(path, from)
      if (view === 'search') return 'search'
      if (view === 'backlog') return 'backlog'
    }
  }
  return 'more'
}

/** タブの先頭の画面か。先頭では大見出しを出し、上部バーの左にプロジェクトの切替を置く（2.7.3） */
export function isTabRoot(path: string): boolean {
  if (path === '/notifications' || path === '/more' || path === '/projects') return true
  const key = keyOf(path)
  if (key === null) return false
  const rest = path.slice(`/p/${encodeURIComponent(key)}`.length)
  return rest === '' || rest === '/' || rest === '/backlog' || rest === '/search'
}

/** チケット詳細か。詳細では下部タブを隠す（コメント欄を下に固定するため。2.7.3） */
export function isTicketDetail(path: string): boolean {
  return /^\/p\/[^/]+\/tickets\/\d+$/.test(path)
}

/** ガント・タイムライン（プラグインのビュー）か。スマホを横にしたら下部タブを隠す（2.7.3） */
export function isWideView(path: string): boolean {
  return /^\/p\/[^/]+\/gantt$/.test(path) || (keyOf(path) !== null && viewPluginOf(path, undefined) !== undefined)
}

const t = (key: string) => i18n.global.t(key)

/** 画面名。上部バーの中央・大見出し・`‹ 前の画面` に使う */
export function screenTitle(path: string): string {
  // Map で引く（オブジェクトの添字だと、パスによって prototype のメソッドを引きうる）
  const fixed = new Map<string, () => string>([
    ['/projects', () => t('menu.main.projects')],
    ['/notifications', () => t('menu.main.notifications')],
    ['/more', () => uiText('その他')],
    ['/me', () => t('menu.user.settings')],
    ['/me/tokens', () => t('menu.user.accessTokens')],
    ['/me/agents', () => uiText('エージェント')],
    ['/admin/users', () => t('menu.main.accounts')],
    ['/admin/audit', () => t('menu.main.auditLog')],
    ['/admin/settings', () => t('menu.main.appSettings')],
  ])
  const fixedTitle = fixed.get(path)
  if (fixedTitle) return fixedTitle()
  if (/^\/admin\/users\/[^/]+$/.test(path)) return t('menu.main.accounts')

  const key = keyOf(path)
  if (key === null) return ''
  const rest = path.slice(`/p/${encodeURIComponent(key)}`.length)
  if (rest === '' || rest === '/') return t('menu.main.dashboard')
  const ticket = /^\/tickets\/(\d+)$/.exec(rest)
  if (ticket) return `#${ticket[1]}`
  const plugin = viewPluginOf(path, undefined)
  if (plugin) return uiText(plugin.menu.label)
  const project = new Map<string, () => string>([
    ['/backlog', () => t('menu.main.backlog')],
    ['/search', () => t('menu.main.search')],
    ['/gantt', () => t('menu.main.gantt')],
    ['/insights', () => t('menu.main.insights')],
    ['/settings', () => t('menu.main.projectSettings')],
    ['/settings/agents', () => uiText('エージェント連携')],
  ])
  const projectTitle = project.get(rest)
  if (projectTitle) return projectTitle()
  if (rest === '/docs' || rest.startsWith('/docs/')) return t('menu.main.docs')
  return ''
}

/**
 * 履歴が無いとき（共有された URL で直接開いた、ホーム画面から開いた）の戻り先。
 *
 * **各画面に戻る操作を必ず置く**（2.7.2。全画面では iOS に「戻る」が無い）。
 * 履歴があればそちらを優先し、ここは履歴が無いときだけ使う。
 */
export function parentPath(route: Pick<RouteLocationNormalizedLoaded, 'path' | 'query'>): string | null {
  const path = route.path
  if (isTabRoot(path)) return null
  if (path === '/me/tokens' || path === '/me/agents') return '/me'
  if (/^\/admin\/users\/[^/]+$/.test(path)) return '/admin/users'
  const key = keyOf(path)
  if (key !== null) {
    const base = `/p/${encodeURIComponent(key)}`
    const rest = path.slice(base.length)
    if (isTicketDetail(path)) {
      const from = route.query.from
      const view = ticketViewOf(path, from)
      if (view === 'search') return `${base}/search`
      if (view === 'gantt') return `${base}/gantt`
      if (view.startsWith('plugin:')) {
        const plugin = viewPluginOf(path, from)
        if (plugin) return `${base}/${plugin.route.segment}`
      }
      return `${base}/backlog`
    }
    if (rest.startsWith('/docs/')) return `${base}/docs`
    if (rest === '/settings/agents') return `${base}/settings`
  }
  return '/more'
}
