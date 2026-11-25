/**
 * ホーム画面に追加して全画面で開く（`GuiDesign.md` 2.7.2）。
 *
 * - `theme-color` を、いま描いている `--pb-bg` に合わせる（ライトとダーク、ベース色相で変わる）
 * - 全画面（ホーム画面から開いた）かどうかを判定する
 * - 「その他」の先頭に出す追加の案内を、どの端末の手順で出すか・閉じたかを持つ
 */

/** 追加の案内を閉じたか。その端末のブラウザにだけ保存する（`pb.view_mode` と同じ置き場） */
export const INSTALL_HINT_KEY = 'pb.install_hint_dismissed'

export type InstallPlatform = 'ios' | 'android' | 'other'

/**
 * ホーム画面から全画面で開いているか。
 * iOS の古い Safari は `display-mode` を持たず、`navigator.standalone` だけで分かる。
 */
export function isStandalone(): boolean {
  if (window.matchMedia('(display-mode: standalone)').matches) return true
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
}

/**
 * 追加の手順をどの端末の形で出すか。
 * **iPadOS の Safari は Mac と同じ UA を名乗る**ので、タッチ点の数で iPad と見分ける。
 */
export function installPlatform(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): InstallPlatform {
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios'
  if (/Macintosh/.test(ua) && touchPoints > 1) return 'ios'
  if (/Android/.test(ua)) return 'android'
  return 'other'
}

export function installHintDismissed(): boolean {
  try {
    return localStorage.getItem(INSTALL_HINT_KEY) === '1'
  } catch {
    return false
  }
}

export function dismissInstallHint(): void {
  try {
    localStorage.setItem(INSTALL_HINT_KEY, '1')
  } catch {
    // 保存できない（プライベートブラウズなど）ときは、この表示の間だけ閉じる
  }
}

let probe: CanvasRenderingContext2D | null | undefined

/**
 * CSS の色（`oklch(...)` など）を `#rrggbb` にする。
 * `theme-color` は端末によって解釈できる色の書き方が違うため、どの端末も読める形にそろえる。
 */
function toHex(color: string): string | null {
  if (probe === undefined) probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!probe) return null
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = '#000'
  probe.fillStyle = color
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
}

/**
 * `theme-color` を、いまの画面の背景（`--pb-bg`）に合わせる。
 *
 * `index.html` には OS の設定で切り替わる2本（`media` つき）を置いてある。起動後は利用者が選んだ
 * テーマ（OS と違うこともある）に従わせるため、**1本にまとめて `media` を外す。**
 */
export function syncThemeColor(): void {
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
  if (metas.length === 0) return
  const color = toHex(getComputedStyle(document.body).backgroundColor)
  if (!color) return
  const [first, ...rest] = Array.from(metas)
  for (const m of rest) m.remove()
  first.removeAttribute('media')
  first.content = color
}
