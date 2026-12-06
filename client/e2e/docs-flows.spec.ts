import { expect, test, type Page } from '@playwright/test'
import { accountEmail, hasPassword, login } from './fixtures/session'
import { retryOn429 } from './fixtures/api'
import { shot } from './mobile/fixtures'

/**
 * 文書（Docs）の作成・編集・移動・削除と、重複・権限・競合・境界値（`GuiDesign.md` 5.10、`ApiDesign.md` 10章。実サーバ）。
 *
 * 区分は `doc-classification.spec.ts`、Markdown の無害化は `markdown-security.spec.ts`、モバイルは `mobile/docs.spec.ts`。
 * **プロジェクトはこの spec で作って最後に消す**（`Development.md` 8.8）。閲覧者（viewer）をメンバーに足して権限を見る。
 *
 * 書きかけのまま離れるとき（5.10）は末尾の describe。保存の送信中・401・ログアウトは `page.route` で応答を遅らせるか差し替えて作る。
 * モバイルの同じ場面はモックの `mobile/docs.spec.ts` で見る。
 */

test.describe.configure({ mode: 'serial' })
test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')

/** 要求本体の上限（`server/internal/httpapi/v1/login.go` の maxRequestBodyBytes） */
const MAX_BODY_BYTES = 1 << 20

let admin: Page
let key = ''

async function api(page: Page, method: 'get' | 'post' | 'patch' | 'delete' | 'put', path: string, data?: unknown, extra: Record<string, string> = {}) {
  const h = { 'X-PB-CSRF': (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value, ...extra }
  return retryOn429(() => page.request[method](`/api/v1${path}`, { headers: h, data }))
}

async function docOf(path: string) {
  const r = await api(admin, 'get', `/projects/${key}/docs/${path}`)
  return { status: r.status(), body: r.ok() ? ((await r.json()) as { version: number; body_md: string | null; title: string; path: string }) : null }
}

const tree = (page: Page) => page.getByRole('navigation', { name: '文書ツリー' }).or(page.locator('[aria-label="文書ツリー"]')).first()

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage()
  await admin.setViewportSize({ width: 1440, height: 900 })
  await login(admin)
  key = `docs${Date.now().toString(36)}${test.info().workerIndex}`
  const made = await api(admin, 'post', '/projects', { key, name: '文書の実サーバ', workflow_template: 'simple' })
  expect(made.status(), await made.text()).toBe(201)
  // 閲覧者をメンバーに足す
  const users = await (await api(admin, 'get', `/admin/users?kind=user&q=${encodeURIComponent(accountEmail('viewer'))}`)).json() as { items: { id: string; email: string }[] }
  const viewer = users.items.find((u) => u.email === accountEmail('viewer'))!
  const put = await api(admin, 'put', `/projects/${key}/members/${viewer.id}`, { roles: ['project_viewer'] })
  expect(put.ok(), await put.text()).toBe(true)
})

test.afterAll(async () => {
  if (!admin || key === '') return
  test.setTimeout(120_000)
  await api(admin, 'post', `/projects/${key}/archive`)
  const removed = await api(admin, 'delete', `/projects/${key}`, { confirm_key: key })
  expect(removed.status(), await removed.text()).toBe(204)
  expect((await retryOn429(() => admin.request.get(`/api/v1/projects/${key}`))).status()).toBe(404)
  await admin.context().close()
})

/** 「+ 文書を追加」から作る。`parent` は親の文書のタイトル */
async function createViaModal(page: Page, title: string, slug: string, parent?: string) {
  await page.getByRole('button', { name: '+ 文書を追加' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: /タイトル/ }).fill(title)
  await dialog.getByRole('textbox', { name: /スラッグ/ }).fill(slug)
  if (parent) await dialog.getByRole('combobox', { name: /親の文書/ }).selectOption({ label: parent })
  return dialog
}

