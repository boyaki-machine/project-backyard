import { expect, test, type Browser, type Page } from '@playwright/test'
import { hasPassword, login, type Account } from './fixtures/session'
import { api } from './fixtures/api'

// pb-385：システムロールの再編（Design.md 6.4.3、GuiDesign.md 5.2 / 5.6）。
// 実サーバに繋ぐ。ops（pb_operator）・admin（pb_administrator）・pm（システムロールなし）を使う。

async function csrf(page: Page): Promise<Record<string, string>> {
  const token = (await page.context().cookies()).find((c) => c.name === 'pb_csrf')!.value
  return { 'X-PB-CSRF': token }
}

async function pageAs(browser: Browser, account: Account, width: number): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await page.setViewportSize({ width, height: 900 })
  await login(page, account)
  return page
}

/** メールでユーザーの ID を引く（`ApiDesign.md` 6.1 の q） */
async function userIdOf(page: Page, email: string): Promise<string> {
  const res = await api(page).get(`/api/v1/admin/users?kind=user&q=${encodeURIComponent(email)}`)
  expect(res.ok()).toBe(true)
  const item = (await res.json()).items.find((u: { email: string }) => u.email === email)
  expect(item).toBeTruthy()
  return item.id as string
}

for (const width of [1440, 820]) {
  test(`オペレータは所属しないプロジェクトを一覧からアーカイブでき、開けない（${width}px）`, async ({ browser }, info) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const admin = await pageAs(browser, 'admin', width)
    const key = `sr-e2e-${width}-${Date.now().toString(36)}`
    const created = await api(admin).post('/api/v1/projects', {
      headers: await csrf(admin),
      data: { key, name: `システムロールの確認 ${width}` },
    })
    expect(created.ok()).toBe(true)

    try {
      const ops = await pageAs(browser, 'ops', width)
      await ops.goto('/projects')
      const row = ops.locator('tr.row', { hasText: key })
      await expect(row).toBeVisible()
      // 開いても 404 になる行はリンクにしない（5.2）
      await expect(row.locator('.unaffiliated')).toHaveText('未所属')
      await expect(row.locator('a.name')).toHaveCount(0)
      await ops.screenshot({ path: info.outputPath(`projects-ops-${width}.png`), fullPage: true })

      // 行の [⋯] からアーカイブする。確認ダイアログは場所で名指しする（Development.md 8.2）
      await row.locator('[aria-haspopup="menu"]').click()
      await ops.getByRole('menuitem', { name: 'アーカイブ' }).click()
      await ops.locator('[role=dialog] .foot button.primary').click()
      await expect(ops.locator('tr.row', { hasText: key })).toHaveCount(0) // 既定の表示から外れる

      // 中身は開けない
      await ops.goto(`/p/${key}`)
      await expect(ops).toHaveURL(/\/404$/)
    } finally {
      const h = await csrf(admin)
      await api(admin).post(`/api/v1/projects/${key}/archive`, { headers: h })
      await api(admin).delete(`/api/v1/projects/${key}`, { headers: h, data: { confirm_key: key } })
    }
  })

  test(`オペレータには管理者を変える操作とロールの選択が出ない（${width}px）`, async ({ browser }, info) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const ops = await pageAs(browser, 'ops', width)

    // アドミニストレータの詳細：操作を消し、理由を1行出す（5.6.2）
    await ops.goto(`/admin/users/${await userIdOf(ops, 'admin@example.com')}`)
    await expect(ops.locator('.maintain-note')).toHaveText('アドミニストレータの保守はアドミニストレータが行います')
    await expect(ops.locator('.page [aria-haspopup="menu"]')).toHaveCount(0)
    await expect(ops.getByRole('button', { name: '編集' })).toHaveCount(0)
    await expect(ops.getByRole('button', { name: 'すべてのセッションを失効' })).toHaveCount(0)
    await expect(ops.locator('.role-readonly')).toHaveText('アドミニストレータ')
    await expect(ops.locator('input[name="system_role"]')).toHaveCount(0)
    await ops.screenshot({ path: info.outputPath(`user-admin-by-ops-${width}.png`), fullPage: true })

    // ロールなしの利用者：保守はできるが、ロールは読み取りだけ
    await ops.goto(`/admin/users/${await userIdOf(ops, 'pm@example.com')}`)
    await expect(ops.locator('.maintain-note')).toHaveCount(0)
    await expect(ops.getByRole('button', { name: '編集' })).toBeVisible()
    await expect(ops.locator('.role-readonly')).toHaveText('なし')
    await expect(ops.locator('input[name="system_role"]')).toHaveCount(0)

    // 一覧：アドミニストレータの行には [⋯] を出さない
    await ops.goto('/admin/users')
    const adminRow = ops.locator('tr', { hasText: 'admin@example.com' }).first()
    await expect(adminRow).toBeVisible()
    await expect(adminRow.locator('[aria-haspopup="menu"]')).toHaveCount(0)
    await expect(ops.locator('tr', { hasText: 'pm@example.com' }).locator('[aria-haspopup="menu"]')).toHaveCount(1)
    await ops.screenshot({ path: info.outputPath(`users-ops-${width}.png`), fullPage: true })

    // 追加モーダル：システムロールのブロックを出さない（5.6.1）
    await ops.getByRole('button', { name: '+ ユーザー追加' }).click()
    await expect(ops.getByRole('dialog')).toBeVisible()
    await expect(ops.locator('[role=dialog] input[name="system_role"]')).toHaveCount(0)
  })

  test(`アドミニストレータは「なし／オペレータ／アドミニストレータ」から選べる（${width}px）`, async ({ browser }, info) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const admin = await pageAs(browser, 'admin', width)
    await admin.goto(`/admin/users/${await userIdOf(admin, 'pm@example.com')}`)
    const radios = admin.locator('input[name="system_role"]')
    await expect(radios).toHaveCount(3)
    const labels = admin.locator('[role=radiogroup] .choice-label')
    await expect(labels).toHaveText(['なし', 'オペレータ', 'アドミニストレータ'])
    await expect(radios.first()).toBeChecked() // pm はロールなし
    await admin.screenshot({ path: info.outputPath(`user-pm-by-admin-${width}.png`), fullPage: true })

    await admin.goto('/admin/users')
    await admin.getByRole('button', { name: '+ ユーザー追加' }).click()
    const modalRoles = admin.locator('[role=dialog] input[name="system_role"]')
    await expect(modalRoles).toHaveCount(3)
    await expect(modalRoles.first()).toBeChecked() // 既定は「なし」（5.6.1）
    await admin.screenshot({ path: info.outputPath(`add-user-admin-${width}.png`), fullPage: true })
  })
}

