<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import ChipRow from '../components/mobile/ChipRow.vue'
import { listNotifications, readAllNotifications, setNotificationRead } from '../api/notifications'
import type { Notification, NotificationFilter } from '../api/notifications'
import { currentTimezone, formatDate, isoOf } from '../lib/datetime'
import { uiLocaleTag, uiText } from '../locales/ui'
import { useNotificationStore } from '../stores/notifications'

/**
 * 通知のモバイル表示（`GuiDesign.md` 2.7.5「通知」）。PC の `NotificationsPage`（5.16）と URL・API を共有する。
 *
 * - **未読は点で示し、押すと既読にしてチケットを開く**（行全体が1つのボタン。PC のように「読むだけ」と
 *   「移る」を分けない——指で押し分けるには行が小さい）
 * - `すべて既読` は上部バーの右（`#pb-mobile-actions`）
 * - 絞り込み（未読・すべて）は PC と同じ `filter` のクエリ。削除と未読へ戻すのは PC の画面で行う
 */
const PER_PAGE = 50

const route = useRoute()
const router = useRouter()
const store = useNotificationStore()

const filter = computed<NotificationFilter>(() => (route.query.filter === 'unread' ? 'unread' : 'all'))
const items = ref<Notification[]>([])
const total = ref(0)
const page = ref(1)
const loading = ref(false)
const error = ref<string | null>(null)
const hasMore = computed(() => items.value.length < total.value)

async function load(reset: boolean): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const next = reset ? 1 : page.value + 1
    const res = await listNotifications(filter.value, next, PER_PAGE)
    items.value = reset ? res.items : [...items.value, ...res.items]
    total.value = res.total
    page.value = next
  } catch (e) {
    error.value = e instanceof Error ? e.message : uiText('通知を読み込めませんでした')
  } finally {
    loading.value = false
  }
}

onMounted(() => void load(true))
watch(filter, () => void load(true))
// 未読数が増えたら先頭のページを引き直す（5.16「未読数の取り直し」）
watch(
  () => store.unread,
  (now, before) => {
    if (now > before) void load(true)
  },
)

const chips = computed(() => [
  { id: 'unread', label: uiText('未読'), count: store.unread, pressed: filter.value === 'unread' },
  { id: 'all', label: uiText('すべて'), pressed: filter.value === 'all' },
])

function onChip(id: string): void {
  void router.replace({ query: { ...route.query, filter: id === 'unread' ? 'unread' : undefined } })
}

function dayLabel(ms: number): string {
  const weekday = new Intl.DateTimeFormat(uiLocaleTag(), { weekday: 'short', timeZone: currentTimezone() ?? undefined }).format(new Date(ms))
  return uiText('{date}（{weekday}）', { date: formatDate(ms), weekday })
}

function timeOf(ms: number): string {
  return new Intl.DateTimeFormat(uiLocaleTag(), { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: currentTimezone() ?? undefined }).format(new Date(ms))
}

const groups = computed(() => {
  const out: { day: string; rows: Notification[] }[] = []
  for (const n of items.value) {
    const day = dayLabel(n.created_at)
    const last = out[out.length - 1]
    if (last && last.day === day) last.rows.push(n)
    else out.push({ day, rows: [n] })
  }
  return out
})

/** 既読にしてから移る。既読にできなくても移る（読みたいものへ辿り着くのが先） */
async function open(n: Notification): Promise<void> {
  if (n.read_at === null) {
    try {
      const next = await setNotificationRead(n.id, true)
      items.value = items.value.map((x) => (x.id === next.id ? next : x))
      store.unread = Math.max(0, store.unread - 1)
    } catch (e) {
      error.value = e instanceof Error ? e.message : uiText('通知を更新できませんでした')
    }
  }
  await router.push(n.link)
}

async function readAll(): Promise<void> {
  try {
    await readAllNotifications()
    store.unread = 0
    await load(true)
  } catch (e) {
    error.value = e instanceof Error ? e.message : uiText('通知を更新できませんでした')
  }
}
</script>

<template>
  <div class="mn" data-testid="mobile-notifications">
    <Teleport defer to="#pb-mobile-actions">
      <button type="button" class="ib" :disabled="store.unread === 0" data-testid="notifications-read-all" @click="readAll">
        {{ $ui('すべて既読') }}
      </button>
    </Teleport>

    <ChipRow :chips="chips" :label="$ui('通知を絞り込む')" data-testid="notifications-chips" @toggle="onChip" />
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!loading && items.length === 0 && !error" class="muted" data-testid="notifications-empty">{{ $ui('通知はありません') }}</p>

    <section v-for="g in groups" :key="g.day">
      <div class="gh"><span>{{ g.day }}</span></div>
      <div class="group">
        <button
          v-for="n in g.rows"
          :key="n.id"
          type="button"
          class="nt"
          :class="{ read: n.read_at !== null }"
          data-testid="notification"
          :data-id="n.id"
          @click="open(n)"
        >
          <span class="dot" :aria-label="n.read_at === null ? $ui('未読') : $ui('既読')"></span>
          <span class="tx">
            <span class="title">{{ n.title }}</span>
            <span v-if="n.body" class="body">{{ n.body.split('\n')[0] }}</span>
            <time :datetime="isoOf(n.created_at)">{{ timeOf(n.created_at) }} ・ {{ n.source.name }}</time>
          </span>
          <span class="go" aria-hidden="true">›</span>
        </button>
      </div>
    </section>

    <button v-if="hasMore" type="button" class="more" :disabled="loading" @click="load(false)">{{ $ui('さらに表示') }}</button>
  </div>
</template>

<style scoped>
.mn {
  padding: 0 16px 24px;
}

.ib {
  min-height: 44px;
  padding: 0 10px;
  border: 0;
  background: none;
  color: var(--pb-accent);
  font: inherit;
}

.ib:disabled {
  color: var(--pb-text-muted);
}

.gh {
  margin: 18px 4px 8px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.group {
  overflow: hidden;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
}

.nt {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  min-height: 56px;
  padding: 12px 14px;
  border: 0;
  border-top: 1px solid var(--pb-line);
  background: none;
  color: var(--pb-text);
  font: inherit;
  font-size: 14.5px;
  text-align: left;
}

.nt:first-child {
  border-top: 0;
}

.nt:active {
  background: var(--pb-elevated);
}

/* 未読は点（2.7.5）。既読は点を消し、文字を沈める */
.dot {
  flex: none;
  width: 9px;
  height: 9px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--pb-accent);
}

.nt.read .dot {
  background: transparent;
}

.nt.read .title,
.nt.read .body {
  color: var(--pb-text-muted);
}

.tx {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.title {
  font-weight: 650;
}

.nt.read .title {
  font-weight: 500;
}

.body {
  color: var(--pb-text);
}

time {
  color: var(--pb-text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.go {
  flex: none;
  align-self: center;
  color: var(--pb-text-muted);
  font-size: 18px;
}

.more {
  width: 100%;
  min-height: 44px;
  margin-top: 10px;
  border: 0;
  background: none;
  color: var(--pb-accent);
  font: inherit;
}

.muted {
  color: var(--pb-text-muted);
}

.error {
  color: var(--pb-danger-text);
}
</style>
