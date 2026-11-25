<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { useMobileProject } from '../../composables/useMobileMenu'
import { switchedProjectPath } from '../../lib/projectSwitch'
import { useAuthStore } from '../../stores/auth'

/**
 * モバイル表示のプロジェクトの切替（`GuiDesign.md` 2.7.3。上部バーの左・レールの先頭・その他の先頭）。
 *
 * **選ぶのは端末の標準のピッカー（`<select>`）に任せる**（2.7.4）。札の上に透明な `<select>` を
 * 重ね、押すと iOS はホイール、Android は一覧が出る。
 *
 * 切り替えたら**同じ画面種別を保つ**（4.4。PC と同じ `switchedProjectPath`）。
 * プロジェクトの外の画面（通知・その他）では画面を移らず、タブの先に使うプロジェクトだけを変える。
 */
withDefaults(defineProps<{ block?: boolean }>(), { block: false })

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const { projectKey, routeKey, remember } = useMobileProject()

const current = computed(() => (projectKey.value === null ? undefined : auth.projectByKey(projectKey.value)))

function onPick(e: Event) {
  const key = (e.target as HTMLSelectElement).value
  if (key === '' || key === projectKey.value) return
  if (routeKey.value !== null) {
    void router.push(switchedProjectPath(route, routeKey.value, key, auth.canInProject))
    return
  }
  remember(key)
  // プロジェクト一覧はホームのタブの先頭。選んだら、そのプロジェクトのホームへ進む
  if (route.path === '/projects') void router.push(`/p/${key}`)
}
</script>

<template>
  <label class="chip" :class="{ block }" data-testid="mobile-project-chip">
    <span class="pk" aria-hidden="true">{{ (current?.key ?? '—').slice(0, 3).toUpperCase() }}</span>
    <span class="name">{{ current?.name ?? $ui('プロジェクトを選ぶ') }}</span>
    <svg class="chev" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="m4 6 4 4 4-4" />
    </svg>
    <select :value="projectKey ?? ''" :aria-label="$ui('プロジェクトを切り替える')" @change="onPick">
      <option v-if="projectKey === null" value="" disabled>{{ $ui('プロジェクトを選ぶ') }}</option>
      <option v-for="p in auth.projects" :key="p.key" :value="p.key">{{ p.name }}（{{ p.key }}）</option>
    </select>
  </label>
</template>

<style scoped>
.chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  min-height: 44px;
  padding: 0 10px 0 6px;
  border-radius: 12px;
  color: var(--pb-text);
  font-weight: 600;
}

.chip.block {
  display: flex;
  width: 100%;
  background: var(--pb-elevated);
}

.pk {
  display: grid;
  flex: none;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--pb-active);
  font-size: 11px;
  font-weight: 800;
}

.name {
  overflow: hidden;
  min-width: 0;
  max-width: 150px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.block .name {
  flex: 1;
  max-width: none;
}

.chev {
  flex: none;
  color: var(--pb-text-muted);
}

/* 札の全面を押せるように、透明なピッカーを重ねる（2.7.4 の 44px を札が持つ） */
select {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  /* iOS は 16px 未満の入力欄に触れると拡大する（2.7.4） */
  font-size: 16px;
}
</style>
