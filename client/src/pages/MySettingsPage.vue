<script setup lang="ts">
import { vMaxChars } from '../lib/maxChars'
import { uiText } from '../locales/ui'
/**
 * 自分の設定 `/me`（`GuiDesign.md` 5.8）。
 *
 * 3つのセクションを持つ。
 *
 *   基本情報      ログインID・表示名・メールアドレス・言語・タイムゾーン
 *   デザイン      テーマ・色相（8.11）
 *   セキュリティ  パスワード・多要素認証（TOTP）・パスキー
 *
 * **結果はセクションごとに出す**（6.4）。トーストは使わない。デザインだけは
 * 見た目が即座に変わることが結果の表示を兼ねるため、成功時の文言を出さない。
 *
 * **「ログインID」と「メールアドレス」はどちらも `email` を指す**
 * （`ApiDesign.md` 4.2）。ログインIDは読み取り専用で、メールアドレス欄の変更に
 * 追随する。2行に分けてあるのは、将来ログインのIDと連絡先を別々に登録できる
 * ようにするためであり、そのとき画面の形を変えずに済む。
 */
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import * as meApi from '../api/me'
import type { UpdateMeRequest } from '../api/me'
import * as mfaApi from '../api/mfa'
import type { ConfirmedTotp, MfaOverview, TotpCredential } from '../api/mfa'
import * as passkeysApi from '../api/passkeys'
import type { Passkey } from '../api/passkeys'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import Avatar from '../components/Avatar.vue'
import AvatarCropModal from '../components/AvatarCropModal.vue'
import MeTabs from '../components/MeTabs.vue'
import PageHeader from '../components/PageHeader.vue'
import PasskeyRegisterModal from '../components/PasskeyRegisterModal.vue'
import RecoveryCodesDialog from '../components/RecoveryCodesDialog.vue'
import { formatDateTime } from '../lib/datetime'
import { normalizeLocale } from '../locales'
import type { SupportedLocale } from '../locales'
import { ipAddressReason, openedByIPAddress, passkeySupported } from '../lib/passkey'
import { useAuthStore } from '../stores/auth'
import type { Hue, ThemePreference, ViewMode } from '../stores/ui'
import { useUiStore } from '../stores/ui'

const auth = useAuthStore()
const ui = useUiStore()
const selectedAvatarFile = ref<File | null>(null)
const avatarInput = ref<HTMLInputElement | null>(null)
const avatarBusy = ref(false)
const avatarMessage = ref('')
const avatarError = ref('')

function chooseAvatar(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    avatarError.value = uiText('PNG、JPEG、WebP画像を選んでください')
    return
  }
  if (file.size > 20 * 1024 * 1024) {
    avatarError.value = uiText('元の画像は20 MiB以下にしてください')
    return
  }
  avatarError.value = ''
  avatarMessage.value = ''
  selectedAvatarFile.value = file
}

async function saveAvatar(blob: Blob): Promise<void> {
  avatarBusy.value = true
  avatarError.value = ''
  try {
    auth.setSession(await meApi.putAvatar(blob))
    selectedAvatarFile.value = null
    avatarMessage.value = uiText('アイコンを登録しました')
  } catch (e: unknown) {
    avatarError.value = asApiError(e).message
  } finally {
    avatarBusy.value = false
  }
}

async function removeAvatar(): Promise<void> {
  avatarBusy.value = true
  avatarError.value = ''
  try {
    auth.setSession(await meApi.deleteAvatar())
    avatarMessage.value = uiText('アイコンを削除しました')
  } catch (e: unknown) {
    avatarError.value = asApiError(e).message
  } finally {
    avatarBusy.value = false
  }
}

/**
 * 登録ダイアログは遅延読み込みにする（`Development.md` 7.1）。
 *
 * **`qrcode` が初期バンドルを 38KB 増やしていた**（実測。575.50 → 613.65 kB）。
 * QR を描くのは「認証アプリを追加」を押したときだけなので、その瞬間まで
 * 取り込まない。**この画面が唯一の利用者**なので、静的な import を残さなければ
 * チャンクは分かれる。
 */
const TotpRegisterModal = defineAsyncComponent(
  () => import('../components/TotpRegisterModal.vue'),
)

/** 表示名の上限（`ApiDesign.md` 6.2 と同じ。DBの CHECK 制約に合わせる） */
const MAX_DISPLAY_NAME = 60
/** メールアドレスの上限（RFC 5321 4.5.3.1.3。サーバ側 emailMaxLen と同じ） */
const MAX_EMAIL = 254

// ── 基本情報 ────────────────────────────────────────────────

const displayName = ref('')
const email = ref('')
const locale = ref<SupportedLocale>('ja')
const timezone = ref('Asia/Tokyo')

const savingProfile = ref(false)
const profileSaved = ref(false)
const profileError = ref<ApiError | null>(null)

/**
 * サーバの値をフォームへ写す。
 *
 * **保存の成否にかかわらず、ストアが変わったら必ず引き直す。** 保存に
 * 成功した直後は `PATCH /me` の応答が `setSession` を通ってここへ戻る
 * （`GuiDesign.md` 6.4「サーバ応答後に反映する」）。
 */
