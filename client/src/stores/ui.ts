import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { syncThemeColor } from '../lib/homeScreen'

/**
 * 画面の見た目に関する設定（GuiDesign.md 7.1 の ui ストア）。
 *
 * テーマとベース色相（8.11）に加えて、メニューの折りたたみ状態（2.3.3）と
 * 集中モード（2.3.2）を持つ。**集中モードは保存しない**（リロードで解除する）。
 *
 * **保存先は localStorage と app_user の両方**（8.11）。localStorage だけでは
 * 端末をまたげず、サーバだけでは応答が届くまでの間に既定のテーマで一瞬描画される。
 *
 *   起動時   `GET /me` の値を正とし、localStorage へ写す（syncFromServer）
 *   描画前   localStorage の値で先に `<html>` を塗る（init）
 *   切替時   即座に反映 → localStorage → `PATCH /me`（setTheme / setHue）
 *
 * **サーバへの保存に失敗しても画面の見た目は戻さない。** 見た目は既に
 * 変わっており、そこだけ巻き戻すと「押したのに戻った」という挙動になる。
 * 失敗は呼び出し側（自分の設定画面）が受け取って、その場に出す（6.4）。
 */

/** テーマの選択値。既定は「システムに従う」（GuiDesign.md 8.11） */
export type ThemePreference = 'system' | 'light' | 'dark'

/** ベース色相。既定はブルー（GuiDesign.md 8.3） */
export type Hue = 'blue' | 'green'

/**
 * 表示モード（GuiDesign.md 2.7.1）。既定は「自動」で、端末から決める。
 * **その端末のブラウザにだけ保存する**——サーバへは送らない（同じ人がスマホと PC を使い分ける）。
 */
export type ViewMode = 'auto' | 'mobile' | 'pc'

/** モバイル表示の構成（2.7.3）。スマホ／iPad 縦は下部タブ、iPad 横は左のレール */
export type MobileLayout = 'phone' | 'tablet-portrait' | 'tablet-landscape'

const THEME_KEY = 'pb.theme'
const HUE_KEY = 'pb.hue'
const MENU_KEY = 'pb.menu_collapsed'
const VIEW_MODE_KEY = 'pb.view_mode'

const DARK_QUERY = '(prefers-color-scheme: dark)'

/**
 * ブレークポイント（GuiDesign.md 2.4）。
 *
 * - 1280px 以上：展開が既定
 * - 768〜1279px：折りたたみが既定
 * - 768px 未満：メニューは非表示。☰ を左上に浮遊表示する（この幅でのみ案B）
 */
const WIDE_QUERY = '(min-width: 1280px)'
const NARROW_QUERY = '(max-width: 767px)'

/**
 * モバイル表示の判定（GuiDesign.md 2.7.1）。**タッチの端末（`pointer: coarse`）で、
 * 画面の短辺が 1024px 未満**ならモバイル表示、600px 未満ならスマホとする。
 * 2.4 の幅の規則は、タッチでない端末で窓を狭めたときにだけ効く。
 */
const COARSE_QUERY = '(pointer: coarse)'
const MOBILE_SHORT_SIDE = 1024
const PHONE_SHORT_SIDE = 600

function readViewMode(): ViewMode {
  const v = localStorage.getItem(VIEW_MODE_KEY)
  return v === 'mobile' || v === 'pc' || v === 'auto' ? v : 'auto'
}

function readTheme(): ThemePreference {
  const v = localStorage.getItem(THEME_KEY)
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
}

function readHue(): Hue {
  const v = localStorage.getItem(HUE_KEY)
  return v === 'green' || v === 'blue' ? v : 'blue'
}

/** 利用者が明示的に選んだ折りたたみ状態。未選択なら null で、幅から決める */
function readMenuCollapsed(): boolean | null {
  const v = localStorage.getItem(MENU_KEY)
  if (v === 'true') return true
  if (v === 'false') return false
  return null
}

