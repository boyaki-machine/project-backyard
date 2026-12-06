<script setup lang="ts">
/**
 * 設定の入口のリスト（`GuiDesign.md` 2.7.5「まとまりごとのリストから、項目ごとの画面へ進む」）。
 *
 * まとまり（見出しと行の束）を縦に積み、行を押すと `select` で項目のキーを知らせる。
 * **項目の画面を開くのは呼び出し側**（URL を持たせるかも呼び出し側が決める）。権限の無い項目は
 * 呼び出し側が渡さない。iPad 横で項目と並べるときは、開いている項目を `current` で示す。
 */
export interface SettingsItem {
  key: string
  label: string
  /** 行の2行目（いまの値の要約など）。取得済みの値だけで書く */
  sub?: string
}

export interface SettingsGroup {
  title: string
  items: SettingsItem[]
}

defineProps<{ groups: SettingsGroup[]; current?: string | null }>()
const emit = defineEmits<{ select: [key: string] }>()
</script>

<template>
  <div class="msettings" data-testid="mobile-settings-list">
    <section v-for="g in groups.filter((x) => x.items.length > 0)" :key="g.title" class="sec">
      <h2 class="sec-title">{{ g.title }}</h2>
      <div class="group">
        <button
          v-for="item in g.items"
          :key="item.key"
          type="button"
          class="row"
          :class="{ current: current === item.key }"
          :aria-current="current === item.key ? 'page' : undefined"
          :data-item="item.key"
          @click="emit('select', item.key)"
        >
          <span class="label">
            {{ item.label }}
            <small v-if="item.sub">{{ item.sub }}</small>
          </span>
          <span class="chev" aria-hidden="true">›</span>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.msettings {
  padding: 4px 16px 24px;
}

.sec + .sec {
  margin-top: 18px;
}

.sec-title {
  margin: 0 4px 6px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 600;
}

/* カード・グループは角丸 14px（2.7.8） */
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
  min-height: 56px;
  padding: 8px 14px;
  border: 0;
  background: none;
  color: var(--pb-text);
  font: inherit;
  font-size: 15px;
  text-align: left;
}

.row + .row {
  border-top: 1px solid var(--pb-line);
}

.row:active,
.row.current {
  background: var(--pb-hover);
}

/* 開いている項目を色だけで示さない（9.2）。太さでも分かるようにする */
.row.current .label {
  font-weight: 600;
}

.label {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.label small {
  overflow: hidden;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chev {
  color: var(--pb-text-muted);
  font-size: 20px;
}
</style>