async function editBody(page: Page, text: string) {
  await page.getByRole('button', { name: '編集', exact: true }).click()
  const editor = page.locator('.cm-content').first()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')
  await editor.pressSequentially(text)
}

test.describe('正常系', () => {
  test('作る → 本文を書いて保存 → 木に出る → 子を作る → 移動・改名 → 削除', async () => {
    const page = admin
    await page.goto(`/p/${key}/docs`)
    let dialog = await createViaModal(page, '進め方', 'process')
    await dialog.getByRole('button', { name: '追加', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/p/${key}/docs/process$`))
    await expect(tree(page).getByRole('link', { name: '進め方' })).toBeVisible()

    await editBody(page, '# 進め方\n\n本文の1行目')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('✓ 保存しました')).toBeVisible()
    await page.reload()
    await expect(page.locator('.docs-preview, .docs-body').first()).toContainText('本文の1行目')
    expect((await docOf('process')).body?.body_md).toContain('本文の1行目')

    dialog = await createViaModal(page, '命名', 'naming', '進め方')
    await dialog.getByRole('button', { name: '追加', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/p/${key}/docs/process/naming$`))
    expect((await docOf('process/naming')).status).toBe(200)

    // 移動・改名：子をトップレベルへ出し、スラッグも変える
    await page.getByRole('button', { name: '命名 の操作メニュー' }).first().click()
    await page.getByRole('menuitem', { name: '移動・改名' }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: /スラッグ/ }).fill('naming-rules')
    await dialog.getByRole('combobox', { name: /親の文書/ }).selectOption({ index: 0 })
    await dialog.getByRole('button', { name: /保存|移動/ }).last().click()
    await expect(page).toHaveURL(new RegExp(`/p/${key}/docs/naming-rules$`))
    expect((await docOf('process/naming')).status).toBe(404)
    expect((await docOf('naming-rules')).status).toBe(200)

    // 削除：確認を挟む
    await page.getByRole('button', { name: '命名 の操作メニュー' }).first().click()
    await page.getByRole('menuitem', { name: '削除' }).click()
    const confirm = page.getByRole('dialog')
    await expect(confirm).toContainText('この文書と、その変更履歴が消えます。')
    await confirm.getByRole('button', { name: /削除/ }).last().click()
    await expect(tree(page).getByRole('link', { name: '命名' })).toHaveCount(0)
    expect((await docOf('naming-rules')).status).toBe(404)
  })
})

