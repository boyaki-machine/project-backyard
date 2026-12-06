<script setup lang="ts">
import { uiText } from '../locales/ui'
/**
 * チケット詳細の「関連チケット」とずらし（`GuiDesign.md` 5.5「関連チケット」「行と操作」、
 * `ApiDesign.md` 9.10.1）。`TicketDetailPane` から切り出した（pb-429）。
 *
 * 詳細の状態（`ticket`・`busy`）は詳細と共有する（`ticketDetailContext.ts`）。
 * 閲覧の権限（`plan.view`）で区画ごと出すかどうかは詳細が決める。
 */
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import ConfirmDialog from './ConfirmDialog.vue'
import TicketLinkModal from './TicketLinkModal.vue'
import * as linksApi from '../api/links'
import { LAG_LINK_TYPES, MAX_LAG_DAYS, choiceToLink, formatLagClock, linkLabel, linkLabelTitle, parseLagClock } from '../api/links'
import type { LinkChoice, TicketLink } from '../api/links'
import type { Ticket } from '../api/tickets'
import { ticketTypeIcons, ticketTypeLabels } from '../api/tickets'
import { statusLabel } from '../lib/catalogLabels'
import { onEnterCommit } from './ticketDetailContext'
import type { TicketDetailContext } from './ticketDetailContext'

const props = defineProps<{
  ctx: TicketDetailContext
  projectKey: string
  /** 詳細が開いているチケット（ルートの `seq`）。相手の候補から落とし、変わったら書きかけを戻す */
  seq: number
  canEdit: boolean
  /** 相手の候補（詳細の `candidates`。いま一覧に出ているチケット） */
  candidates: Ticket[]
  /** 日付を持たない相手の番号（ガント。5.14「依存線」） */
  undatedSeqs?: number[]
  /** タイムラインから開いたときだけ、依存の4種を追加の選択肢に出す */
  timelineFields?: boolean
}>()

const ctx = props.ctx
const { ticket, busy, toApiError, movedAway, ticketTo } = ctx

/**
 * **詳細応答の `links` をそのまま使う**（`dod` と同じ理由）。
 *
 * **双方向が1本で返る。** `direction`（`outgoing` → `incoming`）、同じ向きの
 * 中は `link_type` → 相手の `seq` の昇順で、**画面で並べ替え直さない。**
 * **`ticket` に入るのは常に相手であって自分ではない。**
 */
const links = computed(() => ticket.value?.links ?? [])

const showLinkModal = ref(false)
const linkFieldErrors = ref<Record<string, string>>({})
/** 欄に紐づかない誤り（409 `already_exists`）。**モーダルの中に留める**（6.4） */
const linkFormError = ref('')
const linkError = ref('')
const linkToDelete = ref<TicketLink | null>(null)

/** 相手の候補。**自分自身は落とす**——サーバも 422 `self_link` で弾く（5.5） */
const linkCandidates = computed(() =>
  props.candidates.filter((c) => c.seq !== props.seq),
)

function openLinkModal(): void {
  linkFieldErrors.value = {}
  linkFormError.value = ''
  showLinkModal.value = true
}

/**
 * リンクを1件足す（9.10.1）。
 *
 * **`自後行` は API に無い。** `POST .../links` は**呼んだチケットが常に
 * `source`** になるので、`incoming` の行は直接作れない——**相手のチケットに
 * 対して `blocks` を作る**ことで同じ関係になる（5.5「追加のモーダル」）。
 *
 * その場合、応答は**相手側から見た `outgoing` の行**なので手元へは入れられない。
 * **詳細を取り直す**——この1つの場合だけ、往復が1回増える。
 */
async function saveLink(body: { targetSeq: number; choice: LinkChoice['value'] }): Promise<void> {
  const t = ticket.value
  if (t === null) return
  busy.value = true
  linkFieldErrors.value = {}
  linkFormError.value = ''
  try {
    const { linkType, reverse } = choiceToLink(body.choice)
    if (reverse) {
      await linksApi.createLink(props.projectKey, body.targetSeq, {
        target_seq: t.seq,
        link_type: linkType,
        // 既定と同じ値。**`FS`〜`SF` のときしか意味を持たない**（9.10.1）
        lag_days: 0,
        lag_seconds: 0,
      })
      await ctx.load()
      ctx.updated(ticket.value ?? t)
    } else {
      const created = await linksApi.createLink(props.projectKey, t.seq, {
        target_seq: body.targetSeq,
        link_type: linkType,
        lag_days: 0,
        lag_seconds: 0,
      })
      t.links = [...t.links, created].sort(compareLinks)
      ctx.updated(t)
    }
    showLinkModal.value = false
  } catch (e) {
    const err = toApiError(e)
    if (err.details.length > 0) {
      linkFieldErrors.value = Object.fromEntries(
        err.details.map((d) => [d.field, d.message]),
      )
    } else {
      // 409 `already_exists` はここに来る。**閉じずにモーダルの中へ出す**
      linkFormError.value = err.message
    }
  } finally {
    busy.value = false
  }
}

