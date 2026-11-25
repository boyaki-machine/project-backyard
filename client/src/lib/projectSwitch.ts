import type { RouteLocationNormalizedLoaded } from 'vue-router'

/**
 * プロジェクトを切り替えた先のパス（`GuiDesign.md` 4.4）。
 *
 * **同じ画面種別を保つ。** バックログを見ていたら切替先でもバックログになる。
 * 切替先でその画面の権限が無ければダッシュボードへ落とす。
 * PC のプロジェクト切替（`ProjectSwitcher.vue`）とモバイルの上部バーが同じ規則を使う。
 */
export function switchedProjectPath(
  route: Pick<RouteLocationNormalizedLoaded, 'path' | 'meta'>,
  fromKey: string,
  toKey: string,
  canInProject: (key: string, permission: string) => boolean,
): string {
  const suffix = route.path.replace(`/p/${fromKey}`, '')
  const permission = route.meta.permission
  const anyOf = permission === undefined ? [] : Array.isArray(permission) ? permission : [permission]
  const keepable = suffix !== '' && (anyOf.length === 0 || anyOf.some((p) => canInProject(toKey, p)))
  return `/p/${toKey}${keepable ? suffix : ''}`
}