function loadFromStore() {
  const actor = auth.actor
  if (!actor) return
  displayName.value = actor.display_name
  email.value = actor.email ?? ''
  locale.value = normalizeLocale(actor.locale)
  timezone.value = actor.timezone ?? 'Asia/Tokyo'
}
watch(() => auth.actor, loadFromStore, { immediate: true })

/** ログインID。メールアドレスと同じ値（`ApiDesign.md` 4.2） */
const loginId = computed(() => auth.actor?.email ?? '')

/** 変更された項目だけを送る（部分更新。`ApiDesign.md` 4.2） */
const profileChanges = computed<UpdateMeRequest>(() => {
  const actor = auth.actor
  const body: UpdateMeRequest = {}
  if (!actor) return body
  if (displayName.value !== actor.display_name) body.display_name = displayName.value
  if (email.value !== (actor.email ?? '')) body.email = email.value
  if (locale.value !== normalizeLocale(actor.locale)) body.locale = locale.value
  if (timezone.value !== (actor.timezone ?? '')) body.timezone = timezone.value
  return body
})

const profileDirty = computed(() => Object.keys(profileChanges.value).length > 0)

/** 2.5 の `details` を入力欄に紐づける */
function profileDetail(field: string) {
  return profileError.value?.detailFor(field)
}

async function saveProfile() {
  if (!profileDirty.value || savingProfile.value) return
  savingProfile.value = true
  profileError.value = null
  profileSaved.value = false
  try {
    // 応答は `GET /me` と同一構造なので、そのままストアへ流し込める。
    auth.setSession(await meApi.updateMe(profileChanges.value))
    profileSaved.value = true
  } catch (e: unknown) {
    profileError.value = asApiError(e)
  } finally {
    savingProfile.value = false
  }
}

/**
 * 「✓ 保存しました」を出すか。
 *
 * **入力を監視して消す作りにしない。** 保存の成功時にはサーバ応答が
 * `loadFromStore` を通ってフォームへ戻ってくるため、監視が発火して
 * 出したばかりの結果を消すことがある（パスワード側で実際に起きた）。
 * 「フォームがサーバの値と一致している間だけ出す」と書けば、
 * 打ち始めた瞬間に消えるという意図が発火の順序に依らず満たせる。
 */
const showProfileSaved = computed(() => profileSaved.value && !profileDirty.value)

// ── デザイン（8.11）─────────────────────────────────────────

const designError = ref<ApiError | null>(null)

/**
 * テーマ・色相を切り替える。
 *
 * **見た目を先に変え、その後で保存する**（8.11「再読み込みを要しない」）。
 * 保存に失敗しても見た目は戻さない——押した直後に元へ戻ると、操作が
 * 効かなかったのか壊れたのかが分からない。失敗はこのセクションに出す。
 */
async function chooseTheme(next: ThemePreference) {
  ui.setTheme(next)
  await persistDesign({ theme: next })
}

async function chooseHue(next: Hue) {
  ui.setHue(next)
  await persistDesign({ hue: next })
}

async function persistDesign(body: UpdateMeRequest) {
  designError.value = null
  try {
    auth.setSession(await meApi.updateMe(body))
  } catch (e: unknown) {
    designError.value = asApiError(e)
  }
}

// ── セキュリティ（パスワード。`ApiDesign.md` 4.3）──────────────

/** 新しいパスワードの最小長（`Design.md` 6.3）。サーバ側と同じ値を持つ */
const MIN_PASSWORD = 12

const currentPassword = ref('')
const newPassword = ref('')
const changingPassword = ref(false)
const passwordChanged = ref(false)
const passwordError = ref<ApiError | null>(null)

const canChangePassword = computed(
  () => currentPassword.value !== '' && newPassword.value !== '' && !changingPassword.value,
)

function passwordDetail(field: string) {
  return passwordError.value?.detailFor(field)
}

async function changePassword() {
  if (!canChangePassword.value) return
  changingPassword.value = true
  passwordError.value = null
  passwordChanged.value = false
  try {
    await meApi.changePassword({
      current_password: currentPassword.value,
      new_password: newPassword.value,
    })
    // 204 なので本体が返らない。**`must_change_password` の解除を画面へ
    // 反映するには読み直しが要る**（下りないとガードが `/me` に留め続ける）。
    await auth.refresh()
    currentPassword.value = ''
    newPassword.value = ''
    passwordChanged.value = true
  } catch (e: unknown) {
    passwordError.value = asApiError(e)
  } finally {
    changingPassword.value = false
  }
}

/**
 * 「✓ パスワードを変更しました」を出すか。
 *
 * 成功時に両欄を空へ戻すので、**空である間だけ**出す。入力を監視して
 * 消す作りにすると、その「空へ戻す」自体が発火して結果が即座に消える。
 */
const showPasswordChanged = computed(
  () => passwordChanged.value && currentPassword.value === '' && newPassword.value === '',
)

// ── 多要素認証（MFA。`ApiDesign.md` 4.6）─────────────────────

/**
 * 登録済みの第2要素。
 *
 * **押した操作ごとにその場で反映する**（`GuiDesign.md` 5.8「保存の単位」）。
 * `[ 保存 ]` を通さないのは、登録がダイアログの中で完結し、削除は確認ダイアログが
 * 承認を兼ねるためである。
 */
