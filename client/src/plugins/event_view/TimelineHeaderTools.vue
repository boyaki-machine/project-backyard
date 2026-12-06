<script lang="ts">
import type { Ref } from 'vue'

import type { ActionItem } from '../../components/UserActionsMenu.vue'
import type { Tag } from '../../api/tags'
import type { EpicChoice } from './EpicChecklist.vue'
import type { BaselineSummary } from './model'
import type { SpanKey, ZoomKey } from './time'

/** 見出しで開くパネル。開いているのは常に1つだけ */
export type TimelineMenu = 'rows' | 'filter' | 'baseline' | 'span'

/**
 * `TimelinePage` が見出しの道具へ渡す文脈（pb-431）。
 *
 * **開いているパネル（`openMenu`）は画面と共有する。** 版の推移を始める・チケットを作る・対象エピックを
 * 選ぶといった画面の操作が、開いているパネルを閉じるため。見る範囲はすべて URL のクエリにあり、
 * 部品は `setQuery` で書き換える。
 */
export interface TimelineHeaderContext {
  openMenu: Ref<TimelineMenu | null>
  queryValue: (name: string) => string
  setQuery: (patch: Record<string, string>) => void
  /** 行の絞り込み（URL の `parent`）・タイムライン対象エピック・エピックの候補 */
  rowFilter: Readonly<Ref<number[]>>
  timelineEpics: Readonly<Ref<number[]>>
  epicChoices: Readonly<Ref<EpicChoice[]>>
  sleeveStyle: (seq: number) => Record<string, string>
  members: Readonly<Ref<{ actor_id: string; display_name: string }[]>>
  statuses: Readonly<Ref<{ key: string; name: string }[]>>
  tags: Readonly<Ref<Tag[]>>
  currentZoom: Readonly<Ref<ZoomKey | null>>
  pickZoom: (k: ZoomKey) => void
  toNow: () => void
  spanKey: Readonly<Ref<SpanKey | null>>
  atMs: Readonly<Ref<number | null>>
  spanChip: Readonly<Ref<string>>
  pickAt: (raw: string) => void
  pickSpan: (raw: string) => void
  viewTz: Readonly<Ref<string>>
  selectedBaseline: Readonly<Ref<BaselineSummary | null>>
  selectedBaselineId: Readonly<Ref<string | null>>
  baselineList: Readonly<Ref<BaselineSummary[]>>
  nameOf: (b: BaselineSummary) => string
  canManageBaselines: Readonly<Ref<boolean>>
  /** 消すか確かめている版。版の一覧の `[⋯]` から入れる */
  deleting: Ref<BaselineSummary | null>
  startStep: () => void
  pollWarn: Readonly<Ref<boolean>>
  pollAge: Readonly<Ref<string>>
  /** メニュー `[⋯]` の項目と、選んだときの操作（`baseline` は部品が版の一覧を開く） */
  moreItems: Readonly<Ref<ActionItem[]>>
  onMore: (key: string) => void
}
</script>

<script setup lang="ts">
/**
 * タイムラインの見出しの道具（`GuiDesign.md` 5.15「ヘッダとメニュー」「表示期間」）。
 * `TimelinePage` から切り出した（pb-431）。
 *
 * 行・絞り込み・拡大縮小の段階・`[いま]`・表示期間・重ねている版の札・取得の経過・メニュー `[⋯]` と版の一覧を並べる。
 * パネルの外を押したら閉じる。
 */
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'

import UserActionsMenu from '../../components/UserActionsMenu.vue'
import { statusCategoryLabels, statusCategoryOrder } from '../../api/tickets'
import { statusLabel } from '../../lib/catalogLabels'
import { uiText } from '../../locales/ui'
import { SPAN_ORDER, ZOOM_ORDER, toLocalInput } from './time'
import { spanLabelSources } from './useTimelineClock'

const props = defineProps<{ ctx: TimelineHeaderContext }>()

// 文脈は差し替わらない。ref のまま取り出し、テンプレートでは値として読む
const {
  openMenu, queryValue, setQuery, rowFilter, timelineEpics, epicChoices, sleeveStyle, members, statuses, tags,
  currentZoom, pickZoom, toNow, spanKey, atMs, spanChip, pickAt, pickSpan, viewTz,
  selectedBaseline, selectedBaselineId, baselineList, nameOf, canManageBaselines, deleting, startStep,
  pollWarn, pollAge, moreItems,
} = props.ctx

