// ホーム画面のアイコン（GuiDesign.md 2.7.2）を、原本の SVG から PNG へ書き出す。
//
//   node client/scripts/render-icons.mjs
//
// **原本（client/icons/pb-icon.svg）を直したときだけ手で走らせ、出力をコミットする。**
// ビルドのたびには走らせない（ブラウザを要するため）。書き出しは e2e と同じ Playwright の Chromium で行う。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const svg = readFileSync(join(root, 'icons/pb-icon.svg'), 'utf8')

/** 出力先（client/public/ 配下。Vite が dist/ の直下へそのまま写す）と1辺の大きさ */
const OUTPUTS = [
  ['public/icon-192.png', 192],
  ['public/icon-512.png', 512],
  // iOS の apple-touch-icon は 180px（iPhone の @3x）
  ['public/apple-touch-icon.png', 180],
]

const browser = await chromium.launch({ channel: 'chrome' })
try {
  for (const [out, size] of OUTPUTS) {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    await page.setContent(
      `<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    )
    await page.screenshot({ path: join(root, out), omitBackground: false })
    await page.close()
    console.log(`${out} (${size}px)`)
  }
} finally {
  await browser.close()
}