const mfa = ref<MfaOverview | null>(null)
const mfaError = ref<ApiError | null>(null)
const mfaNotice = ref('')

/** 登録できる件数の上限（サーバ側 maxMFACredentialsPerUser と同じ値） */
const MAX_TOTP = 5

const registerOpen = ref(false)
/** 1回だけ表示するリカバリコード。null なら出さない */
const shownCodes = ref<string[] | null>(null)
/** 削除の確認中の認証器 */
const deleting = ref<TotpCredential | null>(null)
const deleteBusy = ref(false)
const regenerating = ref(false)

async function loadMfa() {
  mfaError.value = null
  try {
    mfa.value = await mfaApi.getMfa()
  } catch (e: unknown) {
    mfaError.value = asApiError(e)
  }
}
onMounted(loadMfa)

const totpItems = computed(() => mfa.value?.totp ?? [])
const atTotpLimit = computed(() => totpItems.value.length >= MAX_TOTP)
/** リカバリコードの行を出すか。**認証器が0件なら作れない**（4.6.5 が 409） */
const showRecoveryRow = computed(() => totpItems.value.length > 0)

/**
 * 登録が確定した。
 *
 * **初回だけリカバリコードが返る**（`ApiDesign.md` 4.6.3）。返ったときは
 * 1回表示のダイアログへ渡し、登録ダイアログは閉じる。
 */
async function onRegistered(result: ConfirmedTotp) {
  registerOpen.value = false
  mfaNotice.value = uiText("✓ 「{value0}」を登録しました", { value0: result.credential.name })
  if (result.recovery_codes && result.recovery_codes.length > 0) {
    shownCodes.value = result.recovery_codes
  }
  await loadMfa()
}

/**
 * 削除の確認本文。**最後の1件かどうかで変える**（`GuiDesign.md` 5.8「削除」）。
 *
 * 「MFA が無効になります」だけでは、利用者にとって何が緩むのかが読めない。
 */
const deleteMessage = computed(() => {
  if (!deleting.value) return ''
  const name = deleting.value.name
  if (totpItems.value.length > 1) {
    return uiText("「{value0}」で作ったコードは使えなくなります。\n他の認証アプリはそのまま使えます。", { value0: name })
  }
  return (
    uiText("「{value0}」を削除すると多要素認証が無効になり、", { value0: name }) +
    uiText("次のログインからパスワードだけで入れるようになります。\n") +
    uiText("リカバリコードもあわせて削除されます。")
  )
})

async function confirmDelete() {
  const target = deleting.value
  if (!target || deleteBusy.value) return
  deleteBusy.value = true
  mfaError.value = null
  try {
    await mfaApi.deleteTotp(target.id)
    mfaNotice.value = uiText("✓ 「{value0}」を削除しました", { value0: target.name })
    deleting.value = null
    await loadMfa()
  } catch (e: unknown) {
    mfaError.value = asApiError(e)
  } finally {
    deleteBusy.value = false
  }
}

/** リカバリコードを作り直す。**既存は未使用のものも含めて全部無効になる** */
async function regenerateCodes() {
  if (regenerating.value) return
  regenerating.value = true
  mfaError.value = null
  mfaNotice.value = ''
  try {
    const { recovery_codes } = await mfaApi.regenerateRecoveryCodes()
    shownCodes.value = recovery_codes
    await loadMfa()
  } catch (e: unknown) {
    mfaError.value = asApiError(e)
  } finally {
    regenerating.value = false
  }
}

// ── パスキー（`ApiDesign.md` 4.7）─────────────────────

/**
 * 登録済みのパスキー。
 *
 * **多要素認証の下に、別の項目として置く**（`GuiDesign.md` 5.8）。パスキーは
 * 第2要素ではなく、パスワードの代わりである——MFA の表に混ぜると、登録した
 * 利用者が「ログインのときにパスキーも求められる」と読む。
 */
const passkeys = ref<Passkey[]>([])
/** 一覧を一度でも取れたか。**取れていない間の 0 件は「無い」ではない**（GuiDesign.md 6.2） */
const passkeysLoaded = ref(false)
const passkeyError = ref<ApiError | null>(null)
const passkeyNotice = ref('')
const passkeyRegisterOpen = ref(false)
/** 削除の確認中のパスキー */
const deletingPasskey = ref<Passkey | null>(null)
const passkeyDeleteBusy = ref(false)

/** 登録できる件数の上限（サーバ側 passkey.MaxPerUser と同じ値） */
const MAX_PASSKEYS = 5

/** WebAuthn の無いブラウザか。追加は押せないが、**一覧と削除は出す**（5.8） */
const passkeyUnsupported = !passkeySupported()
/** IP アドレスで開いているか（`Design.md` 6.8.3） */
const passkeyOnIPAddress = openedByIPAddress()
/** いま開いているホスト名。`rp_id` と比べて「このアドレスでは使えません」を出す */
const currentHost = window.location.hostname

/**
 * 追加を押せない理由。押せるなら空文字。
 *
 * **在るはずの操作が黙って消えるより、押せない理由が読めるほうがよい**（5.8.1 の作法）。
 */
