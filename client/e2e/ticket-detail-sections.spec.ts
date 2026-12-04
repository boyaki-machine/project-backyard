import { expect, test, type Page } from '@playwright/test'

import {
  apiError, D, EDIT_PERMS, jp, LIMITS, mockWorld, openDetail, pane, tk, VIEW_PERMS, type Link, type Ref, type Tk,
} from './fixtures/ticket-detail-world'

/**
 * チケット詳細（PC）の区画ごとの境界値と準正常（GuiDesign.md 5.5、ApiDesign.md 9.9・9.10。pb-426）。
 *
 * **分割（pb-429）の前の振る舞いを固定する。** 分割で切り出す単位——コードと参考リンク／完了条件／
 * 関連チケットとずらし／子チケットの追加／予定日時——ごとに、限界値・準正常（422・409・403・500・通信断・
 * 二重送信）を見る。API はすべてモック（`fixtures/ticket-detail-world.ts`）。題名は多バイト文字で書く。
 */

const section = (page: Page, heading: string | RegExp) =>
  pane(page).locator('section.block', { has: page.getByRole('heading', { name: heading }) })
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name })

const HTTP500 = 'サーバでエラーが発生しました（HTTP 500）'
const OFFLINE = 'サーバに接続できませんでした。ネットワークの状態を確認してください'
const CONFLICT = '他の変更と競合しました。最新の状態を読み込んでからやり直してください'

function base(): Tk[] {
  return [
    tk(501, '詳細の区画を確かめる'),
    tk(502, '親になる仕事', { type: 'story' }),
    tk(503, '関連の相手になる仕事'),
    tk(504, '一つ目の子', { parent_seq: 502 }),
    tk(505, '二つ目の子', { parent_seq: 502 }),
  ]
}

// ── コードと参考リンク ─────────────────────────────────────────

