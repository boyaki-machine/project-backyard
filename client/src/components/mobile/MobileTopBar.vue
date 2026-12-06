<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import MobileProjectChip from './MobileProjectChip.vue'
import { mobileBackOverride } from '../../composables/useMobileBack'
import { isTabRoot, parentPath, screenTitle } from '../../lib/mobileNav'
import { uiText } from '../../locales/ui'

/**
 * 上部バー（`GuiDesign.md` 2.7.3。高さ 50px）。
 *
 * - 左：`‹ 前の画面`。タブの先頭の画面ではプロジェクトの切替（iPad 横はレールが持つので出さない）
 * - 中央：画面名。大見出しを出している間は隠し、スクロールで大見出しが畳まれたら出す（原則1）
 * - 右：画面の操作。**各画面が `<Teleport defer to="#pb-mobile-actions">` で置く**
 *
 * **戻る操作は必ず置く**（2.7.2。全画面では iOS に「戻る」が無い）。履歴があれば1つ戻り、
 * 無ければ（共有された URL・ホーム画面から直接開いた）その画面の親（`parentPath`）へ移る。
 */
const props = defineProps<{ titleShown: boolean; withProjectChip: boolean }>()

const route = useRoute()
const router = useRouter()

/** 画面の中の段（URL を持たない）が戻る先と画面名を差し替えているとき（`useMobileBack`） */
const override = computed(() => mobileBackOverride.value)

const title = computed(() => override.value?.title ?? screenTitle(route.path))

/**
 * vue-router は `history.state.back` に1つ前のパスを持つ。`history.state` は反応しないので、
 * ルートが変わるたびに読み直す。
 */
const historyBack = computed<string | null>(() => {
  void route.fullPath
  const back: unknown = window.history.state?.back
  // ログインの直後は1つ前が /login になる。戻ってもガードが /projects へ送り返すだけなので使わない
  return typeof back === 'string' && !back.startsWith('/login') ? back : null
})

const back = computed<{ label: string; go: () => void } | null>(() => {
  if (override.value !== null) return { label: override.value.label, go: override.value.go }
  if (isTabRoot(route.path)) return null
  if (historyBack.value !== null) {
    const path = historyBack.value.split(/[?#]/)[0]
    return { label: screenTitle(path) || uiText('戻る'), go: () => router.back() }
  }
  const parent = parentPath(route)
  if (parent === null) return null
  return { label: screenTitle(parent) || uiText('戻る'), go: () => void router.replace(parent) }
})

/** 「その他」は画面の先頭に切替を持つ（2.7.3）ので、上部バーには重ねて出さない */
const showChip = computed(() => back.value === null && props.withProjectChip && route.path !== '/more')
</script>

<template>
  <header class="topbar" data-testid="mobile-topbar">
    <div class="side left">
      <button v-if="back" type="button" class="back" data-testid="mobile-back" @click="back.go()">
        <svg viewBox="0 0 16 16" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m10 3-5 5 5 5" />
        </svg>
        <span class="back-label">{{ back.label }}</span>
      </button>
      <MobileProjectChip v-else-if="showChip" />
    </div>
    <div class="title" :class="{ shown: titleShown }" :aria-hidden="!titleShown">{{ title }}</div>
    <div id="pb-mobile-actions" class="side right"></div>
  </header>
</template>

<style scoped>
.topbar {
  display: grid;
  flex: none;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  height: calc(50px + env(safe-area-inset-top));
  padding: env(safe-area-inset-top) 6px 0;
  border-bottom: 1px solid transparent;
  background: color-mix(in oklch, var(--pb-bg) 82%, transparent);
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
}

.side {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.right {
  justify-content: flex-end;
}

.title {
  overflow: hidden;
  max-width: 50vw;
  font-size: 16px;
  font-weight: 650;
  white-space: nowrap;
  text-overflow: ellipsis;
  opacity: 0;
  transition: opacity 0.15s;
}

.title.shown {
  opacity: 1;
}

.back {
  display: inline-flex;
  align-items: center;
  gap: 0;
  min-width: 44px;
  min-height: 44px;
  max-width: 100%;
  padding: 0 8px 0 2px;
  border: 0;
  background: none;
  color: var(--pb-accent);
  font-size: 16px;
}

.back-label {
  overflow: hidden;
  min-width: 0;
  white-space: nowrap;
  text-overflow: ellipsis;
}

@media (prefers-reduced-motion: reduce) {
  .title {
    transition: none;
  }
}
</style>