const passkeyAddBlockedReason = computed(() => {
  if (passkeyUnsupported) return uiText("このブラウザはパスキーに対応していません")
  if (passkeyOnIPAddress) return ipAddressReason()
  if (passkeys.value.length >= MAX_PASSKEYS) {
    return uiText("登録できるのは{value0}件までです。追加するには、いずれかを削除してください。", { value0: MAX_PASSKEYS })
  }
  return ''
})

async function loadPasskeys() {
  passkeyError.value = null
  try {
    passkeys.value = (await passkeysApi.listPasskeys()).items
    passkeysLoaded.value = true
  } catch (e: unknown) {
    passkeyError.value = asApiError(e)
  }
}
onMounted(loadPasskeys)

async function onPasskeyRegistered(created: Passkey) {
  passkeyRegisterOpen.value = false
  passkeyNotice.value = uiText("✓ 「{value0}」を登録しました", { value0: created.name })
  await loadPasskeys()
}

/**
 * 削除の確認本文（`GuiDesign.md` 5.8「パスキーの削除」）。
 *
 * **最後の1件かどうかで変えない。** 全部消してもパスワードで入れる。
 * **端末の中のパスキーは消えない**ことを必ず書く（`ApiDesign.md` 4.7.4）。
 */
const passkeyDeleteMessage = computed(() => {
  if (!deletingPasskey.value) return ''
  return (
    uiText("「{value0}」では PB にログインできなくなります。\n", { value0: deletingPasskey.value.name }) +
    uiText("端末の中のパスキーは消えません。不要なら端末の設定から削除してください。")
  )
})

async function confirmPasskeyDelete() {
  const target = deletingPasskey.value
  if (!target || passkeyDeleteBusy.value) return
  passkeyDeleteBusy.value = true
  passkeyError.value = null
  try {
    await passkeysApi.deletePasskey(target.id)
    passkeyNotice.value = uiText("✓ 「{value0}」を削除しました", { value0: target.name })
    deletingPasskey.value = null
    await loadPasskeys()
  } catch (e: unknown) {
    passkeyError.value = asApiError(e)
  } finally {
    passkeyDeleteBusy.value = false
  }
}

// ── 小さな助け ──────────────────────────────────────────────

/**
 * 選べるタイムゾーン。
 *
 * **一覧を自分で持たない。** IANA のデータベースは更新されるもので、
 * 画面に写しを置くと古くなる（サーバ側も `time.LoadLocation` に委ねている）。
 * `Intl.supportedValuesOf` が無い環境では、いま設定されている値だけを出す
 * ——選び直せないが、表示が空になって「消えた」ように見えるよりはよい。
 */
const timezones = computed(() => {
  const supported = Intl.supportedValuesOf?.('timeZone') ?? []
  const list = supported.length > 0 ? [...supported] : ['UTC']
  if (timezone.value !== '' && !list.includes(timezone.value)) list.unshift(timezone.value)
  return list
})

function asApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e
  return new ApiError({ status: 0, code: 'network_error', message: uiText("通信に失敗しました") })
}
</script>

