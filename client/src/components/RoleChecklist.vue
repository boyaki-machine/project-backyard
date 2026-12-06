<script setup lang="ts">
/**
 * プロジェクトロールの選択（`GuiDesign.md` 5.9.2 / 5.6.2）。
 *
 * **1人が複数のロールを持てる**（`Design.md` 6.4.3）ので、チェックボックスで並べる。
 * 選択肢・表示名・説明・並びは `GET /roles?scope=project` が正本（画面は対応表を持たない）。
 *
 * **付けられないロールは消さずに `disabled` にし、理由を添える**（付与の上限）。どれが
 * 付けられないかは呼び出し側が決める——プロジェクト側の口には上限があり、管理者側の口には無い。
 */
import { computed } from 'vue'

import { useRolesStore } from '../stores/roles'

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    /** 付けも外しもできないロール → 理由 */
    locked?: Record<string, string>
    disabled?: boolean
  }>(),
  { locked: () => ({}), disabled: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()

const rolesStore = useRolesStore()
const roles = computed(() => rolesStore.projectRoles)

function toggle(key: string, checked: boolean): void {
  const next = props.modelValue.filter((k) => k !== key)
  if (checked) next.push(key)
  // 並びは role.sort_order（選択肢の並び）にそろえる
  const order = roles.value.map((r) => r.key)
  next.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  emit('update:modelValue', next)
}
</script>

<template>
  <div class="role-checklist" role="group" :aria-label="$ui('ロール')">
    <label v-for="r in roles" :key="r.key" class="choice" :class="{ locked: locked[r.key] }">
      <input
        type="checkbox"
        name="roles"
        :value="r.key"
        :checked="modelValue.includes(r.key)"
        :disabled="disabled || locked[r.key] !== undefined"
        @change="toggle(r.key, ($event.target as HTMLInputElement).checked)"
      />
      <span class="choice-body">
        <span class="choice-label">{{ rolesStore.roleLabel(r.key) }}</span>
        <span class="choice-description">{{ rolesStore.roleDescription(r.key) }}</span>
        <span v-if="locked[r.key]" class="choice-reason">{{ locked[r.key] }}</span>
      </span>
    </label>
  </div>
</template>

<style scoped>
.role-checklist {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-1);
}

.choice {
  display: flex;
  align-items: flex-start;
  gap: var(--pb-space-2);
  padding: var(--pb-space-1) 0;
  cursor: pointer;
}

.choice.locked {
  cursor: default;
}

.choice input {
  margin-top: 3px;
}

.choice-body {
  display: flex;
  flex-direction: column;
}

.choice-description,
.choice-reason {
  color: var(--pb-text-muted);
  font-size: 13px;
}
</style>
