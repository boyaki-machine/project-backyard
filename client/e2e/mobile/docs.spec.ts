import { expect, test, type Page, type Request } from '@playwright/test'

import { layoutOf, mockSession, shot } from './fixtures'

/**
 * Docs のモバイル表示（GuiDesign.md 2.7.5「Docs」）。6端末に流す。
 *
 * - 一覧から本文へ進む（iPad 横は一覧 390px と本文を並べる）
 * - 本文は 16px。表は表の中だけで横にスクロールし、ページは横に動かない
 * - 目次はシート。押すとその見出しへ移る
 * - 編集は全画面のエディタ（doc.edit）。If-Match を付けて送り、409 でも書いた内容を残す
 */

const KEY = 'demo'

const WIDE_TABLE = [
  '| 種別 | ブランチ | マージ前に打つ | 補足 | 例 | 置き場 |',
  '|---|---|---|---|---|---|',
  '| 手順外の機能実装 | `feature/pb-<番号>-<英小文字スラッグ>` | `make bump-minor` | 機能を足すとき | `feature/pb-402-mobile-timeline` | `../ProjectBackyard-pb-<番号>` |',
  '| 不具合修正など | `fix/pb-<番号>-<英小文字スラッグ>` | `make bump-build` | 機能を変えないとき | `fix/pb-355-gantt-drag-snap` | `../ProjectBackyard-pb-<番号>` |',
].join('\n')

const para = (n: number) => Array.from({ length: n }, (_, i) => `段落 ${i + 1}。誰が作業しても同じであるべきことを書く。個人の好みは書かない。`).join('\n\n')

const RULES_BODY = [
  '誰が作業しても同じであるべきことを書く。',
  '## 実装の前に',
  para(14),
  '## 作業の単位',
  para(14),
  '### 束ねるとき',
  para(8),
  '## ブランチとバージョン',
  WIDE_TABLE,
  // 見出しの後ろも長くする（画面の高い iPad でも、見出しを上端まで送れるように）
  para(20),
].join('\n\n')

interface D {
  path: string
  title: string
  body: string
  classification: 'general' | 'internal' | 'restricted'
  version: number
}

interface Backend {
  docs: D[]
  patches: Request[]
  conflictNext: () => void
}

async function mockDocs(page: Page): Promise<Backend> {
  const docs: D[] = [
    { path: 'rules', title: '規約', body: RULES_BODY, classification: 'general', version: 1 },
    { path: 'rules/naming', title: '命名', body: '## テーブル\n\n単数形にする。', classification: 'general', version: 1 },
    { path: 'vision', title: '価値観・世界観', body: '書かれていない事態の拠りどころ。', classification: 'general', version: 3 },
    { path: 'knowhow', title: 'ノウハウ', body: '内部の知見。', classification: 'internal', version: 2 },
  ]
  const patches: Request[] = []
  let conflict = false
  const slug = (p: string) => p.split('/').pop()!
  const item = (d: D): Record<string, unknown> => ({
    id: `id-${d.path}`, path: d.path, slug: slug(d.path), title: d.title, sort_order: 10, pack_mode: 'full',
    classification: d.classification, version: d.version, updated_at: 1787976720000,
    children: docs.filter((c) => c.path.startsWith(`${d.path}/`) && !c.path.slice(d.path.length + 1).includes('/')).map(item),
  })
  const full = (d: D) => ({
    ...item(d), parent_path: d.path.includes('/') ? d.path.slice(0, d.path.lastIndexOf('/')) : null, body_md: d.body, outline: [],
    created_by: null, updated_by: { id: 'u2', kind: 'user', display_name: '田中' }, created_at: 1787976720000,
  })
  await page.route(`**/api/v1/projects/${KEY}/docs**`, async (route) => {
    const req = route.request()
    const path = decodeURIComponent(new URL(req.url()).pathname).replace(`/api/v1/projects/${KEY}/docs`, '')
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === '' || path === '/') {
      return reply({
        classifications: [
          { key: 'general', label: '一般', editable: true, hidden_from: [] },
          { key: 'internal', label: '内部', editable: true, hidden_from: [] },
          { key: 'restricted', label: '限定', editable: false, hidden_from: [] },
        ],
        default_classification: 'general',
        items: docs.filter((d) => !d.path.includes('/')).map(item),
      })
    }
    const d = docs.find((x) => `/${x.path}` === path)
    if (!d) return reply({ error: { code: 'not_found', message: '文書が見つかりません', details: [] } }, 404)
    if (req.method() === 'PATCH') {
      patches.push(req)
      if (conflict) {
        conflict = false
        d.body = `${d.body}\n\n他の人が足した段落。`
        d.version++
        return reply({ error: { code: 'conflict', message: '他の人が先に更新しました', details: [] } }, 409)
      }
      const body = req.postDataJSON() as { body_md?: string }
      if (body.body_md !== undefined) d.body = body.body_md
      d.version++
    }
    return reply(full(d))
  })
  return { docs, patches, conflictNext: () => (conflict = true) }
}