<template>
  <div class="page" :class="{ mobile: ui.mobile }">
    <!-- モバイル表示では上部バーが画面名を出す（2.7.3）ので、二重に出さない -->
    <PageHeader v-if="!ui.mobile" :title="$ui('自分の設定')" />

    <div class="page-body">
      <MeTabs current="general" />

      <div class="blocks">
        <!-- モバイル表示では「デザイン」（表示モード・テーマ・色相）を先頭に置く（`GuiDesign.md` 2.7.5）。
             下の塊をここへ移す（Teleport）。CSS の order で並べ替えないのは、読み上げとフォーカスの順を
             見た目と揃えるため -->
        <div id="me-design-top" class="design-top" />
        <!-- ── 基本情報 ──────────────────────────────────── -->
        <form class="block" @submit.prevent="saveProfile">
          <h2 class="block-title">{{ $ui('基本情報') }}</h2>

          <div class="field avatar-field">
            <span class="label">{{ $ui('アイコン') }}</span>
            <div class="avatar-controls">
              <Avatar :name="auth.actor?.display_name ?? ''" kind="user" :url="auth.actor?.avatar_url" :size="48" />
              <input ref="avatarInput" class="avatar-file" type="file" accept="image/png,image/jpeg,image/webp" :disabled="avatarBusy" @change="chooseAvatar" />
              <button type="button" class="secondary" :disabled="avatarBusy" @click="avatarInput?.click()">{{ auth.actor?.avatar_url ? $ui('変更') : $ui('登録') }}</button>
              <button v-if="auth.actor?.avatar_url" type="button" class="secondary" :disabled="avatarBusy" @click="removeAvatar">{{ $ui('削除') }}</button>
            </div>
            <p v-if="avatarError" class="alert" role="alert">{{ avatarError }}</p>
            <p v-else-if="avatarMessage" class="ok" role="status">{{ avatarMessage }}</p>
          </div>

          <div class="field">
            <span class="label">{{ $ui('ログインID') }}</span>
            <p class="static-value">{{ loginId }}</p>
            <p class="hint">{{ $ui('現在はメールアドレスと同じ値です。') }}</p>
          </div>

          <label class="field">
            <span class="label">{{ $ui('表示名') }} <span class="required">*</span></span>
            <input
              v-model="displayName"
              type="text"
              name="display_name"
              v-max-chars="MAX_DISPLAY_NAME"
              :aria-invalid="profileDetail('display_name') !== undefined"
              :disabled="savingProfile"
            />
            <span v-if="profileDetail('display_name')" class="detail">
              {{ profileDetail('display_name')?.message }}
            </span>
          </label>

          <label class="field">
            <span class="label">{{ $ui('メールアドレス') }} <span class="required">*</span></span>
            <input
              v-model="email"
              type="text"
              name="email"
              v-max-chars="MAX_EMAIL"
              :aria-invalid="profileDetail('email') !== undefined"
              :disabled="savingProfile"
            />
            <span v-if="profileDetail('email')" class="detail">
              {{ profileDetail('email')?.message }}
            </span>
            <span v-else class="hint">{{ $ui('変更するとログインIDも同じ値になります。') }}</span>
          </label>

          <div class="pair">
            <label class="field">
              <span class="label">{{ $ui('言語(Language)') }}</span>
              <select v-model="locale" name="locale" :disabled="savingProfile">
                <option value="ja">{{ $ui('日本語') }}</option>
                <option value="en">English</option>
              </select>
              <span v-if="profileDetail('locale')" class="detail">
                {{ profileDetail('locale')?.message }}
              </span>
            </label>

            <label class="field">
              <span class="label">{{ $ui('タイムゾーン') }}</span>
              <select v-model="timezone" name="timezone" :disabled="savingProfile">
                <option v-for="tz in timezones" :key="tz" :value="tz">{{ tz }}</option>
              </select>
              <span v-if="profileDetail('timezone')" class="detail">
                {{ profileDetail('timezone')?.message }}
              </span>
            </label>
          </div>

          <!-- 結果は操作した場所に出す（6.4）。トーストは使わない -->
          <div class="actions">
            <p v-if="profileError" class="alert" role="alert">{{ profileError.message }}</p>
            <p v-else-if="showProfileSaved" class="ok" role="status">{{ $ui('✓ 保存しました') }}</p>
            <span v-else class="spacer"></span>

            <button type="submit" class="primary" :disabled="!profileDirty || savingProfile">
              {{ savingProfile ? $ui("保存中…") : $ui("保存") }}
            </button>
          </div>
        </form>

        <!-- ── デザイン（8.11）───────────────────────────── -->
        <Teleport defer to="#me-design-top" :disabled="!ui.mobile">
        <section class="block" data-testid="design-block">
          <h2 class="block-title">{{ $ui('デザイン') }}</h2>

          <!-- 表示モード（2.7.1）。**この端末のブラウザにだけ保存する**（サーバへは送らない） -->
          <fieldset class="field choices" data-testid="view-mode">
            <legend class="label">{{ $ui('表示モード') }}</legend>
            <div class="choices-row">
              <label v-for="m in (['auto', 'mobile', 'pc'] as ViewMode[])" :key="m">
                <input
                  type="radio"
                  name="view_mode"
                  :value="m"
                  :checked="ui.viewMode === m"
                  @change="ui.setViewMode(m)"
                />
                <span>{{ { auto: $ui("自動"), mobile: $ui("モバイル"), pc: $ui("PC") }[m] }}</span>
              </label>
            </div>
            <p class="hint">{{ $ui('この端末にだけ保存します。自動はタッチ操作のスマホ・タブレットでモバイル表示にします') }}</p>
          </fieldset>

          <fieldset class="field choices">
            <legend class="label">{{ $ui('テーマ') }}</legend>
            <div class="choices-row">
              <label v-for="t in (['light', 'dark', 'system'] as ThemePreference[])" :key="t">
                <input
                  type="radio"
                  name="theme"
                  :value="t"
                  :checked="ui.theme === t"
                  @change="chooseTheme(t)"
                />
                <span>{{ { light: $ui("ライト"), dark: $ui("ダーク"), system: $ui("システムに従う") }[t] }}</span>
              </label>
            </div>
          </fieldset>

          <fieldset class="field choices">
            <legend class="label">{{ $ui('色相') }}</legend>
            <div class="choices-row">
              <label v-for="h in (['blue', 'green'] as Hue[])" :key="h">
                <input
                  type="radio"
                  name="hue"
                  :value="h"
                  :checked="ui.hue === h"
                  @change="chooseHue(h)"
                />
                <span>{{ { blue: $ui("ブルー"), green: $ui("グリーン") }[h] }}</span>
              </label>
            </div>
          </fieldset>

          <!-- 成功時は何も出さない。見た目が変わることが結果の表示である -->
          <p v-if="designError" class="alert" role="alert">{{ designError.message }}</p>
        </section>
        </Teleport>

        <!-- ── セキュリティ ──────────────────────────────── -->
        <form class="block" @submit.prevent="changePassword">
          <h2 class="block-title">{{ $ui('セキュリティ') }}</h2>

          <!-- 要パスワード変更（`ApiDesign.md` 3.1）。変更するまで他の画面へ
               行けないので、なぜここに留まるのかをその場に書く -->
          <p v-if="auth.mustChangePassword" class="warn"> {{ $ui('⚠ パスワードの変更が必要です。変更するまで他の画面には移動できません。') }} </p>

          <h3 class="sub-title">{{ $ui('パスワード') }}</h3>

          <div class="pair">
            <label class="field">
              <span class="label">{{ $ui('現在のパスワード') }}</span>
              <input
                v-model="currentPassword"
                type="password"
                name="current_password"
                autocomplete="current-password"
                :aria-invalid="passwordDetail('current_password') !== undefined"
                :disabled="changingPassword"
              />
              <span v-if="passwordDetail('current_password')" class="detail">
                {{ passwordDetail('current_password')?.message }}
              </span>
            </label>

            <label class="field">
              <span class="label">{{ $ui('新しいパスワード') }}</span>
              <input
                v-model="newPassword"
                type="password"
                name="new_password"
                autocomplete="new-password"
                :aria-invalid="passwordDetail('new_password') !== undefined"
                :disabled="changingPassword"
              />
              <span v-if="passwordDetail('new_password')" class="detail">
                {{ passwordDetail('new_password')?.message }}
              </span>
              <span v-else class="hint">{{ MIN_PASSWORD }}{{ $ui('文字以上。') }}</span>
            </label>
          </div>

          <p class="hint">{{ $ui('ⓘ 変更すると、他のセッションはすべてログアウトされます。') }}</p>

          <div class="actions">
            <p v-if="passwordError" class="alert" role="alert">{{ passwordError.message }}</p>
            <p v-else-if="showPasswordChanged" class="ok" role="status"> {{ $ui('✓ パスワードを変更しました') }} </p>
            <span v-else class="spacer"></span>

            <button type="submit" class="primary" :disabled="!canChangePassword">
              {{ changingPassword ? $ui("変更中…") : $ui("変更") }}
            </button>
          </div>

          <!-- ── 多要素認証（`GuiDesign.md` 5.8）──────────
               **パスワードと同じセクションに置く。** どれも「どうやって自分で
               あることを示すか」であり、利用者がログインの固さを見るときに
               1か所で足りるほうがよい -->
          <hr class="divider" />

          <div class="sub-block">
            <div class="sub-head">
              <h3 class="sub-title">{{ $ui('多要素認証（MFA）') }}</h3>
              <button
                type="button"
                class="secondary"
                :disabled="atTotpLimit"
                @click="registerOpen = true"
              > {{ $ui('+ 認証アプリを追加') }} </button>
            </div>

            <p class="hint"> {{ $ui('ⓘ ログインのときに、パスワードに加えて認証アプリの6桁のコードを求めます。') }} </p>
            <!-- **在るはずの操作が黙って消えるより、押せない理由が読めるほうがよい**
                 （5.8.1 と同じ作法） -->
            <p v-if="atTotpLimit" class="hint"> {{ $ui('登録できるのは') }}{{ MAX_TOTP }}{{ $ui('件までです。追加するには、いずれかを削除してください。') }} </p>

            <table v-if="totpItems.length > 0" class="mfa-table">
              <thead>
                <tr>
                  <th scope="col">{{ $ui('名前') }}</th>
                  <th scope="col">{{ $ui('登録') }}</th>
                  <th scope="col">{{ $ui('最終利用') }}</th>
                  <th scope="col"><span class="sr-only">{{ $ui('操作') }}</span></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in totpItems" :key="c.id">
                  <td>{{ c.name }}</td>
                  <td>{{ formatDateTime(c.created_at) }}</td>
                  <td>{{ c.last_used_at ? formatDateTime(c.last_used_at) : '—' }}</td>
                  <td class="row-actions">
                    <button type="button" class="secondary" @click="deleting = c">{{ $ui('削除') }}</button>
                  </td>
                </tr>
              </tbody>
            </table>
            <!-- 取れていない間は「無い」と言い切らない（GuiDesign.md 6.2。エラーと空は別の状態） -->
            <p v-else-if="mfa !== null" class="empty">{{ $ui('登録されていません。') }}</p>

            <!-- リカバリコード。**認証器が0件のときは行そのものを出さない**
                 （作れないため。`ApiDesign.md` 4.6.5 が 409） -->
            <div v-if="showRecoveryRow" class="recovery">
              <div class="recovery-head">
                <span class="label">{{ $ui('リカバリコード') }}</span>
                <!-- **残り0本と「1本も作っていない」を区別して出す**（4.6.1） -->
                <span v-if="mfa?.recovery_codes" class="recovery-count"> {{ $ui('残り') }} {{ mfa.recovery_codes.remaining }} {{ $ui('本') }} </span>
                <span v-else class="recovery-count warn-text">{{ $ui('⚠ リカバリコードがありません') }}</span>
                <button
                  type="button"
                  class="secondary"
                  :disabled="regenerating"
                  @click="regenerateCodes"
                >
                  {{ mfa?.recovery_codes ? $ui("作り直す") : $ui("作成") }}
                </button>
              </div>
              <p class="hint"> {{ $ui('⚠ 認証アプリを使えなくなったときは、このコードでログインします。 作り直すと、いまのコードはすべて使えなくなります。') }} </p>
            </div>

            <!-- 結果は MFA の表の直上ではなくこの領域に出す（6.4）。
                 パスワードの結果欄と混ざらないようにする -->
            <p v-if="mfaError" class="alert" role="alert">
              {{ mfaError.message }}
              <!-- 取り直すのは読み込みの失敗だけ。削除・作り直しの失敗では表が残っている（6.2） -->
              <button v-if="mfa === null" type="button" class="secondary" @click="loadMfa">{{ $ui('再試行') }}</button>
            </p>
            <p v-else-if="mfaNotice" class="ok" role="status">{{ mfaNotice }}</p>
          </div>

          <!-- ── パスキー（`GuiDesign.md` 5.8）───────────
               **項目そのものは出す**。MFA と
               パスキーは別のものであり、MFA を登録した利用者が「パスキーも
               設定した」と誤解するのを防ぐのは、項目が並んでいることである -->
          <hr class="divider" />

          <div class="sub-block">
            <div class="sub-head">
              <h3 class="sub-title">{{ $ui('パスキー') }}</h3>
              <button
                type="button"
                class="secondary"
                :disabled="passkeyAddBlockedReason !== ''"
                @click="passkeyRegisterOpen = true"
              > {{ $ui('+ パスキーを追加') }} </button>
            </div>

            <p class="hint"> {{ $ui('ⓘ パスワードの代わりに、この端末の生体認証や PIN でログインできます。') }} </p>
            <p v-if="passkeyAddBlockedReason" class="hint">{{ passkeyAddBlockedReason }}</p>

            <table v-if="passkeys.length > 0" class="mfa-table">
              <thead>
                <tr>
                  <th scope="col">{{ $ui('名前') }}</th>
                  <th scope="col">{{ $ui('登録') }}</th>
                  <th scope="col">{{ $ui('最終利用') }}</th>
                  <th scope="col">{{ $ui('同期') }}</th>
                  <th scope="col"><span class="sr-only">{{ $ui('操作') }}</span></th>
                </tr>
              </thead>
              <tbody>
                <template v-for="pk in passkeys" :key="pk.id">
                  <tr>
                    <td>{{ pk.name }}</td>
                    <td>{{ formatDateTime(pk.created_at) }}</td>
                    <td>{{ pk.last_used_at ? formatDateTime(pk.last_used_at) : '—' }}</td>
                    <!-- 状態を色だけで示さない（9.2） -->
                    <td>{{ pk.backed_up ? '✓' : '—' }}</td>
                    <td class="row-actions">
                      <button type="button" class="secondary" @click="deletingPasskey = pk"> {{ $ui('削除') }} </button>
                    </td>
                  </tr>
                  <!-- **登録したホスト名と違えば使えない**（`Design.md` 6.8.3）。削除は押せる -->
                  <tr v-if="pk.rp_id !== currentHost">
                    <td colspan="5" class="warn-text"> {{ $ui('⚠ このアドレスでは使えません（') }}{{ pk.rp_id }} {{ $ui('で登録）') }} </td>
                  </tr>
                </template>
              </tbody>
            </table>
            <!-- 一覧が取れていない間は空状態を出さない（6.2） -->
            <p v-else-if="passkeysLoaded" class="empty">{{ $ui('登録されていません。') }}</p>

            <!-- 結果はパスキーの項目の中に出す（6.4）。MFA の結果欄は使わない -->
            <p v-if="passkeyError" class="alert" role="alert">{{ passkeyError.message }}</p>
            <p v-else-if="passkeyNotice" class="ok" role="status">{{ passkeyNotice }}</p>
          </div>
        </form>
      </div>
    </div>
    <AvatarCropModal v-if="selectedAvatarFile" :file="selectedAvatarFile" :busy="avatarBusy" @close="selectedAvatarFile = null" @save="saveAvatar" />

    <TotpRegisterModal
      v-if="registerOpen"
      @close="registerOpen = false"
      @registered="onRegistered"
    />

    <PasskeyRegisterModal
      v-if="passkeyRegisterOpen"
      :existing-names="passkeys.map((pk) => pk.name)"
      @close="passkeyRegisterOpen = false"
      @registered="onPasskeyRegistered"
    />

    <ConfirmDialog
      v-if="deletingPasskey"
      :title="$ui('パスキーを削除')"
      :message="passkeyDeleteMessage"
      :confirm-label="$ui('削除する')"
      danger
      :busy="passkeyDeleteBusy"
      @confirm="confirmPasskeyDelete"
      @cancel="deletingPasskey = null"
    />

    <RecoveryCodesDialog
      v-if="shownCodes"
      :codes="shownCodes"
      @close="shownCodes = null"
    />

    <ConfirmDialog
      v-if="deleting"
      :title="$ui('認証アプリを削除しますか？')"
      :message="deleteMessage"
      :confirm-label="$ui('削除')"
      danger
      :busy="deleteBusy"
      @confirm="confirmDelete"
      @cancel="deleting = null"
    />
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.page-body {
  flex: 1;
  overflow: auto;
  padding: var(--pb-space-6);
}

