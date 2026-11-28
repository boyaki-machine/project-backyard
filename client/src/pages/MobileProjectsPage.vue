<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import * as projectsApi from '../api/projects'
import type { ProjectListItem } from '../api/projects'
import * as ticketsApi from '../api/tickets'
import { backlogTicketTypes } from '../api/tickets'
import { useMobileProject } from '../composables/useMobileMenu'
import { openCount } from '../lib/mobileHome'
import { uiText } from '../locales/ui'
import { useAuthStore } from '../stores/auth'

/**
 * プロジェクト一覧のモバイル表示（`GuiDesign.md` 2.7.5「プロジェクト一覧」）。PC の `ProjectsPage`（5.2）と
 * URL・API を共有する。**1枚のカードが1プロジェクト**で、自分の未完了数と全体の未完了数を出す。
 *
 * **自分の未完了数はプロジェクトごとに数える**（`GET /tickets?assignee=me&open=true&per_page=1` の `total`。
 * 一覧の API は持たない）。チケットを読む権限の無いプロジェクトは数えない。1件の失敗は、そのカードの数を
 * 出さないだけにする。
 *
 * アーカイブ済みは出さない（作成・アーカイブは PC の画面で行う）。押すとそのプロジェクトのホームへ進む。
 */
const auth = useAuthStore()
const router = useRouter()
const { projectKey, remember } = useMobileProject()

const projects = ref<ProjectListItem[]>([])
const mine = ref<Record<string, number | null>>({})
const loading = ref(true)
const error = ref<string | null>(null)

async function countMine(key: string): Promise<void> {
  if (!auth.canInProject(key, 'ticket.view')) return
  try {
    const res = await ticketsApi.listTickets(key, { assignee: 'me', open: 'true', type: backlogTicketTypes.join(','), per_page: 1 })
    mine.value = { ...mine.value, [key]: res.total }
  } catch {
    mine.value = { ...mine.value, [key]: null }
  }
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const res = await projectsApi.listProjects({ status: 'active', sort: 'name', order: 'asc', per_page: 200 })
    projects.value = res.items
    for (const p of res.items) void countMine(p.key)
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : uiText('通信に失敗しました')
  } finally {
    loading.value = false
  }
}

function open(p: ProjectListItem): void {
  remember(p.key)
  void router.push(`/p/${p.key}`)
}

onMounted(load)
</script>

<template>
  <div class="mp" data-testid="mobile-projects">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="loading" class="muted">{{ $ui('読み込み中…') }}</p>
    <p v-else-if="projects.length === 0" class="muted" data-testid="projects-empty">{{ $ui('参加しているプロジェクトはありません') }}</p>
    <div class="list">
      <button
        v-for="p in projects"
        :key="p.key"
        type="button"
        class="card"
        :class="{ current: p.key === projectKey }"
        data-testid="project-card"
        :data-key="p.key"
        @click="open(p)"
      >
        <span class="pk" aria-hidden="true">{{ p.key.slice(0, 3).toUpperCase() }}</span>
        <span class="body">
          <b class="name">{{ p.name }}</b>
          <small class="counts" data-testid="project-counts">
            <template v-if="mine[p.key] !== undefined && mine[p.key] !== null">{{ $ui('自分の未完了 {value0}件', { value0: mine[p.key]! }) }} ・ </template>{{ $ui('全体 {value0}件', { value0: openCount(p) }) }}
          </small>
        </span>
        <span class="go" aria-hidden="true">›</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.mp {
  padding: 0 16px 24px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* カードは角丸 14px（2.7.8） */
.card {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 64px;
  padding: 10px 14px;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
  text-align: left;
}

.card:active {
  background: var(--pb-elevated);
}

.pk {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 13px;
  background: var(--pb-active);
  font-size: 13px;
  font-weight: 800;
}

.card.current .pk {
  background: var(--pb-accent);
  color: var(--pb-on-accent);
}

.body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.counts {
  color: var(--pb-text-muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.go {
  flex: none;
  color: var(--pb-text-muted);
  font-size: 18px;
}

.muted {
  color: var(--pb-text-muted);
}

.error {
  color: var(--pb-danger-text);
}
</style>