test.describe('コードと参考リンク', () => {
  test('0件なら空の文言を出し、URL・ラベル・メモは上限ちょうどまで送れて、上限＋1字は打てない', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const refs = section(page, '参考リンク')
    await expect(refs.locator('.ref-empty')).toHaveText('参考リンクはまだありません')
    // コードは 0件なら見出しごと出さない
    await expect(section(page, 'コード')).toHaveCount(0)

    await refs.getByRole('button', { name: '+ 追加' }).click()
    const m = dialog(page, '参考リンクを追加')
    const url = 'https://example.com/' + 'a'.repeat(LIMITS.url - 'https://example.com/'.length)
    const urlInput = m.locator('input.ref-url')
    await urlInput.fill(url)
    // 上限＋1字目は打てない（v-max-chars）
    await urlInput.press('End')
    await urlInput.pressSequentially('z')
    await expect(urlInput).toHaveValue(url)
    const label = jp(LIMITS.label, '設計メモ')
    const labelInput = m.getByRole('textbox', { name: 'ラベル' })
    await labelInput.fill(label)
    await labelInput.pressSequentially('超')
    await expect(labelInput).toHaveValue(label)
    const note = jp(LIMITS.note, 'メモの本文')
    await m.getByRole('textbox', { name: 'メモ' }).fill(note)
    await m.getByRole('button', { name: '追加' }).click()

    await expect(m).toHaveCount(0)
    const posts = w.writes().filter((s) => s.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0]!.body).toEqual({ kind: 'doc', url, label, note })
    await expect(refs.locator('.ref-row')).toHaveCount(1)
    await expect(refs.locator('.ref-empty')).toHaveCount(0)
  })

  test('URL が空白だけなら送れず、前後の空白は落として送る', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    await section(page, '参考リンク').getByRole('button', { name: '+ 追加' }).click()
    const m = dialog(page, '参考リンクを追加')
    await m.locator('input.ref-url').fill('   ')
    await expect(m.getByRole('button', { name: '追加' })).toBeDisabled()
    await m.locator('input.ref-url').fill('  https://example.com/設計  ')
    await m.getByRole('textbox', { name: 'ラベル' }).fill('   ')
    await m.getByRole('button', { name: '追加' }).click()
    await expect(m).toHaveCount(0)
    expect(w.writes()[0]!.body).toEqual({ kind: 'doc', url: 'https://example.com/設計', label: null, note: null })
  })

  test('多数の参照は種別→並び順で並び、ブラウザで開けないものは文字のまま出す', async ({ page }) => {
    const refs: Ref[] = [
      { id: '01KREFCODE1000000000000000', kind: 'code', url: 'https://example.com/repo/commit/abc', label: '実装', note: null, repository: 'pb', branch: 'fix/pb-1', commit_sha: 'abc1234', sort_order: 10, created_at: D(2026, 11, 1) },
      { id: '01KREFCODE2000000000000000', kind: 'code', url: 'git@example.com:pb.git', label: null, note: null, repository: 'pb', branch: 'fix/pb-2', commit_sha: null, sort_order: 20, created_at: D(2026, 11, 1) },
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ id: `01KREFDOC${i}0000000000000000`.slice(0, 26), kind: 'doc' as const, url: `https://example.com/doc/${i}`, label: `参考の${i}番`, note: i === 1 ? '最初の参考' : null, sort_order: i * 10, created_at: D(2026, 11, 1) })),
    ]
    await mockWorld(page, { tickets: [tk(501, '詳細の区画を確かめる', { references: refs })] })
    await openDetail(page, 501, '詳細の区画を確かめる')

    const code = section(page, 'コード')
    await expect(code.locator('.ref-row')).toHaveCount(2)
    // https はリンク（別タブ）、SSH 形式は文字のまま
    const web = code.locator('a.ref-link')
    await expect(web).toHaveCount(1)
    await expect(web).toHaveAttribute('target', '_blank')
    await expect(web).toHaveAttribute('rel', /noopener/)
    await expect(code.locator('span.ref-main')).toHaveCount(1)

    const docs = section(page, '参考リンク')
    await expect(docs.locator('.ref-text')).toHaveText([1, 2, 3, 4, 5, 6, 7, 8].map((i) => `参考の${i}番`))
    await expect(docs.locator('.ref-label')).toHaveText(['最初の参考'])
  })

  test('422 は欄の下に出してモーダルを閉じず、500 と通信断は区画の下に文言を出す', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const refs = section(page, '参考リンク')
    const open = async () => {
      await refs.getByRole('button', { name: '+ 追加' }).click()
      await dialog(page, '参考リンクを追加').locator('input.ref-url').fill('https://example.com/a')
      await dialog(page, '参考リンクを追加').getByRole('button', { name: '追加' }).click()
    }

    w.failNext('POST', /\/references$/, apiError(422, 'validation_failed', '入力に誤りがあります', [{ field: 'url', code: 'too_long', message: 'URL は1000文字以内で入力してください' }]))
    await open()
    const m = dialog(page, '参考リンクを追加')
    await expect(m).toBeVisible()
    await expect(m.locator('.detail')).toHaveText('✕ URL は1000文字以内で入力してください')
    await m.getByRole('button', { name: 'キャンセル' }).click()

    w.failNext('POST', /\/references$/, { status: 500, raw: 'Internal Server Error' })
    await open()
    await expect(m).toHaveCount(0)
    await expect(refs.locator('.field-error')).toHaveText(HTTP500)

    w.failNext('POST', /\/references$/, 'abort')
    await open()
    await expect(refs.locator('.field-error')).toHaveText(OFFLINE)
    await expect(refs.locator('.ref-row')).toHaveCount(0)
  })

  test('削除は確認を挟み、コードは入れ直せないと書く。キャンセルでは何も送らない', async ({ page }) => {
    const refs: Ref[] = [
      { id: '01KREFCODE1000000000000000', kind: 'code', url: null, label: '実装', note: null, repository: 'pb', branch: 'fix/pb-1', commit_sha: 'abc1234', sort_order: 10, created_at: D(2026, 11, 1) },
      { id: '01KREFDOC10000000000000000', kind: 'doc', url: 'https://example.com/1', label: '参考', note: null, sort_order: 10, created_at: D(2026, 11, 1) },
    ]
    const w = await mockWorld(page, { tickets: [tk(501, '詳細の区画を確かめる', { references: refs })] })
    await openDetail(page, 501, '詳細の区画を確かめる')
    await section(page, 'コード').getByRole('button', { name: '削除' }).click()
    const confirm = page.getByRole('dialog')
    await expect(confirm).toContainText('入れ直せません')
    await confirm.getByRole('button', { name: 'キャンセル' }).click()
    expect(w.writes()).toHaveLength(0)

    await section(page, '参考リンク').getByRole('button', { name: '削除' }).click()
    await expect(page.getByRole('dialog')).not.toContainText('入れ直せません')
    await page.getByRole('dialog').getByRole('button', { name: '削除する' }).click()
    await expect.poll(() => w.writes().length).toBe(1)
    expect(w.writes()[0]!.method).toBe('DELETE')
    await expect(section(page, '参考リンク').locator('.ref-empty')).toBeVisible()
  })
})

