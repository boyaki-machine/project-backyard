/**
 * ダイアログの一覧の機械検査（`Testing.md` 6.3「アクセシビリティ」）。
 * 走らせ方：`cd client && npm run test:unit`（`make test` も走らせる）。
 *
 * **フォーカスの扱い（最初の入力へ置く・Tab を中で回す・Esc で閉じる・閉じたら開いた要素へ戻す）は
 * `Modal.vue` に集めてある**（`GuiDesign.md` 9.2）。土台の約束は `e2e/dialog-keys.spec.ts` が確かめる。
 * したがって、Modal を通るダイアログは土台の試験で守られ、**通らないダイアログだけが個別の試験を要る。**
 *
 * この試験は、`role="dialog"`（`alertdialog`・`<dialog>` を含む）を属性として持つ `.vue` が、下の一覧の外に
 * 増えたら落ちる。増やすなら、Modal を通すか、一覧に足して個別の e2e を書く。
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../src/', import.meta.url))

/** Modal を通らないダイアログと、それを確かめている e2e */
const OWN_DIALOGS: Record<string, string> = {
  'components/Modal.vue': '土台。e2e/dialog-keys.spec.ts（名指しの5種とパスキー）',
  'components/PlannedPeriodFilter.vue': '予定期間のパネル。e2e/dialog-keys.spec.ts',
  'components/mobile/BottomSheet.vue': 'モバイルのシート。e2e/mobile/parts.spec.ts',
  'components/mobile/MobileTicketDetail.vue': 'モバイルの詳細の編集欄。e2e/mobile/ticket-detail.spec.ts',
  'pages/MobileDocsPage.vue': 'モバイルの文書の編集欄。e2e/mobile/docs.spec.ts',
}

/** テンプレートの属性として書かれたダイアログ（`'[role="dialog"]'` のようなセレクタの文字列は数えない） */
const DIALOG_ATTR = /\srole="(?:alert)?dialog"|<dialog[\s>]/

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return vueFiles(p)
    return e.name.endsWith('.vue') ? [p] : []
  })
}

describe('ダイアログの一覧', () => {
  const files = vueFiles(SRC)
  const dialogs = files.filter((f) => DIALOG_ATTR.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f).split('\\').join('/'))

  it('role="dialog" を持つ部品は、Modal と一覧に載せた自前のものだけ', () => {
    const unknown = dialogs.filter((f) => !(f in OWN_DIALOGS))
    assert.deepEqual(unknown, [], `一覧に無いダイアログ：Modal を通すか、OWN_DIALOGS に足して個別の e2e を書く`)
  })

  it('一覧に載せたものは、いまも role="dialog" を持つ（消えたら一覧から外す）', () => {
    const gone = Object.keys(OWN_DIALOGS).filter((f) => !dialogs.includes(f))
    assert.deepEqual(gone, [])
  })

  it('Modal を通るダイアログは1つ以上ある（数え方が空振りしていない）', () => {
    const users = files.filter((f) => /<(?:Modal|ConfirmDialog)\b/.test(readFileSync(f, 'utf8')))
    assert.ok(users.length > 30, `Modal を使う部品が ${users.length} 件しか見つからない`)
  })
})