export const useUiStore = defineStore('ui', () => {
  const theme = ref<ThemePreference>('system')
  const hue = ref<Hue>('blue')

  /** null は「利用者が選んでいない」。この間は幅の変化に追随する（2.4） */
  const menuChoice = ref<boolean | null>(null)
  /** 画面幅が 1280px 以上か */
  const wide = ref(true)
  /** 画面幅が 768px 未満か。この幅ではメニューをオーバーレイにする（2.4） */
  const narrow = ref(false)
  /** 768px 未満でオーバーレイを開いているか。リロードで解除する（保存しない） */
  const overlayOpen = ref(false)

  /**
   * 集中モード（2.3.2）。メニューを 0px まで畳む一時的な表示状態で、**保存しない**。
   * 768px 未満では入れない（譲る幅が無い）。
   */
  const focusMode = ref(false)
  /** 集中モード中に、左端への接近でメニューを重ねて出しているか */
  const focusPeek = ref(false)

  /** 表示モードの選択（2.7.1）。`pb.view_mode` */
  const viewMode = ref<ViewMode>('auto')
  /** タッチの端末か（`pointer: coarse`） */
  const coarse = ref(false)
  /** いまの画面の幅と高さ。開いたときと、向き・大きさが変わったときに測り直す */
  const viewport = ref({ w: 1280, h: 800 })

  const shortSide = computed(() => Math.min(viewport.value.w, viewport.value.h))

  /** モバイル表示（`MobileShell`）で出すか */
  const mobile = computed(() => {
    if (viewMode.value === 'mobile') return true
    if (viewMode.value === 'pc') return false
    return coarse.value && shortSide.value < MOBILE_SHORT_SIDE
  })

  /**
   * モバイル表示の構成。**手動で `モバイル` を選んだ PC でも同じ規則で決める**
   * （短辺 600px 未満はスマホ、それ以上は向きで縦と横を分ける）。
   */
  const mobileLayout = computed<MobileLayout>(() => {
    if (shortSide.value < PHONE_SHORT_SIDE) return 'phone'
    return viewport.value.w > viewport.value.h ? 'tablet-landscape' : 'tablet-portrait'
  })

  /** 横に持っているか（スマホの横持ちでガント・タイムラインの下部タブを隠す。2.7.3） */
  const landscape = computed(() => viewport.value.w > viewport.value.h)

  function setViewMode(next: ViewMode) {
    viewMode.value = next
    localStorage.setItem(VIEW_MODE_KEY, next)
    // モバイル表示に集中モードは無い（メニューを畳む操作がそもそも無い）
    if (mobile.value) exitFocus()
  }

  function measureViewport() {
    viewport.value = { w: window.innerWidth, h: window.innerHeight }
  }

  let focusGeneration = 0
  // このモードが開始した全画面だけを解除する（要求中も所有を記録する）。
  let fullscreenOwner: number | null = null

  function releaseFullscreen() {
    if (fullscreenOwner === null || document.fullscreenElement !== document.documentElement) return
    fullscreenOwner = null
    void document.exitFullscreen().catch(() => { /* ブラウザが先に解除した場合もある */ })
  }

  function enterFocus(fullscreen = false) {
    if (narrow.value) return
    focusMode.value = true
    focusPeek.value = false
    const generation = ++focusGeneration
    const root = document.documentElement
    if (!fullscreen || !document.fullscreenEnabled || !root.requestFullscreen || document.fullscreenElement) return
    fullscreenOwner = generation
    // ユーザー操作の有効期間内に直接要求する。非対応・拒否時はメニューだけ畳む。
    void root.requestFullscreen({ navigationUI: 'hide' }).then(() => {
      if (fullscreenOwner === generation && focusGeneration !== generation) releaseFullscreen()
    }).catch(() => {
      if (fullscreenOwner === generation) fullscreenOwner = null
    })
  }

  function exitFocus() {
    ++focusGeneration
    focusMode.value = false
    focusPeek.value = false
    releaseFullscreen()
  }

  function onFullscreenChange() {
    if (fullscreenOwner === null || document.fullscreenElement === document.documentElement) return
    fullscreenOwner = null
    exitFocus()
  }

  /** ガントのボタンとショートカットだけ fullscreen を指定する */
  function toggleFocus(fullscreen = false) {
    if (focusMode.value) exitFocus()
    else enterFocus(fullscreen)
  }

  /** メニューを折りたたんで表示するか（アイコンレールのみ 56px） */
  const menuCollapsed = computed(() => menuChoice.value ?? !wide.value)

  /** 折りたたみ／展開を切り替える。`[`（9.1）とトグルボタン（2.3）から呼ぶ */
  function toggleMenu() {
    if (narrow.value) {
      overlayOpen.value = !overlayOpen.value
      return
    }
    const next = !menuCollapsed.value
    menuChoice.value = next
    localStorage.setItem(MENU_KEY, String(next))
  }

  function closeOverlay() {
    overlayOpen.value = false
  }

  /** system を実際の light / dark へ解決する */
  function resolvedTheme(): 'light' | 'dark' {
    if (theme.value !== 'system') return theme.value
    return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
  }

  /**
   * <html> の属性へ反映する。
   * tokens.css は [data-theme="dark"] と [data-hue="green"] だけを見ており、
   * 差し替えは属性の付け替えで完結する（再読み込みを要しない。GuiDesign.md 8.11）。
   */
  function apply() {
    const root = document.documentElement
    root.dataset.theme = resolvedTheme()
    root.dataset.hue = hue.value
    // 端末のステータスバーやアドレスバーの色を、画面の背景にそろえる（2.7.2）
    syncThemeColor()
  }

  /**
   * テーマを切り替える。**サーバへは送らない。**
   *
   * メインメニューのユーザーメニュー（4.2）と自分の設定（5.8）の両方から
   * 呼ばれるが、`PATCH /me` を投げるかどうかは呼び出し側が決める——
   * `syncFromServer` が起動時に呼ぶ経路でも同じ関数を通るため、ここで
   * 送ると読み込んだ直後に書き戻すことになる。
   */
  function setTheme(next: ThemePreference) {
    theme.value = next
    localStorage.setItem(THEME_KEY, next)
    apply()
  }

  function setHue(next: Hue) {
    hue.value = next
    localStorage.setItem(HUE_KEY, next)
    apply()
  }

  /**
   * `GET /me` の値を反映する（`GuiDesign.md` 8.11）。
   *
   * **サーバ側を正とする。** 別の端末で変えた設定がこちらにも効くように
   * するのが 8.11 の目的であり、localStorage は描画のちらつきを防ぐための
   * 写しにすぎない。
   *
   * `null`（エージェント。`ApiDesign.md` 6.1 で app_user を持たない）や
   * 未知の値は無視して、いま表示している設定を保つ。
   */
  function syncFromServer(nextTheme: string | null, nextHue: string | null) {
    if (nextTheme === 'light' || nextTheme === 'dark' || nextTheme === 'system') {
      setTheme(nextTheme)
    }
    if (nextHue === 'blue' || nextHue === 'green') {
      setHue(nextHue)
    }
  }

  /** 起動時に一度だけ呼ぶ（main.ts） */
  function init() {
    document.addEventListener('fullscreenchange', onFullscreenChange)
    theme.value = readTheme()
    hue.value = readHue()
    apply()

    // 「システムに従う」を選んでいる間は、OS 側の切替に追随する。
    window.matchMedia(DARK_QUERY).addEventListener('change', () => {
      if (theme.value === 'system') apply()
    })

    menuChoice.value = readMenuCollapsed()

    viewMode.value = readViewMode()
    // **タッチかどうかは開いたときに1回だけ読む**（2.7.1）。途中でポインタが変わっても
    // （タッチ画面つきの PC で指を使った、など）シェルを差し替えない——開いているダイアログや
    // 書きかけの入力ごと画面が作り直されるため。向きの変化では、短辺と向きだけを測り直す
    coarse.value = window.matchMedia(COARSE_QUERY).matches
    measureViewport()
    // 向きの変化は resize でも届くが、iOS は orientationchange の後に寸法が確定することがある
    window.addEventListener('resize', measureViewport)
    window.addEventListener('orientationchange', measureViewport)

    const wideMq = window.matchMedia(WIDE_QUERY)
    const narrowMq = window.matchMedia(NARROW_QUERY)
    wide.value = wideMq.matches
    narrow.value = narrowMq.matches
    wideMq.addEventListener('change', (e) => {
      wide.value = e.matches
    })
    narrowMq.addEventListener('change', (e) => {
      narrow.value = e.matches
      if (!e.matches) overlayOpen.value = false
      // 集中モードのまま 768px 未満へ狭めたら解除する（2.3.2）
      if (e.matches) exitFocus()
    })
  }

  return {
    theme,
    hue,
    resolvedTheme,
    setTheme,
    setHue,
    syncFromServer,
    menuCollapsed,
    narrow,
    overlayOpen,
    toggleMenu,
    closeOverlay,
    focusMode,
    focusPeek,
    enterFocus,
    exitFocus,
    toggleFocus,
    viewMode,
    setViewMode,
    mobile,
    mobileLayout,
    landscape,
    init,
  }
})