// ── 完了条件 ────────────────────────────────────────────────

test.describe('完了条件', () => {
  test('0件から Enter で続けて足せ、空白だけは送らない', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const dod = section(page, '完了条件 (DoD)')
    await expect(dod.locator('.ref-empty')).toHaveText('完了条件はまだありません')
    const input = dod.getByRole('textbox', { name: '完了条件を追加' })

    await input.fill('   ')
    await expect(dod.getByRole('button', { name: '追加' })).toBeDisabled()
    await input.press('Enter')
    expect(w.writes()).toHaveLength(0)

    await input.fill('  単体試験が通ること  ')
    await input.press('Enter')
    await expect(dod.locator('.dod-row')).toHaveCount(1)
    await expect(input).toHaveValue('')
    await input.fill('設計文書を直すこと')
    await input.press('Enter')
    await expect(dod.locator('.dod-body')).toHaveText(['単体試験が通ること', '設計文書を直すこと'])
    expect(w.writes().map((s) => s.body)).toEqual([
      { type: 'manual', body: '単体試験が通ること', is_satisfied: false },
      { type: 'manual', body: '設計文書を直すこと', is_satisfied: false },
    ])
  })

  test('多数の完了条件は届いた順に並び、長い多バイトの本文は区画をはみ出さない', async ({ page }) => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `01KDOD${String(i).padStart(20, '0')}`, body: i === 0 ? jp(400, '長い完了条件の本文') : `条件の${i + 1}番`, is_satisfied: i % 3 === 0 }))
    await mockWorld(page, { tickets: [tk(501, '詳細の区画を確かめる', { dod: many })] })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const dod = section(page, '完了条件 (DoD)')
    await expect(dod.locator('.dod-row')).toHaveCount(40)
    await expect(dod.locator('.dod-body').nth(39)).toHaveText('条件の40番')
    await expect(dod.locator('.dod-check:checked')).toHaveCount(14)
    const over = await dod.evaluate((e) => e.scrollWidth - e.clientWidth)
    expect(over).toBeLessThanOrEqual(1)
  })

  test('送っている間は二重に送らない', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const dod = section(page, '完了条件 (DoD)')
    const input = dod.getByRole('textbox', { name: '完了条件を追加' })
    const release = w.hold('POST', /\/dod$/)
    await input.fill('一度だけ送る')
    await input.press('Enter')
    // 送っている間は打てない。**disabled ではなく readonly** なので、送り終えてもフォーカスは欄に残る（pb-434）
    await expect(input).not.toBeEditable()
    await expect(dod.getByRole('button', { name: '追加' })).toBeDisabled()
    await input.press('Enter').catch(() => {})
    await dod.locator('form.dod-add').evaluate((f: HTMLFormElement) => f.requestSubmit())
    release()
    await expect(dod.locator('.dod-row')).toHaveCount(1)
    await expect(input).toBeFocused()
    expect(w.writes().filter((s) => s.method === 'POST')).toHaveLength(1)
  })

  test('チェック・本文の編集・削除。変えていない本文と Esc は送らない', async ({ page }) => {
    const w = await mockWorld(page, { tickets: [tk(501, '詳細の区画を確かめる', { dod: [{ id: '01KDOD00000000000000000001', body: '試験が通ること', is_satisfied: false }] })] })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const dod = section(page, '完了条件 (DoD)')

    await dod.getByRole('checkbox', { name: '完了条件「試験が通ること」を満たした' }).check()
    await expect(dod.locator('.dod-body.satisfied')).toHaveCount(1)
    expect(w.writes()[0]!.body).toEqual({ is_satisfied: true })

    await dod.locator('button.dod-body').click()
    const edit = dod.getByRole('textbox', { name: '完了条件の本文' })
    await edit.fill('書き換えたが取り消す')
    await edit.press('Escape')
    await expect(dod.locator('button.dod-body')).toHaveText('試験が通ること')
    await dod.locator('button.dod-body').click()
    await edit.press('Enter')
    expect(w.writes()).toHaveLength(1)

    await dod.locator('button.dod-body').click()
    await edit.fill('結合試験が通ること')
    await edit.press('Enter')
    await expect(dod.locator('button.dod-body')).toHaveText('結合試験が通ること')
    expect(w.writes()[1]!.body).toEqual({ body: '結合試験が通ること' })

    await dod.getByRole('button', { name: '削除' }).click()
    await expect(page.getByRole('dialog', { name: '完了条件を削除しますか？' })).toContainText('「結合試験が通ること」を削除します。')
    await page.getByRole('dialog').getByRole('button', { name: '削除する' }).click()
    await expect(dod.locator('.ref-empty')).toBeVisible()
    expect(w.writes()[2]!.method).toBe('DELETE')
  })

  test('追加・チェックの失敗は区画の下に文言を出し、本文を残す', async ({ page }) => {
    const w = await mockWorld(page, { tickets: [tk(501, '詳細の区画を確かめる', { dod: [{ id: '01KDOD00000000000000000001', body: '試験が通ること', is_satisfied: false }] })] })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const dod = section(page, '完了条件 (DoD)')
    const input = dod.getByRole('textbox', { name: '完了条件を追加' })

    w.failNext('POST', /\/dod$/, 'abort')
    await input.fill('通信が切れても残る')
    await input.press('Enter')
    await expect(dod.locator('.field-error')).toHaveText(OFFLINE)
    await expect(input).toHaveValue('通信が切れても残る')
    await expect(dod.locator('.dod-row')).toHaveCount(1)

    w.failNext('PATCH', /\/dod\//, { status: 500, raw: 'boom' })
    await dod.getByRole('checkbox').check()
    await expect(dod.locator('.field-error')).toHaveText(HTTP500)
    await expect(dod.locator('.dod-body.satisfied')).toHaveCount(0)
  })
})

