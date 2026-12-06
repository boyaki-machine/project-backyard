<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'

import { measured, resultLabel, useAgentUsage, value } from '../composables/useAgentUsage'
import { uiLocaleTag, uiNumber } from '../locales/ui'

/**
 * 進捗分析のモバイル表示（`GuiDesign.md` 2.7.5「進捗分析」）。
 *
 * **グラフは1画面に1つずつ縦に積み、表はカードに畳む。** 上から期間・集計のタイル（2列）・
 * 日別トークンのグラフ・モデル別のカード・実行明細のカード。取得と値の書き方は PC（`InsightsPage`）と
 * 同じ `useAgentUsage` を使う。表は出さない（横にスクロールさせない）。
 */
const route = useRoute()
const key = computed(() => String(route.params.key))
const { canRead, from, to, summary, runs, loading, error, maxTokens, fetch } = useAgentUsage(key)

/** グラフの棒の長さ（%）。目盛りは実行と評価の多い方にそろえる */
function pct(n: number): string {
  return `${(n / maxTokens.value) * 100}%`
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(uiLocaleTag(), { hour12: false })
}
</script>

<template>
  <div class="mi" data-testid="mobile-insights">
    <h2 class="sec-title">{{ $ui('エージェント実績') }}</h2>
    <p v-if="!canRead" class="muted" role="status">{{ $ui('実績を読む権限がありません') }}</p>
    <template v-else>
      <form class="card period" @submit.prevent="fetch(1)">
        <label class="field">
          <span class="label">{{ $ui('開始日') }}</span>
          <input v-model="from" type="date" required />
        </label>
        <label class="field">
          <span class="label">{{ $ui('終了日') }}</span>
          <input v-model="to" type="date" required />
        </label>
        <div class="period-foot">
          <span v-if="summary" class="muted">{{ summary.timezone }}</span>
          <button type="submit" class="primary" :disabled="loading">{{ $ui('更新') }}</button>
        </div>
      </form>
      <p class="muted note">{{ $ui('再提出を含む自己申告の実績です。時間の合計はプロジェクトの経過時間とは異なります。') }}</p>

      <p v-if="loading" class="muted" role="status">{{ $ui('読み込み中…') }}</p>
      <p v-else-if="error" class="error" role="alert">{{ error }}</p>
      <template v-else-if="summary && runs">
        <dl class="tiles" data-testid="insights-totals">
          <div class="tile"><dt>{{ $ui('実行件数') }}</dt><dd>{{ uiNumber(summary.totals.runs_count) }}</dd></div>
          <div class="tile"><dt>{{ $ui('対象チケット数') }}</dt><dd>{{ uiNumber(summary.totals.tickets_count) }}</dd></div>
          <div class="tile"><dt>{{ $ui('失敗') }}</dt><dd>{{ uiNumber(summary.totals.failed_count) }}</dd></div>
          <div class="tile"><dt>{{ $ui('放棄') }}</dt><dd>{{ uiNumber(summary.totals.abandoned_count) }}</dd></div>
          <div class="tile">
            <dt>{{ $ui('実行トークン') }}</dt>
            <dd>{{ measured(summary.totals.run_tokens, summary.totals.runs_count, summary.totals.run_tokens_missing) }}</dd>
            <small>{{ $ui('未計測 {count}件', { count: summary.totals.run_tokens_missing }) }}</small>
          </div>
          <div class="tile">
            <dt>{{ $ui('評価トークン') }}</dt>
            <dd>{{ measured(summary.totals.evaluation_tokens, summary.totals.evaluation_count, summary.totals.evaluation_tokens_missing) }}</dd>
            <small>{{ $ui('未計測 {count}件', { count: summary.totals.evaluation_tokens_missing }) }}</small>
          </div>
          <div class="tile">
            <dt>{{ $ui('自己申告時間（分）') }}</dt>
            <dd>{{ measured(summary.totals.wall_clock_min, summary.totals.runs_count, summary.totals.wall_clock_min_missing) }}</dd>
            <small>{{ $ui('未計測 {count}件', { count: summary.totals.wall_clock_min_missing }) }}</small>
          </div>
          <div class="tile">
            <dt>{{ $ui('ターン数') }}</dt>
            <dd>{{ measured(summary.totals.turns, summary.totals.runs_count, summary.totals.turns_missing) }}</dd>
            <small>{{ $ui('未計測 {count}件', { count: summary.totals.turns_missing }) }}</small>
          </div>
        </dl>
        <p v-if="!summary.totals.runs_count && !summary.totals.evaluation_count" class="muted">{{ $ui('この期間の記録はありません') }}</p>

        <!-- グラフは1つずつ（2.7.5）。日付ごとに実行と評価の棒を2本、値を右に添える -->
        <h3 class="sec-title">{{ $ui('日別トークン') }}</h3>
        <section class="card chart" data-testid="insights-chart" :aria-label="$ui('日別トークン')">
          <div class="legend" aria-hidden="true">
            <span><i class="sw run" />{{ $ui('実行トークン') }}</span>
            <span><i class="sw evaluation" />{{ $ui('評価トークン') }}</span>
          </div>
          <div v-for="day in summary.daily" :key="day.date" class="day" data-testid="insights-day">
            <span class="date">{{ day.date }}</span>
            <div class="bars">
              <div class="bar-row">
                <span class="track"><span class="bar run" :style="{ width: pct(day.run_tokens) }" /></span>
                <span class="num">{{ measured(day.run_tokens, day.runs_count, day.run_tokens_missing) }}</span>
              </div>
              <div class="bar-row">
                <span class="track"><span class="bar evaluation" :style="{ width: pct(day.evaluation_tokens) }" /></span>
                <span class="num">{{ measured(day.evaluation_tokens, day.evaluation_count, day.evaluation_tokens_missing) }}</span>
              </div>
            </div>
          </div>
        </section>

        <!-- 表はカードに畳む（2.7.5） -->
        <h3 class="sec-title">{{ $ui('モデル別') }}</h3>
        <div class="cards">
          <article v-for="(model, index) in summary.models" :key="index" class="card" data-testid="insights-model">
            <p class="card-title">
              {{ model.model_name ?? $ui('不明') }} <span class="muted">{{ model.model_version ?? $ui('不明') }}</span>
            </p>
            <p class="muted sub">{{ model.client_kind ?? $ui('不明') }}</p>
            <dl class="kv">
              <div><dt>{{ $ui('実行件数') }}</dt><dd>{{ uiNumber(model.runs_count) }}</dd></div>
              <div><dt>{{ $ui('実行トークン') }}</dt><dd>{{ measured(model.run_tokens, model.runs_count, model.run_tokens_missing) }}</dd></div>
              <div><dt>{{ $ui('評価トークン') }}</dt><dd>{{ measured(model.evaluation_tokens, model.evaluation_count, model.evaluation_tokens_missing) }}</dd></div>
              <div><dt>{{ $ui('未計測') }}</dt><dd>{{ uiNumber(model.run_tokens_missing + model.evaluation_tokens_missing) }}</dd></div>
            </dl>
          </article>
        </div>

        <h3 class="sec-title">{{ $ui('実行明細') }}</h3>
        <div class="cards">
          <RouterLink
            v-for="run in runs.items"
            :key="run.run_id"
            class="card run-card"
            data-testid="insights-run"
            :to="`/p/${encodeURIComponent(key)}/tickets/${run.seq}`"
          >
            <p class="card-title">
              #{{ run.seq }} <span class="result">{{ resultLabel(run.status) }}</span>
            </p>
            <p class="muted sub">{{ when(run.submitted_at) }} ・ {{ run.model_name ?? $ui('不明') }} {{ run.model_version }}</p>
            <dl class="kv">
              <div><dt>{{ $ui('トークン') }}</dt><dd>{{ value(run.tokens) }}</dd></div>
              <div><dt>{{ $ui('ターン数') }}</dt><dd>{{ value(run.turns) }}</dd></div>
              <div><dt>{{ $ui('自己申告時間（分）') }}</dt><dd>{{ value(run.wall_clock_min) }}</dd></div>
            </dl>
          </RouterLink>
        </div>
        <nav class="pager" :aria-label="$ui('実行明細')">
          <button type="button" :disabled="runs.page <= 1 || loading" @click="fetch(runs.page - 1)">{{ $ui('前へ') }}</button>
          <span class="muted">{{ runs.page }} / {{ runs.total_pages }} · {{ $ui('{count}件', { count: runs.total }) }}</span>
          <button type="button" :disabled="runs.page >= runs.total_pages || loading" @click="fetch(runs.page + 1)">{{ $ui('次へ') }}</button>
        </nav>
      </template>
    </template>
  </div>