/** `direction`（`outgoing` → `incoming`）→ `link_type` → 相手の `seq`（9.10.1 と同じ順序） */
function compareLinks(a: TicketLink, b: TicketLink): number {
  if (a.direction !== b.direction) return a.direction === 'outgoing' ? -1 : 1
  if (a.link_type !== b.link_type) return a.link_type < b.link_type ? -1 : 1
  return a.ticket.seq - b.ticket.seq
}

// ── ずらし（5.5「行と操作」。`ApiDesign.md` 9.10.1 の PATCH。pb-231）──────

/** ずらしを直している行（リンクの id）。同時に1つだけ */
const lagEditing = ref<string | null>(null)
const lagDraft = ref('')
/** 秒のずらし（`時:分:秒`。`DbDesign.md` 6.6.3。pb-332） */
const lagClockDraft = ref('')

function canEditLag(l: TicketLink): boolean {
  return props.canEdit && LAG_LINK_TYPES.includes(l.link_type)
}

/** ずらしの日数の欄。**開くのは同時に1行だけ**なので、`v-for` の配列の先頭が開いている行の欄 */
const lagInputRef = useTemplateRef<HTMLInputElement[]>('lagInputRef')

async function startLag(l: TicketLink): Promise<void> {
  lagEditing.value = l.id
  lagDraft.value = String(l.lag_days)
  lagClockDraft.value = formatLagClock(l.lag_seconds)
  linkError.value = ''
  // チップを Enter で押したキーボードの人が、そのまま打てるように欄へ移る（GuiDesign.md 9.1。pb-434）
  await nextTick()
  lagInputRef.value?.[0]?.focus()
}

function cancelLag(): void {
  lagEditing.value = null
}

/**
 * ずらしを送る。**-365〜365 の整数だけを送る**（サーバも 422 で弾く）。成功したら行を
 * 差し替えて `updated` を出す——ガントの上で開いていれば、線の札と違反の印が描き直される。
 * 失敗したら編集を開いたまま、一覧の下に `message` を出す（6.4）。
 */
async function saveLag(l: TicketLink): Promise<void> {
  const t = ticket.value
  if (t === null) return
  // **`type="number"` の値は数になって届く**（7.4）。文字列として扱う前に String() を通す
  const raw = String(lagDraft.value).trim()
  const lag = Number(raw)
  if (raw === '' || !Number.isInteger(lag) || Math.abs(lag) > MAX_LAG_DAYS) {
    linkError.value = uiText('ずらしは -{value0}〜{value0} の整数で入れてください', { value0: MAX_LAG_DAYS })
    return
  }
  const sec = parseLagClock(lagClockDraft.value)
  if (sec === null) {
    linkError.value = uiText('時刻のずらしは 1日未満の 時:分:秒 で入れてください（例：0:10:00、-0:05:00）')
    return
  }
  // **変えた欄だけを送る**（9.10.1。pb-332）
  const body: { lag_days?: number; lag_seconds?: number } = {}
  if (lag !== l.lag_days) body.lag_days = lag
  if (sec !== l.lag_seconds) body.lag_seconds = sec
  if (Object.keys(body).length === 0) {
    lagEditing.value = null
    return
  }
  busy.value = true
  linkError.value = ''
  try {
    const next = await linksApi.updateLink(props.projectKey, t.seq, l.id, body)
    t.links = t.links.map((x) => (x.id === next.id ? next : x))
    if (!movedAway(t.seq)) lagEditing.value = null
    ctx.updated(t)
  } catch (e) {
    if (movedAway(t.seq)) return
    const err = toApiError(e)
    linkError.value = err.details[0]?.message ?? err.message
  } finally {
    busy.value = false
  }
}

