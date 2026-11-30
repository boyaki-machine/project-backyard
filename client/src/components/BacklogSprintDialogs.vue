<script setup lang="ts">
import { uiText } from '../locales/ui'
/**
 * バックログのスプリントの開始・終了（`GuiDesign.md` 5.4「スプリントを開始・終了する」）。
 * 開始のダイアログ・終了の確認と、送る処理を持つ。`BacklogPage` から切り出した（pb-430）。
 *
 * **ボタンと進行中の表示は画面のオンステージ段の見出しに残す。** 見出しは段の先頭への
 * 落とし場所を兼ねているので、ダイアログをその中に置くと、ダイアログの上のドラッグが
 * 見出しへ届く。ボタンは画面が `openStart()` / `openFinish()` を呼ぶ。
 * 書き込み中の印と結果の欄は画面と共有する（`backlogContext.ts`）。
 */
import { computed, ref, toRefs } from 'vue'

import ConfirmDialog from './ConfirmDialog.vue'
import SprintStartModal from './SprintStartModal.vue'
import * as sprintsApi from '../api/sprints'
import type { Sprint, StartSprintRequest } from '../api/sprints'
import type { BacklogContext } from './backlogContext'

const props = defineProps<{
  ctx: BacklogContext
  projectKey: string
  /** 進行中のスプリント（画面が語彙から拾う） */
  activeSprint: Sprint | null
  /** オンステージ段に出ている行数（開始ダイアログに出す参考値） */
  onstageCount: number
}>()

const { busy, result, error, toApiError, loadTickets, loadVocabulary } = props.ctx
const { projectKey, activeSprint } = toRefs(props)

/** スプリントの開始ダイアログ（5.4「開始のダイアログ」） */
const showSprintStart = ref(false)
/** スプリントの終了確認（5.4「終了の確認」） */
const confirmSprintFinish = ref(false)
/** 開始ダイアログへ返す検証エラー（`details[].field` → メッセージ） */
const sprintStartErrors = ref<Record<string, string>>({})

/**
 * 終了したときの内訳（5.4「終了の確認」）。**押す前に数で出す。**
 *
 * **数えるのはスプリントの対象であって、オンステージ段の行ではない**
 * 手元の行から数えると、
 *
 * - **オンステージから降りた対象が漏れる**（対象に入ったあとバックログ段へ
 *   戻した行）。実際に「完了した 0 件」と出しながら1件が消えた
 * - フィルタで絞っている間は、絞られた行が数から落ちる
 *
 * サーバが `ticket_count` / `closed_count` を返しているので（`ApiDesign.md`
 * 9.12）、**そちらを正本にする。**
 */
const finishPreview = computed(() => {
  const sp = activeSprint.value
  const total = sp?.ticket_count ?? 0
  const closed = sp?.closed_count ?? 0
  return { total, closed, remaining: total - closed }
})


// ── スプリントの運用（5.4「スプリントを開始・終了する」）──────

/**
 * スプリントを始める（`ApiDesign.md` 9.12.1）。
 *
 * **対象を送らない。** 「オンステージ段に出ている行」の判定は `staged_at` だけ
 * では決まらない（子は親と一緒に運ばれる）ので、サーバが部分木ごと取る。
 *
 * **成功したら語彙と一覧の両方を取り直す。** 語彙は見出しに出す進行中の
 * スプリントのため、一覧はチケットの `sprint` 欄が変わったためである。
 */
async function runStartSprint(body: StartSprintRequest): Promise<void> {
  busy.value = true
  sprintStartErrors.value = {}
  try {
    const sprint = await sprintsApi.startSprint(projectKey.value, body)
    showSprintStart.value = false
    await Promise.all([loadVocabulary(), loadTickets()])
    result.value = uiText("✓ スプリント「{value0}」を開始しました（対象 {value1} 件）", { value0: sprint.name, value1: sprint.ticket_count })
  } catch (e) {
    const err = toApiError(e)
    if (err.status === 422) {
      const fields: Record<string, string> = {}
      for (const d of err.details) fields[d.field] = d.message
      sprintStartErrors.value = fields
    } else {
      // 409（進行中が既にある）と 403 はモーダルを閉じて画面上部へ出す。
      // **409 は他の人が同時に始めたときに来る**——画面はボタンを出さない
      // ことで先に防いでいるが、手元の語彙が古ければすり抜ける。
      showSprintStart.value = false
      error.value = err
      if (err.status === 409) await loadVocabulary()
    }
  } finally {
    busy.value = false
  }
}

/**
 * スプリントを終える（`ApiDesign.md` 9.12.2）。
 *
 * **終わったら一覧を引き直す。** 外れる行と残る行が同時に決まるので、
 * 手元で差分を当てずにサーバの答えを採る（5.4「終了の確認」）。
 */
async function runFinishSprint(): Promise<void> {
  const sprint = activeSprint.value
  if (!sprint) return
  busy.value = true
  try {
    const done = await sprintsApi.finishSprint(projectKey.value, sprint.id)
    confirmSprintFinish.value = false
    await Promise.all([loadVocabulary(), loadTickets()])
    result.value = uiText("✓ スプリント「{value0}」を終了しました（完了 {value1} / {value2} 件）", { value0: done.name, value1: done.closed_count, value2: done.ticket_count })
  } catch (e) {
    confirmSprintFinish.value = false
    error.value = toApiError(e)
    await loadVocabulary()
  } finally {
    busy.value = false
  }
}

defineExpose({
  openStart: () => { showSprintStart.value = true },
  openFinish: () => { confirmSprintFinish.value = true },
})
</script>

<template>
  <!-- スプリントの開始（5.4「開始のダイアログ」） -->
  <SprintStartModal
    v-if="showSprintStart"
    :onstage-count="onstageCount"
    :busy="busy"
    :field-errors="sprintStartErrors"
    @close="showSprintStart = false"
    @start="runStartSprint"
  />

  <!-- スプリントの終了（5.4「終了の確認」）。**「外れます」と書き、
       「削除されます」と書かない**——チケットは消えず、状態フィルタで
       完了を選べば戻ってくる。取り返しがつかないと読める言葉を、
       取り返しのつく操作に使わない（6.3）。だから `danger` も付けない -->
  <ConfirmDialog
    v-if="confirmSprintFinish && activeSprint"
    :title="$ui('スプリントを終了しますか？')"
    :message="$ui('{value0} を終了します。対象の {value1} 件のうち、完了しているのは {value2} 件です。完了したものは一覧から外れ、未完了の {value3} 件はオンステージに残ります。', { value0: activeSprint.name, value1: finishPreview.total, value2: finishPreview.closed, value3: finishPreview.remaining })"
    :confirm-label="$ui('終了する')"
    :busy="busy"
    @cancel="confirmSprintFinish = false"
    @confirm="runFinishSprint"
  />
</template>