// ── 関連チケットとずらし ────────────────────────────────────────

function fsWorld(): { tickets: Tk[]; links: Link[] } {
  return {
    tickets: base(),
    links: [
      { id: '01KLNKFS000000000000000001', source: 501, target: 503, link_type: 'FS', lag_days: 0, lag_seconds: 0 },
      { id: '01KLNKBK000000000000000001', source: 502, target: 501, link_type: 'blocks', lag_days: 0, lag_seconds: 0 },
    ],
  }
}

test.describe('関連チケットとずらし', () => {
  test('ずらしは ±上限ちょうどと 0 を送り、上限＋1・小数・空は送らずに理由を出す', async ({ page }) => {
    const w = await mockWorld(page, fsWorld())
    await openDetail(page, 501, '詳細の区画を確かめる')
    const rel = section(page, '関連チケット')
    const chip = rel.locator('.rel-kind-edit')
    await expect(chip).toHaveText('FS 自先行')

    const set = async (v: string) => {
      if (await rel.locator('.rel-lag-input').count() === 0) await chip.click()
      await rel.locator('.rel-lag-input').fill(v)
      await rel.locator('.rel-lag-input').press('Enter')
    }
    await set(String(LIMITS.lag))
    await expect(chip).toHaveText(`FS 自先行 +${LIMITS.lag}d`)
    await set(String(-LIMITS.lag))
    await expect(chip).toHaveText(`FS 自先行 -${LIMITS.lag}d`)
    for (const bad of [String(LIMITS.lag + 1), String(-LIMITS.lag - 1), '1.5', '']) {
      await set(bad)
      await expect(rel.locator('.field-error')).toContainText(`-${LIMITS.lag}〜${LIMITS.lag}`)
    }
    await set('0')
    await expect(chip).toHaveText('FS 自先行')
    expect(w.writes().map((s) => s.body)).toEqual([{ lag_days: LIMITS.lag }, { lag_days: -LIMITS.lag }, { lag_days: 0 }])
    // 変えていなければ送らない
    await chip.click()
    await rel.locator('.rel-lag-input').press('Enter')
    await expect(rel.locator('.rel-lag-input')).toHaveCount(0)
    expect(w.writes()).toHaveLength(3)
  })

  test('ずらしの 409 は区画の下に出し、編集を開いたままにする', async ({ page }) => {
    const w = await mockWorld(page, fsWorld())
    await openDetail(page, 501, '詳細の区画を確かめる')
    const rel = section(page, '関連チケット')
    w.failNext('PATCH', /\/links\//, apiError(409, 'conflict', CONFLICT))
    await rel.locator('.rel-kind-edit').click()
    await rel.locator('.rel-lag-input').fill('3')
    await rel.locator('.rel-lag-input').press('Enter')
    await expect(rel.locator('.field-error')).toHaveText(CONFLICT)
    await expect(rel.locator('.rel-lag-input')).toHaveValue('3')
  })

  test('関連を足す。重複の 409 と欄の 422 はモーダルの中に出して閉じない', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const rel = section(page, '関連チケット')
    await expect(rel.locator('.ref-empty')).toHaveText('関連チケットはまだありません')

    const add = async () => {
      await rel.getByRole('button', { name: '+ 追加' }).click()
      const m = dialog(page, '関連チケットを追加')
      // 自分自身は候補に出ない
      await expect(m.locator('.candidate', { hasText: 'demo-501' })).toHaveCount(0)
      await m.getByRole('radio', { name: /^関連/ }).check()
      await m.locator('.candidate', { hasText: 'demo-503' }).getByRole('radio').check()
      await m.getByRole('button', { name: '追加' }).click()
      return m
    }

    w.failNext('POST', /\/links$/, apiError(409, 'already_exists', 'この関連は既にあります'))
    let m = await add()
    await expect(m.getByRole('alert')).toHaveText('この関連は既にあります')
    await m.getByRole('button', { name: 'キャンセル' }).click()

    w.failNext('POST', /\/links$/, apiError(422, 'validation_failed', '入力に誤りがあります', [{ field: 'target_seq', code: 'self_link', message: '自分自身とは関連づけられません' }]))
    m = await add()
    await expect(m).toContainText('✕ 自分自身とは関連づけられません')
    await m.getByRole('button', { name: 'キャンセル' }).click()

    m = await add()
    await expect(m).toHaveCount(0)
    await expect(rel.locator('.rel-row')).toHaveCount(1)
    await expect(rel.locator('.rel-row')).toContainText('demo-503')
    const posts = w.writes().filter((s) => s.method === 'POST')
    expect(posts.at(-1)).toEqual(expect.objectContaining({ path: '/api/v1/projects/demo/tickets/501/links', body: { target_seq: 503, link_type: 'relates', lag_days: 0, lag_seconds: 0 } }))
  })

  test('「自後行」は相手のチケットから blocks を作り、詳細を取り直す', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const rel = section(page, '関連チケット')
    await rel.getByRole('button', { name: '+ 追加' }).click()
    const m = dialog(page, '関連チケットを追加')
    await m.locator('label.choice', { has: page.locator('input[value="blocks_in"]') }).click()
    await m.locator('.candidate', { hasText: 'demo-503' }).getByRole('radio').check()
    await m.getByRole('button', { name: '追加' }).click()
    await expect(m).toHaveCount(0)
    const post = w.writes().find((s) => s.method === 'POST')!
    expect(post.path).toBe('/api/v1/projects/demo/tickets/503/links')
    expect(post.body).toMatchObject({ target_seq: 501, link_type: 'blocks' })
    await expect(rel.locator('.rel-row')).toContainText('demo-503')
  })

  test('起点が相手の関連を解除するときは、戻し方を確認に書く', async ({ page }) => {
    const w = await mockWorld(page, fsWorld())
    await openDetail(page, 501, '詳細の区画を確かめる')
    const rel = section(page, '関連チケット')
    await expect(rel.locator('.rel-row')).toHaveCount(2)
    const incoming = rel.locator('.rel-row', { hasText: 'demo-502' })
    await incoming.getByRole('button', { name: '削除' }).click()
    const confirm = page.getByRole('dialog', { name: '関連を解除しますか？' })
    await expect(confirm).toContainText('相手のチケットが起点の関連なので、戻すには demo-502 を開く必要があります。')
    await confirm.getByRole('button', { name: '解除する' }).click()
    await expect(rel.locator('.rel-row')).toHaveCount(1)
    expect(w.writes()[0]).toEqual(expect.objectContaining({ method: 'DELETE', path: '/api/v1/projects/demo/tickets/501/links/01KLNKBK000000000000000001' }))
  })
})