async function open(page: Page, path = '', perms: string[] = ['doc.edit']): Promise<Backend> {
  await mockSession(page, { projectPermissions: perms })
  const backend = await mockDocs(page)
  await page.goto(`/p/${KEY}/docs${path === '' ? '' : `/${path}`}`)
  await expect(page.getByTestId('mobile-docs')).toBeVisible()
  return backend
}

test('一覧から本文へ進む。木の並びのまま字下げし、一般以外には区分の札を出す', async ({ page }, testInfo) => {
  await open(page)
  const list = page.getByTestId('docs-list')
  await expect(list.locator('button.row')).toHaveCount(4)
  await expect(list.locator('button.row .t')).toHaveText(['規約', '命名', '価値観・世界観', 'ノウハウ'])
  // 子は字下げする
  const pad = async (p: string) => page.getByTestId(`docs-row-${p}`).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))
  expect((await pad('rules/naming')) - (await pad('rules'))).toBe(16)
  await expect(page.getByTestId('docs-row-knowhow')).toContainText('内部')
  await shot(page, testInfo, 'docs-list')

  await page.getByTestId('docs-row-rules').click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs/rules$`))
  await expect(page.getByTestId('docs-title')).toHaveText('規約')
  await expect(page.getByTestId('docs-meta')).toContainText('v1')
  await expect(page.getByTestId('docs-meta')).toContainText('田中')
  // 本文は 16px
  expect(await page.getByTestId('docs-body').evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
  // 配下の文書から子へ進める
  await page.getByTestId('docs-children').getByRole('button', { name: /命名/ }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs/rules/naming$`))
  await expect(page.getByTestId('docs-title')).toHaveText('命名')

  if (layoutOf(page) === 'tablet-landscape') {
    // iPad 横は一覧（390px）と本文を並べ、開いている行に印を付ける
    await expect(page.getByTestId('docs-list')).toBeVisible()
    expect((await page.getByTestId('docs-list').boundingBox())!.width).toBeCloseTo(390, 0)
    await expect(page.getByTestId('docs-row-rules/naming')).toHaveAttribute('aria-current', 'page')
  } else {
    await expect(page.getByTestId('docs-list')).toBeHidden()
    // 戻ると1つ前の文書、もう1回で一覧へ
    await page.getByTestId('mobile-back').click()
    await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs/rules$`))
    await expect(page.getByTestId('docs-title')).toHaveText('規約')
    await page.getByTestId('mobile-back').click()
    await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs$`))
    await expect(page.getByTestId('docs-list')).toBeVisible()
  }
})