// pb-391：オペレータ（system.backup だけ）はアプリケーション設定から書き出しだけができる（GuiDesign.md 5.12）
for (const width of [1440, 820, 390]) {
  test(`オペレータはアプリケーション設定でバックアップの書き出しだけが出る（${width}px）`, async ({ browser }, info) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const ops = await pageAs(browser, 'ops', width)
    const forbidden: string[] = []
    ops.on('response', (r) => {
      if (r.status() === 403) forbidden.push(r.url())
    })

    await ops.goto('/projects')
    // メニューに入口がある（4.3）。768px 未満ではメニューがオーバーレイなので開いてから見る（2.4）
    if (width < 768) await ops.locator('.floating').getByRole('button', { name: 'メインメニューの表示を切り替える' }).click()
    await expect(ops.locator('nav.menu a[href="/admin/settings"]')).toBeVisible()
    await ops.screenshot({ path: info.outputPath(`menu-ops-${width}.png`), fullPage: true })

    await ops.goto('/admin/settings')
    await expect(ops).toHaveURL(/\/admin\/settings$/)
    const dump = ops.getByRole('link', { name: '書き出す' })
    await expect(dump).toBeVisible()
    // 一般・TLS・作業記録のタブ、DB の状態、取り込みは出さない
    await expect(ops.getByRole('tablist')).toHaveCount(0)
    await expect(ops.getByRole('tab')).toHaveCount(0)
    await expect(ops.getByRole('button', { name: '再読み込み' })).toHaveCount(0)
    await expect(ops.getByRole('heading', { name: '接続' })).toHaveCount(0)
    await expect(ops.locator('input[type=file]')).toHaveCount(0)
    await expect(ops.getByRole('button', { name: '取り込む…' })).toHaveCount(0)
    await expect(ops.getByRole('button', { name: '変更を保存' })).toHaveCount(0)
    await ops.screenshot({ path: info.outputPath(`settings-ops-${width}.png`), fullPage: true })

    // リンクの先が書き出しの口で、オペレータの権限で 200 が返る（ApiDesign.md 11.11）
    const href = await dump.getAttribute('href')
    expect(href).toBe('/api/v1/admin/backup.tar.gz')
    const res = await api(ops).get(href!)
    expect(res.status()).toBe(200)
    expect(res.headers()['content-disposition']).toMatch(/pb-backup-.*\.tar\.gz/)

    // 出さないものの API を引いていない（引けば 403）
    expect(forbidden).toEqual([])
  })

  test(`アドミニストレータのアプリケーション設定は4タブのまま（${width}px）`, async ({ browser }, info) => {
    test.skip(!hasPassword(), 'PB_E2E_PASSWORD が要る')
    const admin = await pageAs(browser, 'admin', width)
    await admin.goto('/admin/settings')
    await expect(admin.getByRole('tab')).toHaveText(['一般', 'TLS 証明書', 'DB', '作業記録'])
    await admin.getByRole('tab', { name: 'DB' }).click()
    await expect(admin.getByRole('heading', { name: '接続' })).toBeVisible()
    await expect(admin.getByRole('link', { name: '書き出す' })).toBeVisible()
    await expect(admin.getByRole('button', { name: '取り込む…' })).toBeVisible()
    await admin.screenshot({ path: info.outputPath(`settings-db-admin-${width}.png`), fullPage: true })
  })
}