async function runDeleteLink(): Promise<void> {
  const t = ticket.value
  const target = linkToDelete.value
  if (t === null || target === null) return
  busy.value = true
  linkError.value = ''
  try {
    // **`direction` を問わず消せる**（9.10.1）
    await linksApi.deleteLink(props.projectKey, t.seq, target.id)
    t.links = t.links.filter((l) => l.id !== target.id)
    ctx.updated(t)
  } catch (e) {
    linkError.value = toApiError(e).message
  } finally {
    linkToDelete.value = null
    busy.value = false
  }
}

/**
 * 削除の確認文（6.3）。**`incoming` は相手の詳細へ行かないと作り直せない**
 * ——`POST .../links` はこのチケットを常に `source` にするためである。
 */
const deleteLinkMessage = computed(() => {
  const l = linkToDelete.value
  if (l === null) return ''
  const label = linkLabel(l.link_type, l.direction, l.lag_days, l.lag_seconds)
  const head = uiText("「{value0}」の関連（{value1}-{value2}「{value3}」）を解除します。", { value0: label, value1: props.projectKey, value2: l.ticket.seq, value3: l.ticket.title })
  return l.direction === 'incoming'
    ? uiText("{value0}\n相手のチケットが起点の関連なので、戻すには {value1}-{value2} を開く必要があります。", { value0: head, value1: props.projectKey, value2: l.ticket.seq })
    : head
})

/**
 * **別のチケットへ切り替えたら、ずらしの編集と失敗の文言を戻す**（pb-433）。残すと、開いたままの
 * ずらしの編集が同じ関連を持つチケットへ戻ったときに見える
 */
watch(
  () => [props.projectKey, props.seq],
  () => {
    lagEditing.value = null
    linkError.value = ''
  },
)

// 移る前の片付けが、待っている間の失敗を数える（pb-436）
watch(linkError, (now) => {
  if (now) ctx.countFailure()
})
</script>

<template>
  <!-- 関連チケット（5.5「関連チケット」）。**双方向を1つのリストに混ぜる**
       ——サーバが `outgoing` と `incoming` の両方を1本で返す（9.10.1） -->
  <section class="block">
    <div class="block-head">
      <h3 class="block-title">{{ $ui('関連チケット') }}</h3>
      <button v-if="canEdit" type="button" class="block-add" @click="openLinkModal"> {{ $ui('+ 追加') }} </button>
    </div>
    <ul v-if="links.length > 0" class="rel-list">
      <li v-for="l in links" :key="l.id" class="rel-row">
        <!-- **`blocks` と依存の4種は主語を書く**（5.5）。行に出ているのは常に相手なので、
             「先行」だけだとその行のチケットが先行だと読める -->
        <!-- **FS〜SF はチップを押すとずらしを直せる**（5.5「行と操作」。pb-231） -->
        <span v-if="lagEditing === l.id" class="rel-lag">
          <label class="rel-lag-label">
            {{ $ui('ずらし') }}
            <input
              ref="lagInputRef"
              v-model="lagDraft"
              type="number"
              class="rel-lag-input"
              :min="-MAX_LAG_DAYS"
              :max="MAX_LAG_DAYS"
              step="1"
              :disabled="busy"
              :aria-label="$ui('ずらし（日）')"
              @keydown.enter="onEnterCommit($event, () => saveLag(l))"
              @keydown.esc.prevent="cancelLag"
            />
            {{ $ui('日') }}
          </label>
          <input
            v-model="lagClockDraft"
            type="text"
            class="rel-lag-clock"
            inputmode="numeric"
            placeholder="0:00:00"
            :disabled="busy"
            :aria-label="$ui('ずらし（時:分:秒）')"
            @keydown.enter="onEnterCommit($event, () => saveLag(l))"
            @keydown.esc.prevent="cancelLag"
          />
          <button type="button" class="ref-action" :disabled="busy" @click="saveLag(l)">{{ $ui('保存') }}</button>
          <button type="button" class="ref-action" :disabled="busy" @click="cancelLag">{{ $ui('取消') }}</button>
        </span>
        <button
          v-else-if="canEditLag(l)"
          type="button"
          class="rel-kind rel-kind-edit"
          :title="`${linkLabelTitle(l.link_type, l.direction)}\n${$ui('押すとずらしを変えられます')}`"
          @click="startLag(l)"
        >
          {{ linkLabel(l.link_type, l.direction, l.lag_days, l.lag_seconds) }}
        </button>
        <span
          v-else
          class="rel-kind"
          :title="linkLabelTitle(l.link_type, l.direction)"
        >
          {{ linkLabel(l.link_type, l.direction, l.lag_days, l.lag_seconds) }}
        </span>
        <!-- 行クリックでその相手の詳細を開く（子チケットと同じ） -->
        <RouterLink class="rel-main" :to="ticketTo(l.ticket.seq)">
          <span
            class="type-icon"
            :title="ticketTypeLabels[l.ticket.type]"
            aria-hidden="true"
          >
            {{ ticketTypeIcons[l.ticket.type] }}
          </span>
          <code class="child-id">{{ projectKey }}-{{ l.ticket.seq }}</code>
          <span class="child-title">{{ l.ticket.title }}</span>
          <span class="child-status">{{ statusLabel(l.ticket.status.key, l.ticket.status.name) }}</span>
          <span v-if="undatedSeqs?.includes(l.ticket.seq)" class="muted rel-undated">{{ $ui('日付なし・線は描かない') }}</span>
        </RouterLink>
        <button
          v-if="canEdit"
          type="button"
          class="ref-action ref-danger"
          @click="linkToDelete = l"
        > {{ $ui('削除') }} </button>
      </li>
    </ul>
    <p v-else class="ref-empty">{{ $ui('関連チケットはまだありません') }}</p>
    <p v-if="linkError" class="field-error" role="alert">{{ linkError }}</p>
  </section>

  <TicketLinkModal
    v-if="showLinkModal"
    :project-key="projectKey"
    :candidates="linkCandidates"
    :busy="busy"
    :field-errors="linkFieldErrors"
    :form-error="linkFormError"
    :with-dependencies="timelineFields"
    @close="showLinkModal = false"
    @save="saveLink"
  />

  <ConfirmDialog
    v-if="linkToDelete"
    :title="$ui('関連を解除しますか？')"
    :message="deleteLinkMessage"
    :confirm-label="$ui('解除する')"
    danger
    :busy="busy"
    @cancel="linkToDelete = null"
    @confirm="runDeleteLink"
  />