const toolsEl = useTemplateRef<HTMLElement>('toolsEl')

function toggleMenu(m: TimelineMenu): void {
  openMenu.value = openMenu.value === m ? null : m
}

function onMore(key: string): void {
  if (key === 'baseline') openMenu.value = 'baseline'
  else props.ctx.onMore(key)
}

function onDocumentPointerDown(e: PointerEvent): void {
  if (openMenu.value === null) return
  const t = e.target as HTMLElement
  if (toolsEl.value?.contains(t) || t.closest?.('[role="dialog"], [role="menu"], .actions-panel')) return
  openMenu.value = null
}

onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onUnmounted(() => document.removeEventListener('pointerdown', onDocumentPointerDown))

// ── 行 ───────────────────────────────────────────────────────

/** 行の候補：タイムライン対象エピック（`sort_key` の順） */
const rowChoices = computed(() => {
  const chosen = new Set(timelineEpics.value)
  return epicChoices.value.filter((c) => chosen.has(c.seq))
})
const rowSelected = computed(() => (rowFilter.value.length > 0 ? rowFilter.value : rowChoices.value.map((c) => c.seq)))
const rowFiltered = computed(() => rowFilter.value.length > 0 && rowFilter.value.length < rowChoices.value.length)
const rowSummary = computed(() => {
  if (!rowFiltered.value) return ''
  const names = rowChoices.value.filter((c) => rowFilter.value.includes(c.seq)).map((c) => c.title)
  if (names.length === 0) return ''
  return names.length > 1 ? uiText('{value0}ほか{value1}', { value0: names[0], value1: names.length - 1 }) : names[0]!
})

function setRows(seqs: number[]): void {
  const all = rowChoices.value.map((c) => c.seq)
  const picked = all.filter((s) => seqs.includes(s))
  setQuery({ parent: picked.length === 0 || picked.length === all.length ? '' : picked.join(',') })
}

// ── 絞り込み（担当・状態・タグ）────────────────────────────────────

const STATE_KEYS = ['status', 'status_category', 'open'] as const

const stateValue = computed<string>(() => {
  for (const k of STATE_KEYS) {
    const v = queryValue(k)
    if (v !== '') return `${k}:${v}`
  }
  return ''
})

function setState(selected: string): void {
  const patch: Record<string, string> = {}
  for (const k of STATE_KEYS) patch[k] = ''
  if (selected !== '') {
    const at = selected.indexOf(':')
    patch[selected.slice(0, at)] = selected.slice(at + 1)
  }
  setQuery(patch)
}

const filterCount = computed(
  () => (queryValue('assignee') !== '' ? 1 : 0) + (queryValue('tag') !== '' ? 1 : 0) + (stateValue.value !== '' ? 1 : 0),
)

function clearFilters(): void {
  setQuery({ assignee: '', tag: '', status: '', status_category: '', open: '' })
}

// ── 拡大縮小と表示期間 ─────────────────────────────────────────

const zoomLabelSources: Record<ZoomKey, string> = { sec: '秒', min: '分', hour: '時' }

/** 開始日時の入力（見る人のタイムゾーンの壁時計） */
const atInput = computed(() => (atMs.value === null ? '' : toLocalInput(viewTz.value, atMs.value)))
/**
 * 入力中の開始日時。**入力欄は URL の値ではなくこれを表示する**——画面は「⟳ ○秒前」で毎秒描き直され、
 * Vue は描き直しのたびに `value` を書き戻すので、URL の値で束ねるとカレンダーが確定前に入れた値が消える。
 * URL の値が変わったとき・パネルを開いたときだけ合わせ直す
 */
const atDraft = ref('')
watch(
  [atInput, () => openMenu.value === 'span'],
  ([v]) => {
    atDraft.value = v
  },
  { immediate: true },
)

// ── 版 ───────────────────────────────────────────────────────

const baselineChip = computed(() =>
  selectedBaseline.value ? nameOf(selectedBaseline.value) : uiText('重ねない'),
)

function baselineMenuItems(): { key: string; label: string; danger: boolean }[] {
  return [{ key: 'delete', label: uiText('この版を消す'), danger: true }]
}
</script>