</template>

<style scoped>
.mi {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 16px 24px;
  font-size: 15px;
}

.sec-title {
  margin: 12px 4px 0;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 650;
}

.muted {
  color: var(--pb-text-muted);
}

.note {
  margin: 0 4px;
  font-size: 13px;
}

.error {
  color: var(--pb-danger-text);
}

.card {
  display: block;
  padding: 12px 14px;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
  color: var(--pb-text);
  text-decoration: none;
}

.cards {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* ── 期間 ── */
.period {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.label {
  color: var(--pb-text-muted);
  font-size: 13px;
}

/* 入力欄は 16px（iOS は 16px 未満の欄に触れると画面を拡大する。2.7.4） */
.field input {
  width: 100%;
  min-width: 0;
  height: 44px;
  padding: 0 12px;
  border: 1px solid var(--pb-border);
  border-radius: 10px;
  background: var(--pb-bg);
  color: inherit;
  font: inherit;
  font-size: 16px;
}

.period-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

button {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--pb-border);
  border-radius: 10px;
  background: var(--pb-surface);
  color: var(--pb-text);
  font: inherit;
}

button.primary {
  border-color: var(--pb-accent);
  background: var(--pb-accent);
  color: var(--pb-on-accent);
  font-weight: 600;
}

button:disabled {
  opacity: 0.6;
}

/* ── 集計のタイル（2列） ── */
.tiles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
}