/* ── ブロック ──────────────────────────────────────────── */
.blocks {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-4);
  max-width: 880px;
}

.block {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-4);
  padding: var(--pb-space-4);
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-radius);
  background: var(--pb-surface);
}

.block-title {
  font-size: 14px;
  font-weight: 600;
}

.avatar-controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--pb-space-3); }
.avatar-file { display: none; }

.sub-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

/* ── 入力（プロジェクト設定と同じ形にそろえる）──────────────── */
.field {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-1);
  min-width: 0;
}

/* 2欄を横に並べる。**狭いと縦へ落とす**——余りを1列に渡す作りにすると、
   窓が狭いときにその列だけ潰れる（手順12b で実際に起きた） */
.pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--pb-space-4);
}

.label {
  color: var(--pb-text-muted);
  font-size: 13px;
}

.required {
  color: var(--pb-danger-text);
}

.static-value {
  margin: 0;
  font-weight: 600;
}

input[type='text'],
input[type='password'],
select {
  width: 100%;
  height: 32px;
  padding: 0 var(--pb-space-3);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  background: var(--pb-bg);
  color: inherit;
  font: inherit;
}

input:disabled,
select:disabled {
  opacity: 0.6;
}

/* ラジオの並び。`fieldset` の既定の枠と余白は消す。
   **選択肢を横1行に並べる**（5.8 のワイヤーが `( ○ ライト ● ダーク … )`）。
   `.field` の `flex-direction: column` をそのまま受けると縦積みになる */