<template>
  <div ref="toolsEl" class="tl-tools">
    <!-- 行（見る人ごとの絞り込み。URL の parent） -->
    <div class="tl-dd">
      <button type="button" class="tl-chip" :class="{ on: rowFiltered }" :aria-expanded="openMenu === 'rows'" @click="toggleMenu('rows')">
        <span class="k">{{ $ui('表示するエピック') }}</span> {{ rowSelected.length }}/{{ rowChoices.length }} ▾
      </button>
      <div v-if="openMenu === 'rows'" class="tl-panel">
        <p class="ph">{{ $ui('見る行（エピック）を選ぶ。URL に残ります') }}</p>
        <label v-for="c in rowChoices" :key="c.seq" class="tl-check">
          <input
            type="checkbox"
            :checked="rowSelected.includes(c.seq)"
            @change="setRows(($event.target as HTMLInputElement).checked ? [...rowSelected, c.seq] : rowSelected.filter((s) => s !== c.seq))"
          />
          <span class="sw" :style="sleeveStyle(c.seq)" aria-hidden="true"></span>
          <span class="tl-check-title">{{ c.title }}</span>
        </label>
        <div class="pf">
          <button type="button" class="secondary small" @click="setRows([])">{{ $ui('全行') }}</button>
        </div>
      </div>
    </div>
    <span v-if="rowSummary" class="tl-rowsum" :title="rowSummary">{{ rowSummary }}</span>

    <div class="tl-dd">
      <button type="button" class="tl-chip" :class="{ on: filterCount > 0 }" :aria-expanded="openMenu === 'filter'" @click="toggleMenu('filter')">
        {{ $ui('絞り込み') }}<template v-if="filterCount > 0">（{{ filterCount }}）</template> ▾
      </button>
      <div v-if="openMenu === 'filter'" class="tl-panel tl-filter">
        <label class="filter">
          <span class="filter-label">{{ $ui('担当') }}</span>
          <select :value="queryValue('assignee')" @change="setQuery({ assignee: ($event.target as HTMLSelectElement).value })">
            <option value="">{{ $ui('すべて') }}</option>
            <option value="me">{{ $ui('自分') }}</option>
            <option value="none">{{ $ui('未割当') }}</option>
            <option v-for="m in members" :key="m.actor_id" :value="m.actor_id">{{ m.display_name }}</option>
          </select>
        </label>
        <label class="filter">
          <span class="filter-label">{{ $ui('状態') }}</span>
          <select :value="stateValue" @change="setState(($event.target as HTMLSelectElement).value)">
            <option value="">{{ $ui('すべて') }}</option>
            <optgroup :label="$ui('進み具合')">
              <option value="open:true">{{ $ui('未完了') }}</option>
              <option value="open:false">{{ $ui('完了') }}</option>
            </optgroup>
            <optgroup :label="$ui('区分')">
              <option v-for="c in statusCategoryOrder" :key="c" :value="`status_category:${c}`">{{ statusCategoryLabels[c] }}</option>
            </optgroup>
            <optgroup :label="$ui('ステータス')">
              <option v-for="s in statuses" :key="s.key" :value="`status:${s.key}`">{{ statusLabel(s.key, s.name) }}</option>
            </optgroup>
          </select>
        </label>
        <label class="filter">
          <span class="filter-label">{{ $ui('タグ') }}</span>
          <select :value="queryValue('tag')" @change="setQuery({ tag: ($event.target as HTMLSelectElement).value })">
            <option value="">{{ $ui('すべて') }}</option>
            <option value="none">{{ $ui('未分類') }}</option>
            <option v-for="t in tags" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
        </label>
        <button type="button" class="secondary small" :disabled="filterCount === 0" @click="clearFilters">{{ $ui('解除') }}</button>
      </div>
    </div>

    <div class="tl-seg" role="group" :aria-label="$ui('拡大縮小の段階')">
      <button v-for="k in ZOOM_ORDER" :key="k" type="button" :aria-pressed="currentZoom === k" @click="pickZoom(k)">
        {{ $ui(zoomLabelSources[k]) }}
      </button>
    </div>
    <button type="button" class="secondary small" @click="toNow">{{ $ui('いま') }}</button>
    <!-- 表示期間（5.15「表示期間」。pb-320）。開始日時と期間で、本体の幅にちょうど収める。
         ヘッダが詰まるので、選んだ期間の札だけを出し、入力はパネルに畳む。
         チップは見出しの右寄りにあるので、パネルはチップの右端に揃えて左へ開く（右へ開くと画面の外へ切れる） -->
    <div class="tl-dd">
      <button type="button" class="tl-chip" :class="{ on: spanKey !== null || atMs !== null }" :aria-expanded="openMenu === 'span'" @click="toggleMenu('span')">
        {{ spanChip }} ▾
      </button>
      <div v-if="openMenu === 'span'" class="tl-panel right tl-span" role="group" :aria-label="$ui('表示期間')">
        <label class="filter">
          <span class="filter-label">{{ $ui('開始日時') }}</span>
          <input
            type="datetime-local"
            class="tl-at"
            :value="atDraft"
            :title="$ui('開始日時（空なら「いま」）')"
            @input="atDraft = ($event.target as HTMLInputElement).value"
            @change="pickAt(($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="filter">
          <span class="filter-label">{{ $ui('期間') }}</span>
          <select class="tl-spansel" :value="spanKey ?? ''" @change="pickSpan(($event.target as HTMLSelectElement).value)">
            <option value="">{{ $ui('指定しない') }}</option>
            <option v-for="k in SPAN_ORDER" :key="k" :value="k">{{ $ui(spanLabelSources[k]) }}</option>
          </select>
        </label>
        <button type="button" class="secondary small" :disabled="spanKey === null && atMs === null" @click="setQuery({ span: '', at: '' })">{{ $ui('解除') }}</button>
      </div>
    </div>
    <span class="tl-vsep" aria-hidden="true"></span>

    <!-- 重ねている版の札（押せない表示。pb-322）。重ねていなければ出さない -->
    <span v-if="selectedBaseline !== null" class="tl-chip tl-chip-static on" :title="baselineChip">
      <span class="k">{{ $ui('当初計画') }}</span> {{ baselineChip }}
    </span>
    <span class="tl-poll mono" :class="{ warn: pollWarn }" :title="$ui('5秒ごとに取り直します')">{{ pollAge }}</span>
    <!-- メニュー（5.15「ヘッダとメニュー」）。版の一覧はこの下に開く -->
    <div class="tl-dd tl-more">
      <UserActionsMenu :items="moreItems" :label="$ui('タイムラインのメニュー')" @select="onMore" />
      <div v-if="openMenu === 'baseline'" class="tl-panel right tl-versions">
        <p class="ph">{{ $ui('重ねる版（保存した日時の新しい順）') }}</p>
        <label class="tl-check">
          <input type="radio" name="tl-baseline" :checked="selectedBaselineId === null" @change="setQuery({ baseline: 'none' }); openMenu = null" />
          {{ $ui('重ねない') }}
        </label>
        <p v-if="baselineList.length === 0" class="tl-hint">{{ $ui('保存した版はまだありません') }}</p>
        <div v-for="b in baselineList" :key="b.id" class="tl-vrow">
          <label class="tl-check">
            <input
              type="radio"
              name="tl-baseline"
              :checked="selectedBaselineId === b.id"
              @change="setQuery({ baseline: b.id === baselineList[0]?.id ? '' : b.id }); openMenu = null"
            />
            <span class="tl-check-title">{{ nameOf(b) }}</span>
            <span class="tl-who">{{ b.created_by.display_name }}</span>
          </label>
          <UserActionsMenu
            v-if="canManageBaselines"
            compact
            :items="baselineMenuItems()"
            :label="$ui('{value0} の版の操作', { value0: nameOf(b) })"
            @select="deleting = b"
          />
        </div>
        <div class="pf">
          <button type="button" class="secondary small" :disabled="baselineList.length === 0" @click="startStep">
            {{ $ui('タイムライン変更推移を見る（最初の版 → いま）') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tl-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  min-width: 0;
}

.tl-dd {
  position: relative;
  flex: none;
}

.tl-chip {
  font: inherit;
  font-size: 12px;
  color: var(--pb-text);
  background: var(--pb-bg);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  padding: 3px 8px;
  cursor: pointer;
  white-space: nowrap;
}

.tl-chip {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tl-chip:hover {
  background: var(--pb-hover);
}

.tl-chip.on {
  border-color: var(--pb-accent);
  box-shadow: inset 0 0 0 1px var(--pb-accent);
}

.tl-chip .k {
  color: var(--pb-text-muted);
}

/* 重ねている版の札（押せない表示。pb-322）。ボタンに見せないよう地と枠を消し、破線で「計画」を示す */
.tl-chip-static,
.tl-chip-static:hover {
  display: inline-block;
  cursor: default;
  background: none;
  border-style: dashed;
  box-shadow: none;
}

.tl-tools :deep(button.small) {
  font-size: 12px;
  padding: 3px 10px;
  white-space: nowrap;
}

.tl-tools button[aria-pressed='true'] {
  background: var(--pb-accent);
  border-color: var(--pb-accent);
  color: var(--pb-on-accent);
}

.tl-rowsum {
  font-size: 12px;
  color: var(--pb-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 180px;
}

.tl-vsep {
  width: 1px;
  height: 20px;
  background: var(--pb-line);
  flex: none;
}

.tl-seg {
  display: inline-flex;
  flex: none;
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  overflow: hidden;
}

.tl-seg button {
  font: inherit;
  font-size: 12px;
  padding: 3px 10px;
  border: 0;
  border-left: 1px solid var(--pb-line);
  border-radius: 0;
  background: var(--pb-bg);
  color: var(--pb-text);
  cursor: pointer;
}

.tl-seg button:first-child {
  border-left: 0;
}

.tl-seg button[aria-pressed='true'] {
  background: var(--pb-accent);
  color: var(--pb-on-accent);
}

.tl-poll {
  font-size: 11px;
  color: var(--pb-text-muted);
  white-space: nowrap;
  min-width: 5.5em;
  text-align: right;
}

.tl-poll.warn {
  color: var(--pb-danger-text);
}

.tl-panel {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 30;
  display: grid;
  gap: 2px;
  min-width: 300px;
  max-width: 440px;
  padding: var(--pb-space-2);
  background: var(--pb-bg);
  border: 1px solid var(--pb-border);
  border-radius: 8px;
  box-shadow: var(--pb-shadow-2);
  font-size: 13px;
}

.tl-panel.right {
  left: auto;
  right: 0;
}

.tl-versions {
  min-width: 380px;
}

.tl-panel .ph {
  margin: 0 0 4px;
  padding: 2px 4px 6px;
  font-size: 11px;
  color: var(--pb-text-muted);
  border-bottom: 1px solid var(--pb-line);
}

.tl-panel .pf {
  display: flex;
  gap: 6px;
  padding-top: 6px;
  margin-top: 4px;
  border-top: 1px solid var(--pb-line);
}

.tl-filter {
  gap: var(--pb-space-2);
}

.tl-span {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
}

.tl-at {
  width: 13em;
}

.filter {
  display: grid;
  gap: 2px;
}

.filter-label {
  font-size: 12px;
  color: var(--pb-text-muted);
}

.tl-check {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px;
  border-radius: 4px;
  cursor: pointer;
  min-width: 0;
}

.tl-check:hover {
  background: var(--pb-hover);
}

.tl-check-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.tl-check .sw {
  width: 8px;
  height: 14px;
  flex: none;
}

.tl-vrow {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tl-vrow .tl-check {
  flex: 1 1 auto;
}

.tl-who {
  flex: none;
  font-size: 11px;
  color: var(--pb-text-muted);
}

.tl-hint {
  margin: 0;
  padding: 4px;
  font-size: 12px;
  color: var(--pb-text-muted);
}

.mono {
  font-family: var(--pb-font-mono);
  font-variant-numeric: tabular-nums;
}

/* 768px 未満（タッチの無い端末で窓を狭めたとき。GuiDesign.md 2.4）は、見出しの道具を折り返す。
   見出しそのものの折り返しは TimelinePage が持つ。並び（5.15「ヘッダとメニュー」）は変えない */
@media (max-width: 767px) {
  .tl-tools {
    flex-wrap: wrap;
    row-gap: var(--pb-space-2);
  }

  /* ［⋯］は折り返した行の右端へ寄せる。メニューも版の一覧もボタンの右端に揃えて左へ開くので、
     左寄りに置くと画面の左へはみ出す */
  .tl-more {
    margin-left: auto;
  }

  /* 道具のパネル（表示するエピック・絞り込み・表示期間・版の一覧）は、見出しの直下に横幅いっぱいで出す。
     チップに揃えて開くと、折り返した後のチップの位置しだいで左右どちらかが画面の外へ切れる。
     基準を見出し（position: relative）へ移すため、`.tl-dd` の基準を外す */
  .tl-dd {
    position: static;
  }

  .tl-tools .tl-panel {
    top: calc(100% + 4px);
    left: var(--pb-space-3);
    right: var(--pb-space-3);
    min-width: 0;
    max-width: none;
  }
}
</style>
