/**
 * ロール × 情報の種類の表（`ApiDesign.md` 5.9、`Design.md` 6.4.7）。
 *
 * 読むのも変えるのも `role.manage`（オーナーと PM）。**列と段階の定義はサーバの応答から使う**
 * ——画面に写しを持たない。型は `docs/design/openapi.yaml` の生成物をそのまま使う。
 */
import { api } from './client'
import type { components } from './schema'

export type RoleTable = components['schemas']['RoleTable']
export type RoleTableColumn = RoleTable['columns'][number]
export type RoleTableRow = RoleTable['rows'][number]

const base = (key: string) => `/projects/${encodeURIComponent(key)}/role-table`

/** 表を読む（5.9.1）。 */
export function getRoleTable(key: string): Promise<RoleTable> {
  return api.get<RoleTable>(base(key))
}

/** 1行を丸ごと置き換える（5.9.2）。送らない列は組み込みのまま。`{}` で既定に戻す。 */
export function putRoleTableRow(key: string, role: string, cells: Record<string, string>): Promise<RoleTable> {
  return api.put<RoleTable>(`${base(key)}/${encodeURIComponent(role)}`, { cells })
}
