import { computed, onUnmounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import type { SortOrder, TicketSort } from '../api/tickets'
import { groupAxisToRestore, saveGroupAxis } from '../lib/groupAxis'
import { GROUP_AXES, groupAxisLabel } from '../lib/ticketGroups'
import type { GroupAxis } from '../lib/ticketGroups'
import { useProjectStore } from '../stores/project'

/**
 * バックログの URL クエリ（`GuiDesign.md` 5.4「フィルタとグループ化の保持」）。
 * `BacklogPage` から切り出した（pb-430）。
 *
 * **状態はすべて URL のクエリに置く。** フィルタ・ソート・グループ化の現在値を読み、
 * 書き換える口と、検索語の遅延送信（変換中は送らない）を持つ。一覧の取得は画面が持ち、
 * ここは「何で絞るか」だけを返す。
 */
export function useBacklogQuery(projectKey: Ref<string>) {
  const route = useRoute()
  const router = useRouter()
  const projectStore = useProjectStore()

  /** 軸の選択肢の表示名（5.4.1）。振り分けの規則は `lib/ticketGroups.ts` が持つ */
  const groupLabels = Object.fromEntries(
    GROUP_AXES.map((axis) => [axis, groupAxisLabel(axis)]),
  ) as Record<GroupAxis, string>

  const SORTS: TicketSort[] = [
    'sort_key',
    'seq',
    'title',
    'status',
    'priority',
    'due_at',
    'created_at',
    'updated_at',
  ]

  /** ドロップダウンで選ぶフィルタ。**API のクエリ名をそのまま使う**（5.4） */
  const FILTER_KEYS = ['status', 'type', 'assignee', 'priority', 'tag'] as const
  type FilterKey = (typeof FILTER_KEYS)[number]

  /**
   * 「状態」の箱が持つ3系列のクエリ名（5.4「状態と期限のフィルタ」。手順19b）。
   *
   * **1つの箱で3つのクエリを出し入れする。** どれも「進み具合で絞る」という
   * 同じ軸の値であり、同時に2つを選ぶ意味がない。**選ぶたびに他の2つを消す**
   * ——消さないと `?open=true&status_category=done` のような、画面のどこにも
   * 表れない組み合わせが URL に残る。
   */
  const STATE_KEYS = ['status', 'status_category', 'open', 'stale'] as const

  /**
   * 「期限」の箱が持つクエリ名（同上）。
   *
   * `overdue` と `due_within` は**別の条件**である（`ApiDesign.md` 9.2.1）——
   * `due_within=0d` は「今日の終わりまで」で今日締切を含み、`overdue`（`due_at <= いま`）
   * と1日ぶんずれる。
   */
  const DUE_KEYS = ['overdue', 'due_within'] as const

  /**
   * 状態フィルタが「完了」を指しているか（5.4「状態と期限のフィルタ」）。
   *
   * **全体対象では、完了を選んだときに `retired=true` を送る。**
   * オンステージ対象では完了でも棚を戻さない（pb-178）。 スプリントを終えて棚に
   * 戻ったチケットは既定で一覧から外れるので（`ApiDesign.md` 9.2.1）、
   * **完了を明示的に選んだときだけ戻す。** 当初は検索画面ができるまでの逃げ道だったが、
   * **チケット検索（5.13）ができた後も残す**。
   *
   * **「すべて」では送らない。** 素の状態のバックログは「これからやるべき仕事」を
   * 並べる面であり、終わった仕事が混ざると走査の妨げになる。
   *
   * 3系列のどれで完了を選んでも効かせる（`open=false` / `status_category=done` /
   * **完了カテゴリのステータスキー**）。**キーからカテゴリを引くのに
   * ワークフローを読む**——`done` という名前のキーを決め打ちにすると、
   * ワークフローを差し替えたプロジェクトで効かなくなる。
   */
  const onstageOnly = computed(() => queryValue('staged') === 'true')

  const wantsRetired = computed(() => {
    // オンステージ内の完了カードは棚を戻さない（pb-178）。
    if (onstageOnly.value) return false
    if (queryValue('open') === 'false') return true
    if (splitQuery('status_category').includes('done')) return true
    const keys = splitQuery('status')
    if (keys.length === 0) return false
    const statuses = projectStore.current?.workflow?.statuses ?? []
    return keys.some((k) => statuses.find((st) => st.key === k)?.category === 'done')
  })

  /** カンマ区切りのクエリを配列にする（空は落とす） */
  function splitQuery(name: string): string[] {
    return queryValue(name)
      .split(',')
      .filter((v) => v !== '')
  }

  function queryValue(name: string): string {
    const v = route.query[name]
    return typeof v === 'string' ? v : ''
  }

  /**
   * フィルタの現在値。**それぞれ単一選択**である。
   *
   * `ApiDesign.md` 9.2.1 はカンマ区切りの OR を受け付けるが、5.4 のワイヤーの
   * フィルタ行は `[すべて ▾]` の単一ドロップダウンで、複数選択のUIを持たない。
   * **複数選択を持つのはエピックだけ**（下の `epicSeqs`）。
   */
  const filters = computed<Record<FilterKey, string>>(() => ({
    status: queryValue('status'),
    type: queryValue('type'),
    assignee: queryValue('assignee'),
    priority: queryValue('priority'),
    tag: queryValue('tag'),
  }))

  /**
   * エピックフィルタの選択（5.4「エピックをフィルタにする」）。
   *
   * **URL 上の実体は `parent` のカンマ区切り**である（`ApiDesign.md` 9.2.1）。
   * 種別ではなく部分木で絞るので、`epic` という専用パラメータは持たない。
   */
  const epicSeqs = computed<number[]>(() =>
    queryValue('parent')
      .split(',')
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n) && n > 0),
  )

  const sort = computed<TicketSort>(() => {
    const v = queryValue('sort') as TicketSort
    return SORTS.includes(v) ? v : 'sort_key'
  })

  const order = computed<SortOrder>(() => (queryValue('order') === 'desc' ? 'desc' : 'asc'))

  const group = computed<GroupAxis>(() => {
    const v = queryValue('group') as GroupAxis
    return GROUP_AXES.includes(v) ? v : ''
  })

  /**
   * 「状態」の箱の現在値。**選択肢の `value` は `<クエリ名>:<値>`** で、
   * 空文字が「すべて」である。URL から復元するので、共有されたリンクを開いても
   * 箱に選択が出る（5.4「フィルタとグループ化の保持」）。
   */
  const stateValue = computed<string>(() => {
    for (const k of STATE_KEYS) {
      const v = queryValue(k)
      if (v !== '') return `${k}:${v}`
    }
    return ''
  })

  /** 「期限」の箱の現在値。同じ形式 */
  const dueValue = computed<string>(() => {
    for (const k of DUE_KEYS) {
      const v = queryValue(k)
      if (v !== '') return `${k}:${v}`
    }
    return ''
  })

  /**
   * 排他の箱を1つ選ぶ。**同じ群の他のキーを空にしてから**新しい値を入れる。
   *
   * `setQuery` は空文字のキーを落とすので、これで URL には常に1つだけ残る。
   */
  function setExclusive(keys: readonly string[], selected: string): void {
    const patch: Record<string, string> = {}
    for (const k of keys) patch[k] = ''
    if (selected !== '') {
      const at = selected.indexOf(':')
      patch[selected.slice(0, at)] = selected.slice(at + 1)
    }
    setQuery(patch)
  }

  /**
   * 「放置」の選択肢が使う日数（5.4）。**閾値の正本ではない**——正本は
   * サーバ（`ApiDesign.md` 9.13.1 の `threshold_days`）で、ダッシュボードは
   * 応答の値をそのままリンクへ載せる。ここは「素の状態から選ぶときの既定」
   * であり、5.3 のワイヤーの文言に合わせてある。
   */
  const STALE_DEFAULT_DAYS = 14

  /**
   * いま選ばれている `stale` の日数。**URL の値から読む**ので、ダッシュボード
   * から `?stale=30d` で来ればラベルも「30日以上更新なし」になる。
   */
  const staleDays = computed(() => {
    const m = /^(\d+)d$/.exec(queryValue('stale'))
    return m === null ? STALE_DEFAULT_DAYS : Number(m[1])
  })

  /** 素の状態か。`[解除]` を出すかどうかの判定に使う */
  const isPristine = computed(
    () =>
      !onstageOnly.value &&
      keyword.value.trim() === '' &&
      FILTER_KEYS.every((k) => filters.value[k] === '') &&
      stateValue.value === '' &&
      dueValue.value === '' &&
      queryValue('planned_from') === '' &&
      queryValue('planned_to') === '' &&
      epicSeqs.value.length === 0 &&
      group.value === '' &&
      sort.value === 'sort_key' &&
      order.value === 'asc',
  )

  /**
   * クエリを書き換える。**空の値はキーごと落とす**——URL に `?status=` が
   * 並ぶと、共有されたリンクの読み取りが難しくなる。
   *
   * `replace` を使うのは、フィルタの操作1つずつが履歴に積まれると
   * 「戻る」でバックログから出られなくなるためである。
   */
  function setQuery(patch: Record<string, string>): void {
    const next: Record<string, string> = {}
    for (const [k, v] of Object.entries({ ...route.query, ...patch })) {
      if (typeof v === 'string' && v !== '') next[k] = v
    }
    void router.replace({ path: route.path, query: next })
  }

  const KEYWORD_DEBOUNCE_MS = 400

  const keyword = ref(queryValue('q'))
  let keywordTimer: ReturnType<typeof setTimeout> | undefined
  /** 打ってからまだ URL へ載せていない。**その間は URL の値で欄を上書きしない** */
  let keywordPending = false
  /** 日本語の変換中は検索を送らない（5.4）。 */
  let composing = false

  function commitKeyword(): void {
    if (composing) return
    clearTimeout(keywordTimer)
    keywordTimer = undefined
    keywordPending = false
    // 空白だけの語はサーバでも指定なしと同じ（9.2.1）。URL を汚さないようにキーごと落とす
    const v = keyword.value.trim() === '' ? '' : keyword.value
    if (v !== queryValue('q')) setQuery({ q: v })
  }

  function scheduleKeyword(): void {
    if (composing) return
    clearTimeout(keywordTimer)
    keywordTimer = setTimeout(commitKeyword, KEYWORD_DEBOUNCE_MS)
  }

  function onKeywordInput(): void {
    keywordPending = true
    scheduleKeyword()
  }

  function onCompositionStart(): void {
    clearTimeout(keywordTimer)
    composing = true
  }

  function onCompositionEnd(): void {
    composing = false
    scheduleKeyword()
  }

  /**
   * `Enter` は待たずに送る。**変換を確定する `Enter` では送らない**（5.5「`Enter` で
   * 確定するか」と同じ判定）。
   */
  function onKeywordKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Enter' || composing || e.isComposing || e.keyCode === 229) return
    e.preventDefault()
    commitKeyword()
  }

  // `[解除]` や「戻る」で URL が外から変わったら欄を合わせる
  watch(
    () => queryValue('q'),
    (next) => {
      if (!keywordPending && next !== keyword.value) keyword.value = next
    },
  )

  onUnmounted(() => clearTimeout(keywordTimer))

  const searching = computed(() => queryValue('q').trim() !== '')

  /** `[解除]`：フィルタ・グループ化・ソートを素の状態へ戻す（5.4） */
  function clearAll(): void {
    clearTimeout(keywordTimer)
    keywordPending = false
    keyword.value = ''
    saveGroupAxis(projectKey.value, '')
    void router.replace({ path: route.path })
  }

  /**
   * 軸を選ぶ。**選んだ軸をブラウザにも覚える**——ガントなど他の視点を URL の
   * `group` 無しで開いたとき、同じ軸で出すため（4.1.1。pb-220）。
   */
  function setGroup(axis: string): void {
    saveGroupAxis(projectKey.value, axis)
    setQuery({ group: axis })
  }

  /**
   * URL に `group` が無ければ、覚えた軸で補う（4.1.1）。**補ったら `true`**——
   * クエリが変わると一覧の取り直しが `watch` から走るので、呼び出し側は取らない。
   */
  function restoreGroupAxis(): boolean {
    const axis = groupAxisToRestore(projectKey.value, route.query, GROUP_AXES)
    if (axis === null) return false
    void router.replace({ path: route.path, query: { ...route.query, group: axis } })
    return true
  }

  /**
   * 列ヘッダのソート。同じ列なら向きを反転する。
   *
   * 列を切り替えたときの初期の向きは、文字列の列は昇順、数値・日時の列は
   * 降順から始める（`ProjectsPage` と同じ規則）。**`sort_key` だけは常に昇順**
   * ——人が手で並べた順であり、逆順に意味が無い。
   */
  function sortBy(next: TicketSort): void {
    if (next === 'sort_key') {
      setQuery({ sort: '', order: '' })
      return
    }
    if (sort.value === next) {
      setQuery({ sort: next, order: order.value === 'asc' ? 'desc' : 'asc' })
      return
    }
    const desc = next === 'created_at' || next === 'updated_at'
    setQuery({ sort: next, order: desc ? 'desc' : 'asc' })
  }

  function ariaSort(col: TicketSort): 'ascending' | 'descending' | 'none' {
    if (sort.value !== col) return 'none'
    return order.value === 'asc' ? 'ascending' : 'descending'
  }

  // **`fullPath` を見てはいけない。** 詳細ペインを開くとパスが
  // `/p/:key/tickets/:seq` へ変わるので、**行をクリックするたびに一覧を
  // 取り直すことになる**（5.4「戻したときに保つもの」が保つと定めている
  // スクロール位置と選択が、そのたびに作り直される）。見るのはクエリだけでよい。
  //
  // **`route.query` そのものを見てもいけない。** navigation のたびに新しい
  // オブジェクトが作られるので、参照で比べる `watch` は中身が同じでも発火する
  // ——`fullPath` を見るのと結果が変わらない。**正規化した文字列**にして比べる。
  const queryKey = computed(() =>
    Object.entries(route.query)
      .filter((e): e is [string, string] => typeof e[1] === 'string')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join('&'),
  )

  /**
   * プロジェクトを切り替えたら、検索欄を新しい URL の値へ合わせる。**打ちかけの
   * 検索語を前のプロジェクトから持ち込まない**（遅延送信と変換中の印も捨てる）。
   */
  function resetKeyword(): void {
    clearTimeout(keywordTimer)
    keywordPending = false
    composing = false
    keyword.value = queryValue('q')
  }

  return {
    groupLabels,
    STATE_KEYS,
    DUE_KEYS,
    onstageOnly,
    wantsRetired,
    splitQuery,
    queryValue,
    filters,
    epicSeqs,
    sort,
    order,
    group,
    stateValue,
    dueValue,
    setExclusive,
    staleDays,
    isPristine,
    setQuery,
    keyword,
    onKeywordInput,
    onCompositionStart,
    onCompositionEnd,
    onKeywordKeydown,
    searching,
    clearAll,
    setGroup,
    restoreGroupAxis,
    sortBy,
    ariaSort,
    queryKey,
    resetKeyword,
  }
}