test('表は表の中だけで横にスクロールし、ページ全体は横に動かない', async ({ page }, testInfo) => {
  await open(page, 'rules')
  const box = page.getByTestId('docs-body').locator('.table-scroll')
  await expect(box).toHaveCount(1)
  await box.scrollIntoViewIfNeeded()
  // 表は箱より広く、箱の中で横に送れる
  expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  await box.evaluate((el) => (el.scrollLeft = 80))
  expect(await box.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  // 本文もページも横にはみ出さない
  expect(await page.getByTestId('docs-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  await shot(page, testInfo, 'docs-table')
})

test('目次はシートで出し、押すとその見出しへ移る', async ({ page }, testInfo) => {
  await open(page, 'rules')
  const target = page.getByTestId('docs-body').getByRole('heading', { name: 'ブランチとバージョン' })
  await expect(target).not.toBeInViewport()
  await page.getByTestId('docs-toc').click()
  const sheet = page.getByTestId('docs-toc-sheet')
  await expect(sheet.getByRole('button')).toHaveText(['実装の前に', '作業の単位', '束ねるとき', 'ブランチとバージョン'])
  // 深い見出しは字下げする
  const indent = async (name: string) => sheet.getByRole('button', { name }).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))
  expect((await indent('束ねるとき')) - (await indent('作業の単位'))).toBe(14)
  await shot(page, testInfo, 'docs-toc')
  await sheet.getByRole('button', { name: 'ブランチとバージョン' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(target).toBeInViewport()
  // 見出しが画面の上の方（上部バーの下）に来る。下の端に覗くだけではない
  const top = (await target.boundingBox())!.y
  expect(top).toBeLessThan(page.viewportSize()!.height / 3)
})

test('編集は全画面のエディタ。If-Match と更新理由を付けて送り、本文と版が変わる', async ({ page }, testInfo) => {
  const backend = await open(page, 'vision')
  await page.getByTestId('docs-edit').click()
  const editor = page.getByTestId('docs-editor')
  await expect(editor).toBeVisible()
  const body = page.getByTestId('docs-editor-body')
  await expect(body).toHaveValue('書かれていない事態の拠りどころ。')
  // 入力欄は 16px（iOS が拡大しない）
  expect(await body.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
  await body.fill('書かれていない事態の拠りどころ。\n\n## 追記\n\nモバイルから足した。')
  await page.getByTestId('docs-editor-reason').fill('追記')
  await shot(page, testInfo, 'docs-editor')
  await page.getByTestId('docs-editor-save').click()
  await expect(editor).toHaveCount(0)
  expect(backend.patches).toHaveLength(1)
  expect(backend.patches[0].headers()['if-match']).toBe('"3"')
  expect(backend.patches[0].postDataJSON()).toEqual({ body_md: '書かれていない事態の拠りどころ。\n\n## 追記\n\nモバイルから足した。', change_reason: '追記' })
  await expect(page.getByTestId('docs-body')).toContainText('モバイルから足した。')
  await expect(page.getByTestId('docs-meta')).toContainText('v4')
})

test('変えずに保存しても送らない。キャンセルでも送らない', async ({ page }) => {
  const backend = await open(page, 'vision')
  await page.getByTestId('docs-edit').click()
  await page.getByTestId('docs-editor-save').click()
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  await page.getByTestId('docs-edit').click()
  await page.getByTestId('docs-editor-body').fill('書き換えた')
  await page.getByTestId('docs-editor-cancel').click()
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  expect(backend.patches).toHaveLength(0)
  await expect(page.getByTestId('docs-body')).toContainText('拠りどころ')
})

test('他の人が先に更新したら（409）、書いた内容を残して知らせ、最新を読み込める', async ({ page }) => {
  const backend = await open(page, 'vision')
  backend.conflictNext()
  await page.getByTestId('docs-edit').click()
  await page.getByTestId('docs-editor-body').fill('自分の書きかけ')
  await page.getByTestId('docs-editor-save').click()
  await expect(page.getByTestId('docs-editor-error')).toContainText('他の人がこの文書を更新しました')
  await expect(page.getByTestId('docs-editor-body')).toHaveValue('自分の書きかけ')
  await page.getByTestId('docs-editor-reload').click()
  await expect(page.getByTestId('docs-editor-body')).toHaveValue(/他の人が足した段落。/)
  await expect(page.getByTestId('docs-editor-error')).toHaveCount(0)
  // 取り直した版で送り直せる
  await page.getByTestId('docs-editor-save').click()
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
})

test('doc.edit を持たない人には編集の入口を出さない', async ({ page }) => {
  await open(page, 'vision', [])
  await expect(page.getByTestId('docs-doc')).toBeVisible()
  await expect(page.getByTestId('docs-edit')).toHaveCount(0)
  // 見出しの無い文書には目次を出さない
  await expect(page.getByTestId('docs-toc')).toHaveCount(0)
})

// ── 書きかけのまま離れるとき（GuiDesign.md 5.10）─────────────────────

/**
 * アプリのルータで移る（画面の中の移動と同じ経路）。iPad 横は一覧から本文を replace で開くので、
 * どの端末でも「一覧 → 本文」の履歴を同じに作るためにルータを直に呼ぶ。戻るは本物のブラウザの戻る
 */
async function routerPush(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    const app = (document.querySelector('#app') as unknown as { __vue_app__: { config: { globalProperties: { $router: { push: (p: string) => Promise<unknown> } } } } }).__vue_app__
    void app.config.globalProperties.$router.push(to)
  }, path)
}

/**
 * 一覧から別の文書を開くのと同じ経路で移る（`MobileDocsPage.vue` の `openDoc`：iPad 横は replace、ほかは push）。
 * **編集中は全画面のエディタが一覧を覆うので、画面の行は押せない**。ルータを直に呼ぶ
 */
async function openDocLikeList(page: Page, path: string): Promise<void> {
  const replace = layoutOf(page) === 'tablet-landscape'
  await page.evaluate(({ to, replace }) => {
    const app = (document.querySelector('#app') as unknown as { __vue_app__: { config: { globalProperties: { $router: { push: (p: string) => Promise<unknown>; replace: (p: string) => Promise<unknown> } } } } }).__vue_app__
    const router = app.config.globalProperties.$router
    void (replace ? router.replace(to) : router.push(to))
  }, { to: path, replace })
}

/**
 * 確認ダイアログが一度でも出たかを数え始める。**ログイン画面へ移ると Docs の部品ごと外れる**（App.vue はシェルを外す）ので、
 * 移った後の画面で「出ていない」を見ても、出てから消えた場合と見分けられない
 */
async function countLeaveDialogs(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { __leaveShown: number }
    w.__leaveShown = 0
    let shown = false
    new MutationObserver(() => {
      const now = [...document.querySelectorAll('[role="dialog"]')].some((d) => d.textContent?.includes('保存していない変更があります'))
      if (now && !shown) w.__leaveShown++
      shown = now
    }).observe(document.body, { childList: true, subtree: true })
  })
  return () => page.evaluate(() => (window as unknown as { __leaveShown: number }).__leaveShown)
}

