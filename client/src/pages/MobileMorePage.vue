<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

import MainMenuIcon from '../components/MainMenuIcon.vue'
import InstallHint from '../components/mobile/InstallHint.vue'
import MobileMenuIcon from '../components/mobile/MobileMenuIcon.vue'
import MobileProjectChip from '../components/mobile/MobileProjectChip.vue'
import { useMobileMenu, useMobileProject } from '../composables/useMobileMenu'
import { useAuthStore } from '../stores/auth'
import { useUiStore } from '../stores/ui'
import { APP_VERSION } from '../version'

/**
 * 「その他」（`GuiDesign.md` 2.7.3）。下部タブに入らない画面への入口。
 *
 * 並び：（ブラウザで開いているときだけ）ホーム画面に追加する手順（2.7.2）→ プロジェクトの切替 → `プロジェクト`（ガント・タイムライン・Docs・進捗分析・プロジェクト設定・
 * エージェント連携）→ `管理` → `自分` → `表示`（`PC版で表示`・ログアウト）。
 * **権限の無い項目は出さない**（4.3）。まとまりの項目が1つも無ければ見出しごと出さない。
 *
 * **モバイル表示だけの画面である。** PC 表示で開いたら（共有された URL・表示モードを切り替えた直後）
 * プロジェクト一覧へ送る。
 */
const auth = useAuthStore()
const ui = useUiStore()
const router = useRouter()
const { t } = useI18n()
const { projectKey } = useMobileProject()
const { projectItems, adminItems } = useMobileMenu(projectKey)

watchEffect(() => {
  if (!ui.mobile) void router.replace('/projects')
})

/** タブにある画面（ホーム・バックログ・検索）を除き、2.7.3 の並びにそろえる */
const MORE_ORDER = ['gantt', 'plugin', 'docs', 'insights', 'settings']
const projectRows = computed(() =>
  projectItems.value
    .filter((i) => !['dashboard', 'backlog', 'search'].includes(i.id))
    .map((i) => ({ item: i, rank: MORE_ORDER.indexOf(typeof i.icon === 'string' ? i.id : 'plugin') }))
    .sort((a, b) => a.rank - b.rank)
    .map((r) => r.item),
)

const loggingOut = ref(false)

async function logout() {
  if (loggingOut.value) return
  loggingOut.value = true
  try {
    await auth.logout()
    await router.replace('/login')
  } finally {
    loggingOut.value = false
  }
}
</script>

<template>
  <div class="more" data-testid="mobile-more">
    <InstallHint />
    <MobileProjectChip block class="chip" />

    <section v-if="projectRows.length > 0" class="sec">
      <h2 class="sec-title">{{ $ui('プロジェクト') }}</h2>
      <div class="group">
        <RouterLink v-for="item in projectRows" :key="item.id" class="row" :to="item.to" :data-item="item.id">
          <span class="icon" aria-hidden="true"><MobileMenuIcon :icon="item.icon" /></span>
          <span class="label">{{ item.label }}</span>
          <span class="chev" aria-hidden="true">›</span>
        </RouterLink>
      </div>
    </section>

    <section v-if="adminItems.length > 0" class="sec">
      <h2 class="sec-title">{{ t('menu.main.administration') }}</h2>
      <div class="group">
        <RouterLink v-for="item in adminItems" :key="item.id" class="row" :to="item.to" :data-item="item.id">
          <span class="icon" aria-hidden="true"><MobileMenuIcon :icon="item.icon" /></span>
          <span class="label">{{ item.label }}</span>
          <span class="chev" aria-hidden="true">›</span>
        </RouterLink>
      </div>
    </section>

    <section class="sec">
      <h2 class="sec-title">{{ $ui('自分') }}</h2>
      <div class="group">
        <RouterLink class="row" to="/me" data-item="me">
          <span class="icon" aria-hidden="true">⚙</span>
          <span class="label">{{ t('menu.user.settings') }}</span>
          <span class="chev" aria-hidden="true">›</span>
        </RouterLink>
        <!-- 接続の状態の確認と無効化（2.7.5）。登録と初回の接続は PC の画面で行う -->
        <RouterLink class="row" to="/me/agents" data-item="agents">
          <span class="icon" aria-hidden="true"><MobileMenuIcon icon="project-settings" /></span>
          <span class="label">{{ $ui('エージェント連携') }}</span>
          <span class="chev" aria-hidden="true">›</span>
        </RouterLink>
        <RouterLink class="row" to="/me/tokens" data-item="tokens">
          <span class="icon" aria-hidden="true">🔑</span>
          <span class="label">{{ t('menu.user.accessTokens') }}</span>
          <span class="chev" aria-hidden="true">›</span>
        </RouterLink>
        <RouterLink class="row" to="/projects" data-item="projects">
          <span class="icon" aria-hidden="true"><MainMenuIcon name="projects" /></span>
          <span class="label">{{ t('menu.main.projects') }}</span>
          <span class="chev" aria-hidden="true">›</span>
        </RouterLink>
      </div>
    </section>

    <section class="sec">
      <h2 class="sec-title">{{ $ui('表示') }}</h2>
      <div class="group">
        <!-- 表示モードを PC にする（2.7.1）。戻すときは自分の設定の「表示モード」で選ぶ -->
        <button type="button" class="row" data-item="pc" @click="ui.setViewMode('pc')">
          <span class="icon" aria-hidden="true">🖥</span>
          <span class="label">{{ $ui('PC版で表示') }}</span>
        </button>
        <button type="button" class="row danger" data-item="logout" :disabled="loggingOut" @click="logout">
          <span class="icon" aria-hidden="true">⏻</span>
          <span class="label">{{ t('menu.user.logout') }}</span>
        </button>
      </div>
    </section>

    <p class="version">PB v{{ APP_VERSION }}</p>
  </div>
</template>

<style scoped>
.more {
  padding: 0 16px 28px;
}

.chip {
  margin-bottom: 18px;
}

.sec {
  margin-bottom: 18px;
}

.sec-title {
  margin: 0 4px 6px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 600;
}

/* カード・グループは角丸 14px（2.7.8。PC の 6px より大きくして形でモバイル表示と分かるようにする） */
.group {
  overflow: hidden;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
}

.row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 48px;
  padding: 0 14px;
  border: 0;
  background: none;
  color: var(--pb-text);
  font: inherit;
  text-align: left;
  text-decoration: none;
}

.row + .row {
  border-top: 1px solid var(--pb-line);
}

.row:active {
  background: var(--pb-hover);
}

.row.danger {
  color: var(--pb-danger-text);
}

.icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  color: var(--pb-text-muted);
}

.icon :deep(svg) {
  width: 20px;
  height: 20px;
}

.label {
  flex: 1;
  min-width: 0;
}

.chev {
  color: var(--pb-text-muted);
  font-size: 20px;
}

.version {
  margin: 0 4px;
  color: var(--pb-text-muted);
  font-size: 12px;
}
</style>