// ── 子チケットの追加 ────────────────────────────────────────────

test.describe('子チケットの追加', () => {
  test('子が無ければ区画ごと出さず、子があれば親を固定したモーダルで足せる', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    await expect(section(page, /^子チケット/)).toHaveCount(0)

    await page.goto('/p/demo/tickets/502')
    const kids = section(page, /^子チケット/)
    await expect(kids.getByRole('heading')).toHaveText('子チケット (2)')
    await expect(kids.locator('.child-title')).toHaveText(['一つ目の子', '二つ目の子'])
    await kids.getByRole('button', { name: '+ 追加' }).click()
    const m = dialog(page, '新規チケット')
    await expect(m.getByLabel('親チケット')).toBeDisabled()
    await expect(m.getByLabel('親チケット')).toHaveValue('502')

    w.failNext('POST', /\/tickets$/, apiError(422, 'validation_failed', '入力に誤りがあります', [{ field: 'title', code: 'too_long', message: 'タイトルは200文字以内で入力してください' }]))
    await m.getByRole('textbox', { name: /^タイトル/ }).fill('三つ目の子')
    await m.getByRole('button', { name: '作成' }).click()
    await expect(m).toContainText('✕ タイトルは200文字以内で入力してください')

    await m.getByRole('button', { name: '作成' }).click()
    await expect(m).toHaveCount(0)
    await expect(kids.getByRole('heading')).toHaveText('子チケット (3)')
    const posts = w.writes().filter((s) => s.method === 'POST')
    expect(posts.at(-1)!.body).toMatchObject({ title: '三つ目の子', parent_seq: 502 })
  })

  // 欄に紐づかない失敗はモーダルを閉じ、詳細の末尾（削除・写しの失敗と同じ場所）に出す
  test('子の作成が 500 なら、モーダルを閉じて詳細の末尾に文言を出し、子は増えない', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 502, '親になる仕事')
    const kids = section(page, /^子チケット/)
    await kids.getByRole('button', { name: '+ 追加' }).click()
    w.failNext('POST', /\/tickets$/, { status: 500, raw: 'boom' })
    await dialog(page, '新規チケット').getByRole('textbox', { name: /^タイトル/ }).fill('失敗する子')
    await dialog(page, '新規チケット').getByRole('button', { name: '作成' }).click()
    await expect(dialog(page, '新規チケット')).toHaveCount(0)
    await expect(pane(page).locator('.detail-body > .field-error')).toHaveText(HTTP500)
    await expect(kids.getByRole('heading')).toHaveText('子チケット (2)')
  })
})