/** 一覧 → 本文（vision）の履歴を作り、エディタを開く */
async function openEditorWithHistory(page: Page): Promise<Backend> {
  const backend = await open(page)
  await routerPush(page, `/p/${KEY}/docs/vision`)
  await expect(page.getByTestId('docs-title')).toHaveText('価値観・世界観')
  await page.getByTestId('docs-edit').click()
  await expect(page.getByTestId('docs-editor')).toBeVisible()
  return backend
}

const leaveDialog = (page: Page) => page.getByRole('dialog', { name: '保存していない変更があります' })

test('書きかけ：編集を開いただけ・キャンセルの後は、端末の戻るで確かめずに移る', async ({ page }) => {
  await openEditorWithHistory(page)
  await page.goBack()
  // 移ったときだけエディタが閉じる（判定を待つ間もアドレス欄は先に変わるので、URL では見ない）
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  await expect(page.getByTestId('docs-title')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs$`))
  await expect(leaveDialog(page)).toHaveCount(0)

  await routerPush(page, `/p/${KEY}/docs/vision`)
  await page.getByTestId('docs-edit').click()
  await page.getByTestId('docs-editor-body').fill('書き換えた')
  await page.getByTestId('docs-editor-cancel').click()
  await page.goBack()
  // 移ったときだけエディタが閉じる（判定を待つ間もアドレス欄は先に変わるので、URL では見ない）
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  await expect(page.getByTestId('docs-title')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs$`))
  await expect(leaveDialog(page)).toHaveCount(0)
})

