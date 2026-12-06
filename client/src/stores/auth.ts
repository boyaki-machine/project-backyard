/**
 * 現在のアクターと実効権限（`GuiDesign.md` 7.1 の auth ストア）。
 *
 * 構築元は `GET /api/v1/me` の応答ただ1つである（`Design.md` 6.4.4）。
 * ログイン応答も同じ形を返すため（`ApiDesign.md` 3.1）、そのまま流し込める。
 *
 * **ここでの判定は利便性のためのものであり、セキュリティ境界ではない**
 * （`GuiDesign.md` 7.3）。同じ判定はサーバ側でも必ず行われる。
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import * as authApi from '../api/auth'
import type { MfaChallenge, Session, SessionProject } from '../api/auth'
import { ApiError } from '../api/client'
import { setLocale } from '../i18n'
import * as mfaApi from '../api/mfa'
import * as passkeysApi from '../api/passkeys'
import { setTimezone } from '../lib/datetime'
import { useUiStore } from './ui'

export const useAuthStore = defineStore('auth', () => {
  /** null は未認証。`GET /me` を試すまでは分からない（Cookie は HttpOnly のため読めない） */
  const session = ref<Session | null>(null)

  /** 起動時の復元が済んだか。ルーターガードはこれが立つまで判定できない */
  const loaded = ref(false)

  /** 復元中の呼び出しを1本にまとめる（ガードは遷移のたびに走る） */
  let restoring: Promise<void> | null = null

  const isAuthenticated = computed(() => session.value !== null)
  const actor = computed(() => session.value?.actor ?? null)

  /** システムロール由来の実効権限（`ApiDesign.md` 4.1） */
  const permissions = computed(() => session.value?.permissions ?? [])

  /** 所属プロジェクトと、そこでの実効権限 */
  const projects = computed<SessionProject[]>(() => session.value?.projects ?? [])

  /**
   * 自律実行が有効か（`ApiDesign.md` 4.1 の `features.delegation`。`Delegation.md` 1.3）。
   * **無効なら、自律実行の入口を出さない**（`GuiDesign.md` 5.5「自律実行」）。
   * 返らない（古いサーバ）ときは無効とみなす——既定が無効だからである。
   */
  const delegationEnabled = computed(() => session.value?.features?.delegation === true)

  /**
   * 要パスワード変更か（`ApiDesign.md` 3.1）。
   *
   * 立っている間はルーターガードが `/me` から出さない（`GuiDesign.md` 5.8）。
   * **未認証のときは false。** ログイン画面まで巻き戻す判定はガード側の
   * 別の分岐が持っており、ここで真を返すと `/login` へも行けなくなる。
   */
  const mustChangePassword = computed(() => actor.value?.must_change_password === true)

  function projectByKey(key: string): SessionProject | undefined {
    return projects.value.find((p) => p.key === key)
  }

  /**
   * システムロール層の権限を持つか。
   *
   * プロジェクト配下の画面では `canInProject` を使う（`Design.md` 6.4.1 の三層構造）。
   */
  function can(permission: string): boolean {
    return permissions.value.includes(permission)
  }

  /** 当該プロジェクトでの実効権限を持つか（システムロール ∪ プロジェクトロール） */
  function canInProject(key: string, permission: string): boolean {
    const p = projectByKey(key)
    if (p) return p.permissions.includes(permission)
    // 非メンバーはシステムロール層だけで判定する（届くのはその権限を持つときだけ）。
    return can(permission)
  }

  /**
   * そのプロジェクトに到達してよいか（`GuiDesign.md` 7.2 手順2）。
   *
   * サーバ側 `RequireProjectPermission` と同じ規則にする（`Design.md` 6.4.5）。
   * **非メンバーが届くのは、要求する権限をシステムロールの層で持つときだけ**である。
   * プロジェクトの画面はどれも `project.view` を要するので、それで判定する
   * （アドミニストレータは届き、オペレータは届かない）。届かなければ 404 相当であり、
   * **403 にはしない**（存在そのものを漏らさないため）。役割の名前では判定しない。
   */
  function canReachProject(key: string): boolean {
    return projectByKey(key) !== undefined || can('project.view')
  }

  /**
   * セッションを差し替える。
   *
   * **`PATCH /me` の応答をそのまま渡せる**（`ApiDesign.md` 4.2 が `GET /me` と
   * 同一構造を返す）。表示名やテーマを変えた直後に、メニューのアバター名や
   * 権限の出し分けが古い値のまま残ることを防ぐ。
   *
   * **見た目の設定をここで `ui` ストアへ流す**（`GuiDesign.md` 8.11）。
   * セッションが入ってくる口はログイン・復元・再取得・`PATCH /me` の4つ
   * あり、そのすべてでサーバ側の値を正としたい。呼び出し側に任せると、
   * どれか1つで書き忘れて「別の端末で変えたテーマが効かない」が起きる。
   *
   * **タイムゾーンも同じ口で流す**（`GuiDesign.md` 7.5。手順19b）。
   * `datetime.ts` はモジュールの変数に持つので、ここを通れば全画面の
   * `timestamptz` の表示が一度に切り替わる。テーマと同じ理由で、
   * 呼び出し側に任せない。
   */
  function setSession(next: Session): void {
    session.value = next
    loaded.value = true
    useUiStore().syncFromServer(next.actor.theme, next.actor.hue)
    setLocale(next.actor.locale)
    setTimezone(next.actor.timezone)
  }

  /** ストアを未認証の状態へ戻す。画面遷移はしない（呼び出し側の責務） */
  function clear(): void {
    session.value = null
    loaded.value = true
    // **前の利用者のタイムゾーンを残さない。** 同じ端末で別の人がログインする
    // までの間、ログイン画面に前の設定が効いたままになるのを避ける。
    setLocale('ja')
    setTimezone(null)
  }

  /**
   * 起動時・リロード時にセッションを復元する。
   *
   * Cookie は HttpOnly のため、フロントは `GET /me` を叩くまで認証状態を
   * 知り得ない。401 は「未ログイン」であって異常ではない。
   */
  function restore(): Promise<void> {
    if (loaded.value) return Promise.resolve()
    if (restoring) return restoring

    restoring = authApi
      .me()
      .then((s) => setSession(s))
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) {
          clear()
          return
        }
        // 通信不能やサーバエラー。認証済みとして扱えないので未認証に倒す。
        // ログイン画面まで進めば、そこで同じエラーが利用者に見える。
        clear()
      })
      .finally(() => {
        restoring = null
      })
    return restoring
  }

  /**
   * `GET /me` を取り直す。
   *
   * `restore` と違い、復元済みでも必ず問い合わせる。プロジェクトを作ると
   * 作成者が `project_owner` として `project_member` に入る（`ApiDesign.md` 5.3）
   * ため、ログイン時点の写しのままでは所属プロジェクトが古いままになる
   * （メニューの切替（`GuiDesign.md` 4.4）とプロジェクト配下の画面の判定に効く）。
   */
  async function refresh(): Promise<void> {
    setSession(await authApi.me())
  }

  /**
   * ログイン。
   *
   * **戻り値が挑戦なら、まだログインしていない**（`ApiDesign.md` 3.1）。
   * 第2要素が登録されている利用者では Cookie が発行されず、`actor` も返らない。
   * 呼び出し側は返った挑戦を持ってコード入力へ進み、`completeMfa` を呼ぶ。
   *
   * **セッションになったときだけストアを更新する。** 挑戦の段階でストアを
   * 触ると、ルーターガードが認証済みと判断して画面へ通してしまう。
   */
  async function login(email: string, password: string): Promise<MfaChallenge | null> {
    const result = await authApi.login(email, password)
    if (authApi.isMfaChallenge(result)) return result
    setSession(result)
    return null
  }

  /**
   * 第2要素を確認してログインを終える（`ApiDesign.md` 3.4）。
   *
   * `code`（認証アプリの6桁）と `recoveryCode` は**どちらか一方だけ**を渡す。
   */
  async function completeMfa(
    mfaToken: string,
    factor: { code?: string; recoveryCode?: string },
  ): Promise<void> {
    setSession(
      await mfaApi.loginMfa({
        mfa_token: mfaToken,
        code: factor.code,
        recovery_code: factor.recoveryCode,
      }),
    )
  }

  /**
   * パスキーの応答でログインする（`ApiDesign.md` 3.6）。
   *
   * **第2要素の挑戦は返らない**（`Design.md` 6.8.2）。成功すればそのままセッションになる。
   * 端末の手続き（`navigator.credentials.get()`）は呼び出し側が済ませてから渡す。
   */
  async function loginWithPasskey(credential: unknown): Promise<void> {
    setSession(await passkeysApi.loginPasskey(credential))
  }

  /**
   * ログアウト。
   *
   * サーバ側が失敗しても画面側の状態は必ず捨てる。ログアウトしたつもりの
   * 利用者に、権限を持ったままの画面を見せない。
   */
  async function logout(): Promise<void> {
    try {
      await authApi.logout()
    } finally {
      clear()
    }
  }

  return {
    session,
    loaded,
    isAuthenticated,
    actor,
    permissions,
    projects,
    delegationEnabled,
    mustChangePassword,
    projectByKey,
    can,
    canInProject,
    canReachProject,
    restore,
    refresh,
    login,
    completeMfa,
    loginWithPasskey,
    logout,
    setSession,
    clear,
  }
})