.tile {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--pb-line);
  border-radius: 14px;
  background: var(--pb-surface);
}

.tile dt {
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.tile dd {
  margin: 4px 0 0;
  font-size: 22px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.tile small {
  color: var(--pb-text-muted);
  font-size: 12px;
}

/* ── 日別トークンのグラフ ── */
.chart {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  color: var(--pb-text-muted);
  font-size: 12.5px;
}

.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.sw {
  display: inline-block;
  width: 12px;
  height: 6px;
  background: var(--pb-text);
}

.day {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
}

.date {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.bars {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.bar-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}

.track {
  display: block;
  min-width: 0;
}

/* 色を増やさない（2.7.8）。PC の表の棒と同じく、実行は文字色・評価はその薄め */
.bar {
  display: block;
  height: 6px;
  background: var(--pb-text);
}

.bar.evaluation,
.sw.evaluation {
  opacity: 0.4;
}

.num {
  min-width: 4em;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

/* ── カード（モデル別・実行明細） ── */
.card-title {
  margin: 0;
  font-weight: 650;
  overflow-wrap: anywhere;
}

.sub {
  margin: 2px 0 8px;
  font-size: 13px;
}

.result {
  margin-left: 6px;
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 500;
}

.kv {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 12px;
  margin: 0;
}

.kv dt {
  color: var(--pb-text-muted);
  font-size: 12px;
}

.kv dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}

.run-card:active {
  background: var(--pb-elevated);
}

.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
/* タブレット（短辺 600px 以上。2.7.1）は幅を使い過ぎない。期間を1行、タイルを4つ横に並べる
   （ホームのタイルと同じ考え方。2.7.5）。グラフとカードは1つずつ縦に積むまま */
@media (min-width: 600px) and (min-height: 600px) {
  .mi {
    width: 100%;
    max-width: 760px;
    margin: 0 auto;
  }

  .period {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr)) auto;
    align-items: end;
  }

  .period-foot {
    gap: 12px;
  }

  .tiles {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