test.describe('準正常系', () => {
  test('同じ親に同じスラッグは 409 を欄の下に出し、モーダルを閉じない。空の表題は送らない', async () => {
    const page = admin
    await api(admin, 'post', `/projects/${key}/docs`, { slug: 'dup', title: '重複の元' })
    await page.goto(`/p/${key}/docs`)
    const dialog = await createViaModal(page, '', 'dup2')
    await dialog.getByRole('textbox', { name: /タイトル/ }).blur()
    await expect(dialog).toContainText('タイトルを入力してください')
    await dialog.getByRole('textbox', { name: /タイトル/ }).fill('重複')
    await dialog.getByRole('textbox', { name: /スラッグ/ }).fill('dup')
    const sent = page.waitForResponse((r) => r.url().endsWith(`/projects/${key}/docs`) && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: '追加', exact: true }).click()
    expect((await sent).status()).toBe(409)
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.detail, .field-error, [role="alert"]').first()).toBeVisible()
    await dialog.getByRole('button', { name: 'キャンセル' }).click()
  })

  test('閲覧者には編集・追加の入口が出ず、API で書くと 403', async ({ browser }) => {
    await api(admin, 'post', `/projects/${key}/docs`, { slug: 'readonly', title: '読むだけ', body_md: '閲覧者が読む本文' })
    const page = await (await browser.newContext()).newPage()
    await login(page, 'viewer')
    await page.goto(`/p/${key}/docs/readonly`)
    await expect(page.getByText('閲覧者が読む本文')).toBeVisible()
    await expect(page.getByRole('button', { name: '編集', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '+ 文書を追加' })).toHaveCount(0)
    const cur = (await docOf('readonly')).body!
    const patched = await api(page, 'patch', `/projects/${key}/docs/readonly`, { body_md: '書き換え' }, { 'If-Match': `"${cur.version}"` })
    expect(patched.status()).toBe(403)
    expect((await api(page, 'post', `/projects/${key}/docs`, { slug: 'by-viewer', title: '閲覧者の文書' })).status()).toBe(403)
    await page.context().close()
  })

  test('2つのタブで同じ文書を編集し、後から保存した側は 409。書いた内容を残し「最新を読み込む」「別名で保存」を出す', async ({ browser }) => {
    await api(admin, 'post', `/projects/${key}/docs`, { slug: 'race', title: '競合', body_md: '元の本文' })
    const other = await (await browser.newContext({ storageState: await admin.context().storageState() })).newPage()
    await other.setViewportSize({ width: 1440, height: 900 })
    await admin.goto(`/p/${key}/docs/race`)
    await other.goto(`/p/${key}/docs/race`)
    await editBody(admin, 'こちらの書きかけ')
    await editBody(other, '先に保存する本文')
    await other.getByRole('button', { name: '保存', exact: true }).click()
    await expect(other.getByText('✓ 保存しました')).toBeVisible()

    const sent = admin.waitForResponse((r) => r.url().endsWith(`/docs/race`) && r.request().method() === 'PATCH')
    await admin.getByRole('button', { name: '保存', exact: true }).click()
    expect((await sent).status()).toBe(409)
    await expect(admin.locator('.docs-conflict')).toBeVisible()
    await expect(admin.getByRole('button', { name: '最新を読み込む' })).toBeVisible()
    await expect(admin.getByRole('button', { name: '別名で保存' })).toBeVisible()
    // 書いた内容は黙って消えない
    await expect(admin.locator('.cm-content').first()).toContainText('こちらの書きかけ')
    expect((await docOf('race')).body?.body_md).toBe('先に保存する本文')

    await admin.getByRole('button', { name: '最新を読み込む' }).click()
    await expect(admin.locator('.docs-conflict')).toHaveCount(0)
    await expect(admin.getByText('先に保存する本文').first()).toBeVisible()
    await admin.getByRole('button', { name: '取消' }).click().catch(() => undefined)
    await other.context().close()
  })
})