.choices {
  padding: 0;
  border: 0;
}

.choices-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--pb-space-1) var(--pb-space-4);
  align-items: center;
}

.choices label {
  display: inline-flex;
  align-items: center;
  gap: var(--pb-space-1);
  cursor: pointer;
  white-space: nowrap;
}

/* 幅いっぱいに広がる input の指定が、ラジオにも当たらないようにする */
.choices input[type='radio'] {
  width: auto;
  height: auto;
  margin: 0;
}

.detail {
  color: var(--pb-danger-text);
  font-size: 13px;
}

.hint {
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

/* warning は面で表す（8.4.1）。文字はベース色のまま */
.warn {
  margin: 0;
  padding: var(--pb-space-2) var(--pb-space-3);
  border: 1px solid var(--pb-warning-border);
  border-radius: var(--pb-radius);
  background: var(--pb-warning-bg);
  color: var(--pb-warning-text);
  font-size: 13px;
}

/* ── 結果とアクション（6.4）────────────────────────────── */
.actions {
  display: flex;
  align-items: center;
  gap: var(--pb-space-3);
}

.alert {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--pb-space-3);
  margin: 0;
  padding: var(--pb-space-2) var(--pb-space-3);
  border: 1px solid var(--pb-danger-border);
  border-radius: var(--pb-radius);
  background: var(--pb-danger-bg);
  color: var(--pb-danger-text);
  font-size: 13px;
}

