<script setup lang="ts">
import { ref } from 'vue'

import { dismissInstallHint, installHintDismissed, installPlatform, isStandalone } from '../../lib/homeScreen'

/**
 * ホーム画面に追加する手順（`GuiDesign.md` 2.7.2）。「その他」の先頭に置く。
 *
 * **ブラウザで開いている間、閉じるまで出す。** 全画面（ホーム画面から開いた）では出さない。
 * 閉じたかどうかはその端末のブラウザに保存する（`pb.install_hint_dismissed`）。
 *
 * **操作の場所（共有ボタン・⋮ など）は書かない。** ブラウザと版で変わる（iOS 26 の Safari は
 * 共有ボタンを「…」の中へ移した）。案内は「メニューまたは共有メニューから」の一文にとどめる。
 * 端末の判定は、iOS の注意を出すかどうかだけに使う——iOS は全画面と Safari でログインの状態を
 * 分けて持つので、開いた後にもう一度ログインが要る。
 */
const platform = installPlatform()
const open = ref(!isStandalone() && !installHintDismissed())

function close() {
  dismissInstallHint()
  open.value = false
}
</script>

<template>
  <section v-if="open" class="hint" data-testid="install-hint" :data-platform="platform" :aria-label="$ui('ホーム画面に追加')">
    <div class="head">
      <img class="icon" src="/apple-touch-icon.png" alt="" width="40" height="40" />
      <div class="title">
        <h2>{{ $ui('ホーム画面に追加') }}</h2>
        <p data-testid="install-hint-body">{{ $ui('ブラウザのメニューまたは共有メニューから「ホーム画面に追加」を選ぶと、アドレスバーの無い全画面で開けます。') }}</p>
      </div>
      <button type="button" class="close" data-testid="install-hint-close" :aria-label="$ui('案内を閉じる')" @click="close">×</button>
    </div>
    <p v-if="platform === 'ios'" class="note" data-testid="install-hint-ios-note">
      {{ $ui('※ 追加したアイコンから開いたら、もう一度ログインしてください。') }}
    </p>
  </section>
</template>

<style scoped>
/* 「その他」のグループと同じ角丸 14px（2.7.8） */
.hint {
  margin-bottom: 18px;
  padding: 14px;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
}

.head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.icon {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 9px;
}

.title {
  flex: 1;
  min-width: 0;
}

.title h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.title p {
  margin: 2px 0 0;
  color: var(--pb-text-muted);
  font-size: 13px;
  line-height: 1.5;
}

/* 押せる大きさは 44px（2.7.4） */
.close {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  margin: -10px -10px 0 0;
  border: 0;
  background: none;
  color: var(--pb-text-muted);
  font-size: 22px;
}

/* 注意は本文の下、アイコンの幅だけ字下げして見出しと左端をそろえる */
.note {
  margin: 8px 0 0 52px;
  font-size: 13px;
  line-height: 1.5;
}
</style>