test.describe('境界値と特殊文字', () => {
  test('スラッグ：日本語・大文字・空白は画面で止め、64字は通り 65字は止める。API も 422', async () => {
    const page = admin
    await page.goto(`/p/${key}/docs`)
    const dialog = await createViaModal(page, 'スラッグの境界', 'x')
    const slug = dialog.getByRole('textbox', { name: /スラッグ/ })
    // 65字目は入力欄の v-max-chars で打てない
    await slug.fill('a'.repeat(65))
    await expect(slug).toHaveValue('a'.repeat(64))
    // 題名はサーバと同じくコードポイントで数える：絵文字（サロゲート）でも 200字まで打て、201字目は止まる
    const title = dialog.getByRole('textbox', { name: /タイトル/ })
    await title.fill('😀'.repeat(201))
    expect([...(await title.inputValue())]).toHaveLength(200)
    await title.blur()
    await expect(dialog).not.toContainText('文字以内で入力してください')
    await title.fill('スラッグの境界')
    expect((await api(admin, 'post', `/projects/${key}/docs`, { slug: 'a'.repeat(65), title: 'x' })).status()).toBe(422)
    for (const bad of ['日本語', 'Upper', 'has space', '-lead']) {
      await slug.fill(bad)
      await slug.blur()
      await expect(dialog, bad).toContainText('英小文字・数字・ハイフンのみ')
      expect((await api(admin, 'post', `/projects/${key}/docs`, { slug: bad, title: 'x' })).status(), bad).toBe(422)
    }
    await slug.fill('a'.repeat(64))
    await dialog.getByRole('button', { name: '追加', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/docs/${'a'.repeat(64)}$`))
  })

  test('深い階層（6段）でも木の字下げが木の枠に収まり、URL が段を連ねる', async () => {
    let parent: string | null = null
    for (let i = 1; i <= 6; i++) {
      const r = await api(admin, 'post', `/projects/${key}/docs`, { slug: `lv${i}`, title: `第${i}段の文書のとても長いタイトル`, parent_path: parent })
      expect(r.status(), await r.text()).toBe(201)
      parent = ((await r.json()) as { path: string }).path
    }
    expect(parent).toBe('lv1/lv2/lv3/lv4/lv5/lv6')
    const page = admin
    await page.goto(`/p/${key}/docs/${parent}`)
    const link = tree(page).getByRole('link', { name: /第6段/ })
    await expect(link).toBeVisible()
    const over = await link.evaluate((el) => {
      const t = el.closest('[aria-label="文書ツリー"]')!.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return Math.round(Math.min(r.right, t.right) - t.right) + Math.round(t.left - r.left)
    })
    expect(over).toBeLessThanOrEqual(1)
  })

  test('題名の特殊文字（HTML・絵文字の結合）は木と本文の見出しに文字のまま出て、要素にならない', async () => {
    const title = `<b>太字</b>&"' 👨‍👩‍👧‍👦 𠮷`
    expect((await api(admin, 'post', `/projects/${key}/docs`, { slug: 'tricky', title, body_md: '本文' })).status()).toBe(201)
    const page = admin
    await page.goto(`/p/${key}/docs/tricky`)
    await expect(tree(page).getByRole('link', { name: title })).toHaveText(title)
    expect(await page.evaluate(() => [...document.querySelectorAll('b')].filter((b) => b.textContent === '太字').length)).toBe(0)
  })

  test('本文：上限（1MiB の要求）の手前は保存でき、超えると 400。見出しの多い本文から目次を組む', async () => {
    // **JSON に直した長さで測る**（改行は \n の2バイトになる）。上限の 512 バイト手前まで詰める
    const wrap = (body: string) => Buffer.byteLength(JSON.stringify({ slug: 'big', title: '大きい本文', body_md: body }))
    let near = ('x'.repeat(99) + '\n').repeat(Math.floor(MAX_BODY_BYTES / 101))
    while (wrap(near) > MAX_BODY_BYTES - 512) near = near.slice(0, -100)
    expect(wrap(near)).toBeGreaterThan(MAX_BODY_BYTES - 700)
    const ok = await api(admin, 'post', `/projects/${key}/docs`, { slug: 'big', title: '大きい本文', body_md: near })
    expect(ok.status(), (await ok.text()).slice(0, 200)).toBe(201)
    const over = await api(admin, 'post', `/projects/${key}/docs`, { slug: 'too-big', title: '大きすぎる本文', body_md: near + 'y'.repeat(2048) })
    expect(over.status()).toBe(400)

    const headings = Array.from({ length: 40 }, (_, i) => `${'#'.repeat((i % 3) + 1)} 見出し${i + 1}\n\n本文${i + 1}\n`).join('\n')
    const made = await api(admin, 'post', `/projects/${key}/docs`, { slug: 'toc', title: '目次', body_md: headings })
    expect(made.status()).toBe(201)
    const doc = (await (await api(admin, 'get', `/projects/${key}/docs/toc`)).json()) as { outline: unknown[] }
    expect(doc.outline.length).toBe(40)
    const page = admin
    await page.goto(`/p/${key}/docs/toc`)
    await expect(page.getByText('見出し40').first()).toBeVisible()
  })
})

test.describe('画面遷移', () => {
  test('# 付きの深いリンクでも文書を開く（PC の Docs は見出しのアンカーを持たないので、見出しへは移らない）', async () => {
    await api(admin, 'post', `/projects/${key}/docs`, { slug: 'anchor', title: 'アンカー', body_md: '## 節1\n\n本文' })
    const page = admin
    await page.goto(`/p/${key}/docs/anchor#%E7%AF%801`)
    await expect(page.getByRole('heading', { name: '節1' })).toBeVisible()
    await expect(tree(page).getByRole('link', { name: 'アンカー' })).toBeVisible()
  })

  test('木の開閉は再読み込みしても残る', async () => {
    // 深い階層の test が作った lv1〜lv6 を使う（同じ spec の中で作ったもの）
    const page = admin
    await page.goto(`/p/${key}/docs/lv1`)
    const toggle = tree(page).getByRole('button', { name: /^第1段の文書のとても長いタイトル の配下を開閉する$/ })
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(tree(page).getByRole('link', { name: /第2段/ })).toHaveCount(0)
    await page.reload()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(tree(page).getByRole('link', { name: /第2段/ })).toHaveCount(0)
    await toggle.click()
    await expect(tree(page).getByRole('link', { name: /第2段/ })).toBeVisible()
  })

  test('存在しない文書の URL は理由を出し、木は残る', async () => {
    const page = admin
    await page.goto(`/p/${key}/docs/no-such-doc`)
    await expect(page.locator('.docs-tree-error, .docs-note').filter({ hasText: /見つかりません|ありません/ }).first()).toBeVisible()
    await expect(tree(page)).toBeVisible()
  })
})

test.describe('書きかけのまま離れるとき', () => {
  const leaveDialog = (page: Page) => page.getByRole('dialog', { name: '保存していない変更があります' })
  const editing = (page: Page) => page.getByRole('button', { name: '取消' })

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

  test.beforeAll(async () => {
    for (const [slug, title] of [['leave-a', '離れる元'], ['leave-b', '離れる先']]) {
      const r = await api(admin, 'post', `/projects/${key}/docs`, { slug, title, body_md: `${title}の本文` })
      expect(r.status(), await r.text()).toBe(201)
    }
  })

  test('編集を開いただけ・［取消］の後・同じ文書の URL（# だけ）では確かめない', async () => {
    const page = admin
    await page.goto(`/p/${key}/docs/leave-a`)
    await page.getByRole('button', { name: '編集', exact: true }).click()
    await tree(page).getByRole('link', { name: '離れる先' }).click()
    await expect(page).toHaveURL(new RegExp(`/docs/leave-b$`))
    await expect(leaveDialog(page)).toHaveCount(0)

    await editBody(page, '取り消す書きかけ')
    await page.getByRole('button', { name: '取消' }).click()
    await expect(leaveDialog(page)).toHaveCount(0)
    await tree(page).getByRole('link', { name: '離れる元' }).click()
    await expect(page).toHaveURL(new RegExp(`/docs/leave-a$`))
    await expect(leaveDialog(page)).toHaveCount(0)

    await editBody(page, '残す書きかけ')
    await page.evaluate(() => { location.hash = '#x' })
    await expect(page).toHaveURL(/leave-a#x$/)
    await expect(leaveDialog(page)).toHaveCount(0)
    await expect(editing(page)).toBeVisible()
    await page.getByRole('button', { name: '取消' }).click()
  })

  test('木・メニュー・ブラウザの戻るで確かめる。［編集を続ける］で残り、［破棄して移る］で移る', async ({}, testInfo) => {
    const page = admin
    await page.setViewportSize({ width: 1280, height: 800 })
    try {
      await page.goto(`/p/${key}/docs/leave-b`)
      await tree(page).getByRole('link', { name: '離れる元' }).click()
      await expect(page).toHaveURL(new RegExp(`/docs/leave-a$`))
      await editBody(page, '書きかけの本文')

      // 木で別の文書
      await tree(page).getByRole('link', { name: '離れる先' }).click()
      const dialog = leaveDialog(page)
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('破棄して移りますか')
      await expect(dialog.getByRole('button', { name: '編集を続ける' })).toBeFocused()
      await shot(page, testInfo, 'docs-leave-confirm-1280')
      await dialog.getByRole('button', { name: '編集を続ける' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page).toHaveURL(new RegExp(`/docs/leave-a$`))
      await expect(page.locator('.cm-content').first()).toContainText('書きかけの本文')

      // ブラウザの戻る（アドレス欄は判定の前に変わるので、編集が開いたままかで見る）
      await page.goBack()
      await expect(leaveDialog(page)).toBeVisible()
      await leaveDialog(page).getByRole('button', { name: '編集を続ける' }).click()
      await expect(page).toHaveURL(new RegExp(`/docs/leave-a$`))
      await expect(page.locator('.cm-content').first()).toContainText('書きかけの本文')

      // メニューで別の画面 → 破棄して移る
      await page.getByRole('link', { name: 'プロジェクト一覧' }).click()
      await expect(leaveDialog(page)).toBeVisible()
      await leaveDialog(page).getByRole('button', { name: '破棄して移る' }).click()
      await expect(page).toHaveURL(/\/projects$/)
      expect((await docOf('leave-a')).body?.body_md).toBe('離れる元の本文')
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 })
    }
  })

  test('再読み込みはブラウザの確認（beforeunload）。変えていなければ出ない', async () => {
    const page = admin
    const dialogs: string[] = []
    const onDialog = (d: { type: () => string; accept: () => Promise<void> }) => {
      dialogs.push(d.type())
      void d.accept()
    }
    page.on('dialog', onDialog)
    try {
      await page.goto(`/p/${key}/docs/leave-a`)
      await page.getByRole('button', { name: '編集', exact: true }).click()
      await page.reload()
      await expect(page.getByRole('button', { name: '編集', exact: true })).toBeVisible()
      expect(dialogs, '変えていないのに確かめた').toEqual([])

      await editBody(page, '再読み込みで消える書きかけ')
      await page.reload()
      await expect(page.getByRole('button', { name: '編集', exact: true })).toBeVisible()
      expect(dialogs).toEqual(['beforeunload'])

      // アドレス欄から別の URL を開くときも、同じくブラウザの確認
      await editBody(page, 'アドレス欄で消える書きかけ')
      await page.goto(`/p/${key}/docs/leave-b`)
      await expect(page).toHaveURL(new RegExp(`/docs/leave-b$`))
      await expect(page.getByRole('button', { name: '編集', exact: true })).toBeVisible()
      expect(dialogs).toEqual(['beforeunload', 'beforeunload'])
      expect((await docOf('leave-a')).body?.body_md).toBe('離れる元の本文')
    } finally {
      page.off('dialog', onDialog)
    }
  })

  test('タブを閉じるときもブラウザの確認（beforeunload）。変えていなければ出ない', async () => {
    // 共有の admin のページは閉じられないので、同じセッションでタブを開く
    for (const write of [false, true]) {
      const tab = await admin.context().newPage()
      const dialogs: string[] = []
      tab.on('dialog', (d) => {
        dialogs.push(d.type())
        void d.accept()
      })
      await tab.goto(`/p/${key}/docs/leave-a`)
      if (write) await editBody(tab, '閉じて消える書きかけ')
      else await tab.getByRole('button', { name: '編集', exact: true }).click()
      await tab.close({ runBeforeUnload: true })
      await expect.poll(() => tab.isClosed()).toBe(true)
      expect(dialogs, write ? '書きかけなのに確かめない' : '変えていないのに確かめた').toEqual(write ? ['beforeunload'] : [])
    }
  })

  test('保存を送っている間に木で移ると、送り終えてから判定する（通れば確かめずに移る）', async () => {
    const page = admin
    const target = `**/api/v1/projects/${key}/docs/leave-a`
    let sent = 0
    // 保存（PATCH）の応答を遅らせる。実サーバへはそのまま流す
    await page.route(target, async (route) => {
      if (route.request().method() === 'PATCH') {
        sent++
        await new Promise((r) => setTimeout(r, 1000))
      }
      await route.fallback()
    })
    try {
      await page.goto(`/p/${key}/docs/leave-a`)
      await editBody(page, '送っている本文')
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await expect.poll(() => sent).toBe(1)
      await tree(page).getByRole('link', { name: '離れる先' }).click()
      await expect(page).toHaveURL(new RegExp(`/docs/leave-b$`))
      await expect(leaveDialog(page)).toHaveCount(0)
      expect((await docOf('leave-a')).body?.body_md).toBe('送っている本文')
    } finally {
      await page.unroute(target)
    }
  })

  test('409 で書いた内容を残している間は確かめる。［最新を読み込む］の後は確かめない', async () => {
    const page = admin
    await page.goto(`/p/${key}/docs/leave-a`)
    await editBody(page, '自分の書きかけ')
    // 別の人が先に更新する
    const cur = (await docOf('leave-a')).body!
    const other = await api(admin, 'patch', `/projects/${key}/docs/leave-a`, { body_md: '他の人の本文' }, { 'If-Match': `"${cur.version}"` })
    expect(other.ok(), await other.text()).toBe(true)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByRole('button', { name: '最新を読み込む' })).toBeVisible()

    await tree(page).getByRole('link', { name: '離れる先' }).click()
    await expect(leaveDialog(page)).toBeVisible()
    await leaveDialog(page).getByRole('button', { name: '編集を続ける' }).click()
    await expect(page).toHaveURL(new RegExp(`/docs/leave-a$`))
    await expect(page.locator('.cm-content').first()).toContainText('自分の書きかけ')

    await page.getByRole('button', { name: '最新を読み込む' }).click()
    await expect(page.getByRole('button', { name: '最新を読み込む' })).toHaveCount(0)
    await tree(page).getByRole('link', { name: '離れる先' }).click()
    await expect(page).toHaveURL(new RegExp(`/docs/leave-b$`))
    await expect(leaveDialog(page)).toHaveCount(0)
  })

  test('ログアウトでログイン画面へ移るときは確かめない', async () => {
    const page = admin
    // **共有のアカウントで本当にはログアウトしない**（Development.md 8.8）。サーバへ届く前に受け止める
    let loggedOut = 0
    await page.route('**/api/v1/auth/logout', (route) => {
      loggedOut++
      return route.fulfill({ status: 204 })
    })
    try {
      await page.goto(`/p/${key}/docs/leave-a`)
      await editBody(page, 'ログアウトで消える書きかけ')
      const shown = await countLeaveDialogs(page)
      await page.getByRole('button', { name: /のメニュー$/ }).click()
      await page.getByRole('button', { name: 'ログアウト' }).click()
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible()
      expect(loggedOut).toBe(1)
      expect(await shown(), '確認ダイアログを出した').toBe(0)
    } finally {
      await page.unroute('**/api/v1/auth/logout')
    }
  })

  test('セッション切れ（API が 401）でログイン画面へ送られるときは確かめない', async () => {
    const page = admin
    const target = `**/api/v1/projects/${key}/docs/leave-a`
    // 保存に 401 を返す。サーバのセッションは生かしたまま、失効を受けた画面の動きだけを見る
    await page.route(target, (route) => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthenticated', message: 'ログインしてください', details: [] } }) })
      : route.fallback())
    try {
      await page.goto(`/p/${key}/docs/leave-a`)
      await editBody(page, '失効で消える書きかけ')
      const shown = await countLeaveDialogs(page)
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await expect(page).toHaveURL(/\/login\?/)
      await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible()
      expect(await shown(), '確認ダイアログを出した').toBe(0)
    } finally {
      await page.unroute(target)
    }
  })
})