// ── 予定日時 ────────────────────────────────────────────────

const metaButton = (page: Page, label: '開始' | '終了') =>
  pane(page).locator('.meta-item.date', { has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) })

test.describe('予定日時', () => {
  test('終日：開始＝終了の同じ日、月末は翌月1日0時を期限として送り、消すと null を送る', async ({ page }) => {
    const w = await mockWorld(page, { tickets: base() })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const start = metaButton(page, '開始')
    const end = metaButton(page, '終了')
    await expect(start.locator('button.value-view')).toContainText('—')

    await start.locator('button.value-view').click()
    await start.getByLabel('開始日').fill('2026-10-31')
    await start.getByLabel('開始日').press('Enter')
    await expect(start.locator('button.value-view')).toContainText('2026-10-31')
    await end.locator('button.value-view').click()
    await end.getByLabel('期限').fill('2026-10-31')
    await end.getByLabel('期限').press('Enter')
    await expect(end.locator('button.value-view')).toContainText('2026-10-31')
    expect(w.writes().map((s) => s.body)).toEqual([{ start_at: D(2026, 10, 31) }, { due_at: D(2026, 11, 1) }])

    await start.locator('button.value-view').click()
    await start.getByLabel('開始日').fill('')
    await start.getByLabel('開始日').press('Enter')
    await expect(start.locator('button.value-view')).toContainText('—')
    expect(w.writes()[2]!.body).toEqual({ start_at: null })
    // 版は応答の version を持ち回る
    expect(w.writes().map((s) => s.ifMatch)).toEqual(['"1"', '"2"', '"3"'])
  })

  test('見る人のタイムゾーンが西でも、終日は基準の日付のまま、時刻付きは見る人の日時で出す', async ({ page }) => {
    const w = await mockWorld(page, {
      viewerTimezone: 'America/Los_Angeles',
      tickets: [
        tk(501, '終日の仕事', { start_at: D(2026, 11, 1), due_at: D(2026, 11, 2) }),
        tk(502, '時刻付きの仕事', { all_day: false, start_at: D(2026, 11, 1, 0, 30), due_at: D(2026, 11, 1, 9, 0) }),
      ],
    })
    await openDetail(page, 501, '終日の仕事')
    await expect(metaButton(page, '開始').locator('button.value-view')).toContainText('2026-11-01')
    await expect(metaButton(page, '終了').locator('button.value-view')).toContainText('2026-11-01')

    await page.goto('/p/demo/tickets/502')
    // 2026-11-01 00:30 JST は LA（夏時間）の 10-31 08:30
    await expect(metaButton(page, '開始').locator('button.value-view')).toContainText('2026-10-31 08:30')
    await expect(metaButton(page, '終了').locator('button.value-view')).toContainText('2026-10-31 17:00')
    // 終日にすると、基準タイムゾーンの日の境目へ丸める（期限は翌日の0時）
    await pane(page).getByRole('checkbox', { name: '終日' }).check()
    await expect.poll(() => w.writes().length).toBe(1)
    expect(w.writes()[0]!.body).toEqual({ all_day: true, start_at: D(2026, 11, 1), due_at: D(2026, 11, 2) })
    await expect(metaButton(page, '開始').locator('button.value-view')).toContainText('2026-11-01')
  })

  test('期限の 422 と 409 は欄の下に出し、入力を残して編集を続ける', async ({ page }) => {
    const w = await mockWorld(page, { tickets: [tk(501, '詳細の区画を確かめる', { start_at: D(2026, 11, 10), due_at: D(2026, 11, 11) })] })
    await openDetail(page, 501, '詳細の区画を確かめる')
    const end = metaButton(page, '終了')
    w.failNext('PATCH', /\/tickets\/501$/, apiError(422, 'validation_failed', '入力に誤りがあります', [{ field: 'due_at', code: 'invalid', message: '期限は開始より後にしてください' }]))
    await end.locator('button.value-view').click()
    await end.getByLabel('期限').fill('2026-11-01')
    await end.getByLabel('期限').press('Enter')
    await expect(end.locator('.field-error')).toHaveText('期限は開始より後にしてください')
    await expect(end.getByLabel('期限')).toHaveValue('2026-11-01')

    // 他の人が先に直した（手元の版が古い）
    w.tickets[0]!.version = 5
    await end.getByLabel('期限').fill('2026-11-20')
    await end.getByLabel('期限').press('Enter')
    await expect(end.locator('.field-error')).toHaveText(CONFLICT)
    await expect(end.getByLabel('期限')).toHaveValue('2026-11-20')
  })
})