.ok {
  flex: 1;
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.spacer {
  flex: 1;
}

/* ── 多要素認証────────────────────────────────────
   **パスワードと同じセクションの中で、区切り線で分ける。** 別のブロックに
   すると「ログインの固さ」が3か所に散る（`GuiDesign.md` 5.8） */
.divider {
  width: 100%;
  height: 1px;
  margin: 0;
  border: 0;
  background: var(--pb-line);
}

.sub-block {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-2);
}

.sub-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--pb-space-3);
}

.mfa-table {
  /* **見出しの `.sr-only` の位置の基準になる**。付けないと
     `position: absolute` が初期包含ブロックを基準に置かれ、文書そのものを縦に
     伸ばす——パスキーを1件登録すると、1440×900 で文書が 900 → 1300px に伸びた
     （実測）。症状は「アプリ全体が上へずれて下に余白が出る」で、Avatar.vue の
     手順19b と同じ形である。MFA の表も同じ見出しを持つので、ここで両方を止める。 */
  position: relative;
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.mfa-table th {
  padding: var(--pb-space-1) var(--pb-space-2);
  border-bottom: 1px solid var(--pb-line);
  color: var(--pb-text-muted);
  font-weight: 500;
  text-align: left;
}

.mfa-table td {
  padding: var(--pb-space-2);
  border-bottom: 1px solid var(--pb-line);
}

.row-actions {
  text-align: right;
}

.empty {
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.recovery {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-1);
  padding: var(--pb-space-3);
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-radius);
}

/* 残数とボタンを横に並べる。**狭いと縦へ落とす**（2.4） */
.recovery-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--pb-space-3);
}

.recovery-count {
  flex: 1;
  font-size: 13px;
}

/* **色だけで示さない**（9.2）ので、文言側に ⚠ を添えてある */
.warn-text {
  color: var(--pb-warning-text, var(--pb-text));
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
/* ── モバイル表示（`GuiDesign.md` 2.7.4・2.7.8）──────────────────
   余白 16px・カードの角丸 14px・押せる大きさ 44px・入力欄 16px（iOS は 16px 未満の欄で画面を拡大する） */
.design-top:empty {
  display: none;
}

.mobile .page-body {
  padding: var(--pb-space-4);
}

.mobile .block {
  border-radius: 14px;
}

.mobile input[type='text'],
.mobile input[type='password'],
.mobile select {
  height: 44px;
  font-size: 16px;
}

.mobile .choices label {
  min-height: 44px;
}

.mobile button {
  min-height: 44px;
}
</style>