test('書きかけ：端末の戻るで確かめる。［編集を続ける］で残り、［破棄して移る］で移る', async ({ page }, testInfo) => {
  const backend = await openEditorWithHistory(page)
  await page.getByTestId('docs-editor-body').fill('書きかけの本文')
  await page.goBack()
  const dialog = leaveDialog(page)
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('破棄して移りますか')
  // 既定のフォーカスは［編集を続ける］（誤って Enter を押しても何も失わない側）
  await expect(dialog.getByRole('button', { name: '編集を続ける' })).toBeFocused()
  await shot(page, testInfo, 'docs-leave-confirm')

  await dialog.getByRole('button', { name: '編集を続ける' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs/vision$`))
  await expect(page.getByTestId('docs-editor-body')).toHaveValue('書きかけの本文')

  await page.goBack()
  await leaveDialog(page).getByRole('button', { name: '破棄して移る' }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs$`))
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  expect(backend.patches).toHaveLength(0)
})

test('書きかけ：更新理由だけを書いても確かめる。同じ文書の URL（# だけ変わる）では確かめず、エディタも閉じない', async ({ page }) => {
  await openEditorWithHistory(page)
  await page.getByTestId('docs-editor-reason').fill('理由だけ')
  await page.evaluate(() => { location.hash = '#x' })
  await expect(page).toHaveURL(/#x$/)
  await expect(leaveDialog(page)).toHaveCount(0)
  await expect(page.getByTestId('docs-editor-reason')).toHaveValue('理由だけ')
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs/vision$`))
  await expect(leaveDialog(page)).toHaveCount(0)
  await page.goBack()
  await expect(leaveDialog(page)).toBeVisible()
  await leaveDialog(page).getByRole('button', { name: '編集を続ける' }).click()
})

test('書きかけ：保存を送っている間に戻ると、送り終えてから判定する（通れば確かめずに移る）', async ({ page }) => {
  const backend = await openEditorWithHistory(page)
  // 保存の応答を遅らせる（後から足した route が先に当たる）
  await page.route(`**/api/v1/projects/${KEY}/docs/vision`, async (route) => {
    if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 800))
    await route.fallback()
  })
  await page.getByTestId('docs-editor-body').fill('送っている本文')
  await page.getByTestId('docs-editor-save').click()
  await page.goBack()
  // **ブラウザの戻るは、ルータが判定する前にアドレス欄を変える。** URL ではなく、送り終えた後の画面で見る
  await expect.poll(() => backend.patches.length).toBe(1)
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  await expect(page.getByTestId('docs-list')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs$`))
  await expect(leaveDialog(page)).toHaveCount(0)
  expect(backend.docs.find((d) => d.path === 'vision')!.body).toBe('送っている本文')
})