</template>

<style scoped src="./ticketDetailBlocks.css"></style>

<style scoped>
/* ── 関連チケット（5.5「関連チケット」）。手順18b ─────────────── */

.rel-list {
  list-style: none;
}

.rel-row {
  display: flex;
  align-items: center;
  gap: var(--pb-space-2);
  min-width: 0;
  padding: var(--pb-space-1) var(--pb-space-2);
  border-radius: var(--pb-radius);
}

.rel-row:hover {
  background: var(--pb-hover);
}

/* 関係のチップ。**枠線＋文字で表す**（8.6。有彩色を使わない）。
   **幅をそろえる**——4種のラベルが2〜3文字で、そろえないと ID の列が段違いになる */
.rel-kind {
  flex: none;
  min-width: 3.6em;
  padding: 1px var(--pb-space-2);
  border: 1px solid var(--pb-border);
  border-radius: 999px;
  color: var(--pb-text-muted);
  font-size: 11px;
  text-align: center;
  white-space: nowrap;
  cursor: help;
}

/* 押せるチップ（FS〜SF のずらし。pb-231）。形は .rel-kind のまま、押せることだけ足す */
.rel-kind-edit {
  background: none;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.rel-kind-edit:hover {
  border-color: var(--pb-accent);
  color: var(--pb-text);
}

.rel-lag {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: var(--pb-space-1);
  font-size: 12px;
}

.rel-lag-label {
  display: inline-flex;
  align-items: center;
  gap: var(--pb-space-1);
  color: var(--pb-text-muted);
}

.rel-lag-input {
  width: 5em;
}

.rel-lag-clock {
  width: 6.5em;
}

/* 行の本体。**`.child-*` の見た目をそのまま使う**（子チケットと同じ並びなので、
   別々に書くと同じものが2通りに見える） */
.rel-main {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--pb-space-2);
  min-width: 8em;
  overflow: hidden;
  color: inherit;
  text-decoration: none;
}

.rel-undated {
  flex: none;
  font-size: 12px;
}

.rel-main:hover .child-title {
  text-decoration: underline;
}
</style>