// ── 権限 ──────────────────────────────────────────────────

test('ticket.edit が無いと、各区画の追加・編集・削除の操作を出さない（403 を踏ませない）', async ({ page }) => {
  const w = await mockWorld(page, {
    permissions: VIEW_PERMS,
    tickets: [
      tk(501, '見るだけの仕事', {
        dod: [{ id: '01KDOD00000000000000000001', body: '試験が通ること', is_satisfied: false }],
        references: [{ id: '01KREFDOC10000000000000000', kind: 'doc', url: 'https://example.com/1', label: '参考', note: null, sort_order: 10, created_at: D(2026, 11, 1) }],
      }),
      tk(503, '関連の相手', { parent_seq: 501 }),
    ],
    links: [{ id: '01KLNKFS000000000000000001', source: 501, target: 503, link_type: 'FS', lag_days: 2, lag_seconds: 0 }],
  })
  await openDetail(page, 501, '見るだけの仕事')
  const p = pane(page)
  await expect(p.getByRole('button', { name: '+ 追加' })).toHaveCount(0)
  await expect(p.getByRole('button', { name: '削除' })).toHaveCount(0)
  await expect(p.getByRole('button', { name: '編集' })).toHaveCount(0)
  await expect(p.locator('form.dod-add')).toHaveCount(0)
  await expect(p.locator('.dod-check')).toBeDisabled()
  await expect(p.locator('button.dod-body')).toHaveCount(0)
  // ずらしのチップは押せる形にしない（札は読める）
  await expect(p.locator('.rel-kind-edit')).toHaveCount(0)
  await expect(p.locator('.rel-row')).toContainText('+2d')
  await expect(metaButton(page, '開始').locator('button.value-view')).toBeDisabled()
  await expect(p.getByRole('checkbox', { name: '終日' })).toBeDisabled()
  expect(w.writes()).toHaveLength(0)
})

test('ticket.create が無ければ、子の追加だけを出さない', async ({ page }) => {
  await mockWorld(page, { permissions: EDIT_PERMS.filter((p) => p !== 'ticket.create'), tickets: base() })
  await openDetail(page, 502, '親になる仕事')
  await expect(section(page, /^子チケット/).getByRole('button', { name: '+ 追加' })).toHaveCount(0)
  await expect(section(page, '参考リンク').getByRole('button', { name: '+ 追加' })).toBeVisible()
})