test('書きかけ：409 で書いた内容を残している間は確かめる', async ({ page }) => {
  const backend = await openEditorWithHistory(page)
  backend.conflictNext()
  await page.getByTestId('docs-editor-body').fill('自分の書きかけ')
  await page.getByTestId('docs-editor-save').click()
  await expect(page.getByTestId('docs-editor-error')).toContainText('他の人がこの文書を更新しました')
  await page.goBack()
  await expect(leaveDialog(page)).toBeVisible()
  await leaveDialog(page).getByRole('button', { name: '編集を続ける' }).click()
  await expect(page.getByTestId('docs-editor-body')).toHaveValue('自分の書きかけ')
  // 最新を読み込めば書きかけは無いので、確かめずに移る
  await page.getByTestId('docs-editor-reload').click()
  await expect(page.getByTestId('docs-editor-error')).toHaveCount(0)
  await page.goBack()
  // 移ったときだけエディタが閉じる（判定を待つ間もアドレス欄は先に変わるので、URL では見ない）
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  await expect(page.getByTestId('docs-title')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs$`))
  await expect(leaveDialog(page)).toHaveCount(0)
})

test('書きかけ：再読み込みはブラウザの確認（beforeunload）で止める。変えていなければ出ない', async ({ page }) => {
  await openEditorWithHistory(page)
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.type())
    void d.accept()
  })
  await page.reload()
  await expect(page.getByTestId('mobile-docs')).toBeVisible()
  expect(dialogs, '変えていないのに確かめた').toEqual([])

  await page.getByTestId('docs-edit').click()
  // beforeunload はページに触れた後でないと出ない（ブラウザの約束）。打鍵で書く
  await page.getByTestId('docs-editor-body').click()
  await page.keyboard.type('あ')
  await page.reload()
  await expect(page.getByTestId('mobile-docs')).toBeVisible()
  expect(dialogs).toEqual(['beforeunload'])
})

test('書きかけ：一覧から別の文書を開く（iPad 横は replace）と確かめる。［編集を続ける］で残り、［破棄して移る］で移る', async ({ page }) => {
  const backend = await openEditorWithHistory(page)
  await page.getByTestId('docs-editor-body').fill('書きかけの本文')
  const before = await page.evaluate(() => history.length)

  await openDocLikeList(page, `/p/${KEY}/docs/rules`)
  await expect(leaveDialog(page)).toBeVisible()
  await leaveDialog(page).getByRole('button', { name: '編集を続ける' }).click()
  await expect(leaveDialog(page)).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs/vision$`))
  await expect(page.getByTestId('docs-editor-body')).toHaveValue('書きかけの本文')

  await openDocLikeList(page, `/p/${KEY}/docs/rules`)
  await leaveDialog(page).getByRole('button', { name: '破棄して移る' }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${KEY}/docs/rules$`))
  await expect(page.getByTestId('docs-editor')).toHaveCount(0)
  await expect(page.getByTestId('docs-title')).toHaveText('規約')
  // replace は履歴を積まない（iPad 横）。push は1つ積む
  expect(await page.evaluate(() => history.length)).toBe(before + (layoutOf(page) === 'tablet-landscape' ? 0 : 1))
  expect(backend.patches).toHaveLength(0)
})

test('書きかけ：セッション切れ（API が 401）でログイン画面へ送られるときは確かめない', async ({ page }) => {
  await openEditorWithHistory(page)
  // 保存に 401 を返す（後から足した route が先に当たる）
  await page.route(`**/api/v1/projects/${KEY}/docs/vision`, (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthenticated', message: 'ログインしてください', details: [] } }) })
    : route.fallback())
  await page.getByTestId('docs-editor-body').fill('失効で消える書きかけ')
  const shown = await countLeaveDialogs(page)
  await page.getByTestId('docs-editor-save').click()
  await expect(page).toHaveURL(/\/login\?/)
  await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible()
  expect(await shown(), '確認ダイアログを出した').toBe(0)
})

test('書きかけ：アドレス欄から別の URL を開く・タブを閉じるときはブラウザの確認（beforeunload）', async ({ page }) => {
  await openEditorWithHistory(page)
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.type())
    void d.accept()
  })
  // beforeunload はページに触れた後でないと出ない（ブラウザの約束）。打鍵で書く
  await page.getByTestId('docs-editor-body').click()
  await page.keyboard.type('あ')
  await page.goto(`/p/${KEY}/docs/rules`)
  await expect(page.getByTestId('docs-title')).toHaveText('規約')
  expect(dialogs).toEqual(['beforeunload'])

  await page.getByTestId('docs-edit').click()
  await page.getByTestId('docs-editor-body').click()
  await page.keyboard.type('い')
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => page.isClosed()).toBe(true)
  expect(dialogs).toEqual(['beforeunload', 'beforeunload'])
})
