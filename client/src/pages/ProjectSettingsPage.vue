<script setup lang="ts">
import { charLength, vMaxChars } from '../lib/maxChars'
import AgentMonitorSettings from "../components/AgentMonitorSettings.vue"
import ManagedAgents from "../components/ManagedAgents.vue"
import { uiText } from '../locales/ui'
/**
 * プロジェクト設定（`GuiDesign.md` 5.9）。必要権限は `project.edit`。
 *
 * タブは「一般」「メンバー」「タグ」「スプリント」「カレンダー」の5つ。**タブはURLを持たない**
 * （3.2 のルーティング表が持つのは `/p/:key/settings` の1行だけである）。
 *
 * 一般とメンバーは `GET /projects/:key` の1本で足りる（5.4）。ワークフローも
 * メンバーも自分の実効権限も同じ応答に入っている。**タグとスプリントは別の
 * エンドポイント**（`ApiDesign.md` 9.11 / 9.12）で、**そのタブを最初に開いた
 * ときに取りに行く**——一般タブしか見ない利用者に、使わない2本を払わせない。
 *
 * **操作の結果はトーストではなく、操作した場所に出す**（6.4）。タグとスプリントは
 * それぞれのタブの見出しの下に1つ欄を持ち、追加・改名・削除の結果を使い回す。
 */
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import ConfirmDialog from '../components/ConfirmDialog.vue'
import DeleteProjectDialog from '../components/DeleteProjectDialog.vue'
import Modal from '../components/Modal.vue'
import RoleChecklist from '../components/RoleChecklist.vue'
import Avatar from '../components/Avatar.vue'
import EmptyState from '../components/EmptyState.vue'
import PageHeader from '../components/PageHeader.vue'
import ProjectCalendarTab from '../components/ProjectCalendarTab.vue'
import ProjectRoleTableTab from '../components/ProjectRoleTableTab.vue'
import RepositoryModal from '../components/RepositoryModal.vue'
import SprintModal from '../components/SprintModal.vue'
import { ApiError } from '../api/client'
import * as projectsApi from '../api/projects'
import type { ProjectDetail, ProjectRepository, UpdateProjectRequest } from '../api/projects'
import * as tagsApi from '../api/tags'
import type { Tag } from '../api/tags'
import * as sprintsApi from '../api/sprints'
import { sprintStatusLabels } from '../api/sprints'
import type { CreateSprintRequest, Sprint } from '../api/sprints'
import { formatDate, formatPlan } from '../lib/datetime'
import { statusLabel } from '../lib/catalogLabels'
import { zoneOf, type DropZone } from '../lib/dnd'
import { isWebUrl } from '../lib/url'
import { useRolesStore } from '../stores/roles'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'
import { useUiStore } from '../stores/ui'
import { viewPlugins } from '../plugins/registry'
import MobileSettingsList from '../components/mobile/MobileSettingsList.vue'
import type { SettingsGroup } from '../components/mobile/MobileSettingsList.vue'
import { useMobileBack } from '../composables/useMobileBack'

/** 入力の上限（`ApiDesign.md` 5.3 の検証表と `GuiDesign.md` 5.9.1）。正本はサーバ側 */
const MAX_NAME = 100
const MAX_DESCRIPTION = 1000
/** リポジトリの上限（5.9.1）。1件ごとの検証は `RepositoryModal` が持つ */
const MAX_REPOSITORIES = 10

const auth = useAuthStore()
const store = useProjectStore()
const route = useRoute()
const router = useRouter()

type Tab = 'general' | 'members' | 'tags' | 'sprints' | 'calendar' | 'roles' | 'agents'
const tab = ref<Tab>('general')

// ── モバイル表示（`GuiDesign.md` 2.7.5）──────────────────────────
//
// **入口は項目のリストで、押すとその項目の画面へ進む。** 項目の中身は PC のタブのまま使う。
// **項目の画面は URL を持たない**（PC のタブと同じ。5.9）——画面の中の状態で持ち、上部バーの
// `‹ プロジェクト設定` でリストへ戻す。iPad 横はリスト（390px）と項目を並べる（2.7.3）。
const ui = useUiStore()
const mobileSideBySide = computed(() => ui.mobile && ui.mobileLayout === 'tablet-landscape')
/** スマホ・iPad 縦で、項目の画面を開いているか */
const mobileItemOpen = ref(false)
const mobileListShown = computed(() => ui.mobile && (mobileSideBySide.value || !mobileItemOpen.value))
const panelShown = computed(() => !ui.mobile || mobileSideBySide.value || mobileItemOpen.value)

const tabLabels: Record<Tab, string> = {
  general: uiText('一般'),
  members: uiText('メンバー'),
  tags: uiText('タグ'),
  sprints: uiText('スプリント'),
  calendar: uiText('カレンダー'),
  roles: uiText('ロールと権限'),
  agents: uiText('エージェント'),
}

/** 入口のリスト。**権限の無い項目は出さない**——出し分けは PC のタブ列と同じ条件にする */
const mobileGroups = computed<SettingsGroup[]>(() => {
  const p = store.current
  if (p === null) return []
  const perms = p.my_permissions
  return [
    {
      title: uiText('プロジェクト'),
      items: [{ key: 'general', label: tabLabels.general, sub: uiText('名前・説明・リポジトリ・表示するビュー') }],
    },
    {
      title: uiText('人と権限'),
      items: [
        { key: 'members', label: tabLabels.members, sub: uiText('{value0}人', { value0: p.members.length }) },
        ...(perms.includes('role.manage') ? [{ key: 'roles', label: tabLabels.roles, sub: uiText('ロールごとの権限') }] : []),
      ],
    },
    {
      title: uiText('計画'),
      items: [
        { key: 'tags', label: tabLabels.tags, sub: uiText('チケットの分類') },
        { key: 'sprints', label: tabLabels.sprints, sub: uiText('作業の区切り') },
        { key: 'calendar', label: tabLabels.calendar, sub: uiText('基準タイムゾーン・稼働日') },
      ],
    },
    {
      title: uiText('エージェント'),
      items: perms.includes('agent.manage') ? [{ key: 'agents', label: tabLabels.agents, sub: uiText('監視と管理するエージェント') }] : [],
    },
  ]
})

function openMobileItem(key: string): void {
  tab.value = key as Tab
  mobileItemOpen.value = true
}

// 項目の画面では、上部バーの戻る先をリストにし、画面名を項目の名前にする
useMobileBack(() =>
  ui.mobile && !mobileSideBySide.value && mobileItemOpen.value
    ? { label: uiText('プロジェクト設定'), title: tabLabels[tab.value], go: () => (mobileItemOpen.value = false) }
    : null,
)

const projectKey = computed(() => {
  const k = route.params.key
  return typeof k === 'string' ? k : ''
})

// ── 入力（サーバの値から作り、保存のたびに作り直す）──────────────────
const name = ref('')
const description = ref('')
/** 新しい文書に付く区分（`Design.md` 6.4.8、`ApiDesign.md` 5.5） */
const defaultDocClass = ref<ProjectDetail['default_doc_classification']>('general')
/** 区分の選択肢。キーは API の列挙（openapi の enum）、表示名は画面の言葉 */
const docClassOptions: { key: ProjectDetail['default_doc_classification']; label: string }[] = [
  { key: 'general', label: uiText('一般') },
  { key: 'internal', label: uiText('内部') },
  { key: 'restricted', label: uiText('限定') },
]
const repositories = ref<ProjectRepository[]>([])
/**
 * 「表示するビュー」の下書き（5.9.1）。取得した `settings` の写しで、`views` と
 * プラグインの欄（`timeline_snap_seconds`・`timeline_epics` など）だけを差し替える。
 * **変えたその場で保存する**（pb-319）。基本情報の `[保存]` はこの欄を送らない
 */
const viewDraft = ref<ProjectDetail['settings']>({})

const saving = ref(false)
const saveError = ref<ApiError | null>(null)
const saved = ref(false)

const confirmOpen = ref(false)
const archiving = ref(false)
const archiveError = ref<ApiError | null>(null)

function resetForm(p: ProjectDetail): void {
  name.value = p.name
  description.value = p.description ?? ''
  defaultDocClass.value = p.default_doc_classification
  repositories.value = projectsApi.readRepositories(p.settings)
  viewDraft.value = { ...p.settings }
}

/** 想定外の例外も 2.5 の形に揃える。画面は `ApiError` だけを扱えばよくなる */
function toApiError(e: unknown): ApiError {
  return e instanceof ApiError
    ? e
    : new ApiError({
        status: 0,
        code: 'internal_error',
        message: uiText("予期しないエラーが発生しました"),
      })
}

async function load(): Promise<void> {
  await store.fetchCurrent(projectKey.value)

  // ルーターガードと同じ規則で倒す（7.2）。ガードを通った後に権限が変わった、
  // あるいはプロジェクトが消えた場合にここへ来る。
  const err = store.currentError
  if (err?.status === 404) {
    await router.replace('/404')
    return
  }
  if (err?.status === 403) {
    await router.replace('/403')
    return
  }
  if (store.current) resetForm(store.current)
}

onMounted(() => {
  void load()
  // ロールの表示名（メンバータブ）。**プロジェクト管理者でも読める範囲**だけを
  // 要求する（`ApiDesign.md` 7.1。`scope` 無しは `user.manage` が要る）。
  void rolesStore.ensureRoles('project')
})

// プロジェクト切替は「同じ画面種別を維持する」（4.4）ため、この画面のまま
// `:key` だけが変わる。コンポーネントは再生成されないので自分で取り直す。
watch(projectKey, () => {
  tab.value = 'general'
  mobileItemOpen.value = false
  resetMembers()
  saveError.value = null
  saved.value = false
  viewError.value = null
  viewSaved.value = false
  archiveError.value = null
  // **タグとスプリントは持ち越さない。** プロジェクトごとに違う値であり、
  // 取得済みフラグを残すと切替先で前のプロジェクトのタグが出る。
  resetTagsAndSprints()
  void load()
})

onUnmounted(() => store.clearCurrent())

// ── メンバー（5.9.2。`ApiDesign.md` 6.8.1）─────────────────────────
//
// **このプロジェクトで project.membership.manage を持つ人（オーナーと PM）が管理する。**
// プロジェクト側の口を使い、付与の上限（`Design.md` 6.4.3）はサーバが判定する。画面は
// 同じ規則で、付けられないロールを `disabled` にして理由を添える。
const canManageMembers = computed(() => auth.canInProject(projectKey.value, 'project.membership.manage'))
const memberBusy = ref(false)
const memberError = ref('')
const memberResult = ref('')
const addingMember = ref(false)
const memberQuery = ref('')
const memberCandidates = ref<projectsApi.MemberCandidate[]>([])
const candidatesLoading = ref(false)
const selectedMember = ref('')
const selectedRoles = ref<string[]>(['project_member'])
/** ロールを変えている人。null ならモーダルを出さない */
const editingMember = ref<{ actor_id: string; display_name: string; before: string[] } | null>(null)
const deletingMember = ref<{ actor_id: string; display_name: string } | null>(null)
let candidateFetch = 0
function resetMembers(): void {
  candidateFetch++
  addingMember.value = false
  editingMember.value = null
  deletingMember.value = null
  memberCandidates.value = []
  memberError.value = ''
  memberResult.value = ''
  candidatesLoading.value = false
}

/**
 * 付けも外しもできないロールと、その理由（付与の上限。`Design.md` 6.4.3）。
 *
 * ロールの権限が、自分のこのプロジェクトでの実効権限にすべて含まれれば付けられる。
 * **例外として、オーナーは評価者を付けられる。**
 */
const lockedRoles = computed<Record<string, string>>(() => {
  const mine = new Set(store.current?.my_permissions ?? [])
  const owner = store.current?.my_roles.includes('project_owner') ?? false
  const out: Record<string, string> = {}
  for (const r of rolesStore.projectRoles) {
    if (r.key === 'project_evaluator' && owner) continue
    if (!r.permissions.every((p) => mine.has(p))) {
      out[r.key] = uiText('あなたが持たない権限を含むため付けられません')
    }
  }
  return out
})

/** その人のロールに、自分が外せないものが含まれるか（PM から見たオーナーなど） */
function hasLockedRole(roles: string[]): boolean {
  return roles.some((r) => lockedRoles.value[r] !== undefined)
}

async function searchMembers(): Promise<void> {
  const mine = ++candidateFetch
  if (!canManageMembers.value) return
  const q = memberQuery.value.trim()
  selectedMember.value = ''
  if (q === '') {
    memberCandidates.value = []
    return
  }
  candidatesLoading.value = true
  memberError.value = ''
  try {
    const res = await projectsApi.listMemberCandidates(projectKey.value, q)
    if (mine !== candidateFetch) return
    memberCandidates.value = res.items
  } catch (e) {
    if (mine === candidateFetch) { memberCandidates.value = []; memberError.value = toApiError(e).message }
  } finally {
    if (mine === candidateFetch) candidatesLoading.value = false
  }
}
function openAddMember(): void {
  if (memberBusy.value) return
  memberQuery.value = ''
  memberCandidates.value = []
  selectedMember.value = ''
  selectedRoles.value = ['project_member']
  memberError.value = ''
  addingMember.value = true
}
function openEditMember(m: { actor_id: string; display_name: string; roles: string[] }): void {
  if (memberBusy.value) return
  memberError.value = ''
  selectedRoles.value = [...m.roles]
  editingMember.value = { actor_id: m.actor_id, display_name: m.display_name, before: [...m.roles] }
}
async function saveMember(id: string, roles: string[] | null): Promise<void> {
  if (!canManageMembers.value || memberBusy.value || !id) return
  const key = projectKey.value
  memberBusy.value = true
  memberError.value = ''
  memberResult.value = ''
  try {
    if (roles === null) await projectsApi.deleteProjectMember(key, id)
    else await projectsApi.putProjectMember(key, id, roles)
    if (key !== projectKey.value) return
    addingMember.value = false
    editingMember.value = null
    deletingMember.value = null
    await store.fetchCurrent(key)
    if (key !== projectKey.value) return
    if (store.currentError) throw store.currentError
    memberResult.value = uiText('メンバー情報を更新しました')
  } catch (e) {
    if (key === projectKey.value) {
      deletingMember.value = null
      memberError.value = toApiError(e).message
    }
  } finally {
    memberBusy.value = false
  }
}

// ── タグ（5.9.4。`ApiDesign.md` 9.11）────────────────────────────

/** プロジェクト切替時に、タグとスプリントの状態を捨てる */
function resetTagsAndSprints(): void {
  tags.value = []
  tagsLoaded.value = false
  tagsError.value = null
  tagResult.value = ''
  newTagName.value = null
  renamingTagId.value = null
  deletingTag.value = null

  sprints.value = []
  sprintsLoaded.value = false
  sprintsError.value = null
  sprintResult.value = ''
  editingSprint.value = null
  deletingSprint.value = null
}

//
// **一覧を1つ持ち、操作のたびに取り直さない。** 応答が1件分返るので手元を
// 差し替えれば足り、往復を1回減らせる。並べ替えだけは複数行が動くので
// 取り直す（原子的でないため、失敗したときにサーバの実際の順序へ戻す）。

const tags = ref<Tag[]>([])
const tagsLoaded = ref(false)
const tagsLoading = ref(false)
const tagsError = ref<ApiError | null>(null)
/** 追加・改名・削除・並べ替えの結果を1つの欄で使い回す（6.4） */
const tagResult = ref('')
const tagBusy = ref(false)

/** 追加行の入力。null なら行を出さない */
const newTagName = ref<string | null>(null)
const newTagError = ref<string | null>(null)

/** 改名中のタグ ID と入力値。null なら誰も編集していない */
const renamingTagId = ref<string | null>(null)
const renamingTagName = ref('')
const renameTagError = ref<string | null>(null)

/** 削除確認の対象 */
const deletingTag = ref<Tag | null>(null)

/** ドラッグ中のタグ ID（`⠿` の並べ替え） */
const draggingTagId = ref<string | null>(null)

/** いま目印を出す場所（5.9.4）。**一覧で1つしか持たない**ので、線も1本しか出ない */
const dropHint = ref<{ id: string; zone: DropZone } | null>(null)

/**
 * **受け取れる相手の上でだけ `preventDefault()` する**（6.8）。
 *
 * HTML の D&D は「既定の動作を止めた要素」だけがドロップ先になる規約なので、
 * これで**自分自身の上ではカーソルが禁止の形になる**。すべて受け取ってから
 * 弾くと、落とせるように見えて何も起きない。
 */
function onDragOverTag(e: DragEvent, tag: Tag): void {
  if (draggingTagId.value === null || draggingTagId.value === tag.id) {
    dropHint.value = null
    return
  }
  e.preventDefault()
  // **タグは2分割**（`lib/dnd.ts`）——親子を持たないので、中央に割り当てる
  // 行き先が無い（`ApiDesign.md` 9.11.1 が動かすのは `sort_order` だけである）
  dropHint.value = { id: tag.id, zone: zoneOf(e) }
}

/** 目印を出すか。`dropHint` は1つしか持たないので、線も同時に1本しか出ない */
function hintsTag(tag: Tag, zone: DropZone): boolean {
  const h = dropHint.value
  return h !== null && h.id === tag.id && h.zone === zone
}

/** 掴んでいる状態を捨てる。**目印も一緒に消す**（残すと線が出たままになる） */
function endTagDrag(): void {
  draggingTagId.value = null
  dropHint.value = null
}

async function loadTags(): Promise<void> {
  tagsLoading.value = true
  tagsError.value = null
  try {
    tags.value = (await tagsApi.listTags(projectKey.value)).items
    tagsLoaded.value = true
  } catch (e) {
    tagsError.value = toApiError(e)
  } finally {
    tagsLoading.value = false
  }
}

function startAddTag(): void {
  newTagName.value = ''
  newTagError.value = null
  tagResult.value = ''
}

async function submitNewTag(): Promise<void> {
  const name = (newTagName.value ?? '').trim()
  if (name === '') {
    newTagError.value = uiText("タグ名を入力してください")
    return
  }
  tagBusy.value = true
  newTagError.value = null
  try {
    const created = await tagsApi.createTag(projectKey.value, { name })
    // 応答は1件。並び（sort_order 昇順・同値は name 昇順）を手元でも保つ。
    tags.value = [...tags.value, created].sort(compareTags)
    newTagName.value = null
    tagResult.value = uiText("✓ タグ「{value0}」を追加しました", { value0: created.name })
  } catch (e) {
    const err = toApiError(e)
    newTagError.value = err.message
  } finally {
    tagBusy.value = false
  }
}

function startRenameTag(tag: Tag): void {
  renamingTagId.value = tag.id
  renamingTagName.value = tag.name
  renameTagError.value = null
  tagResult.value = ''
}

async function submitRenameTag(tag: Tag): Promise<void> {
  const name = renamingTagName.value.trim()
  if (name === '') {
    renameTagError.value = uiText("タグ名を入力してください")
    return
  }
  if (name === tag.name) {
    renamingTagId.value = null
    return
  }
  tagBusy.value = true
  renameTagError.value = null
  try {
    const updated = await tagsApi.updateTag(projectKey.value, tag.id, { name })
    tags.value = tags.value.map((t) => (t.id === updated.id ? updated : t)).sort(compareTags)
    renamingTagId.value = null
    tagResult.value = uiText("✓ タグ「{value0}」に変更しました", { value0: updated.name })
  } catch (e) {
    renameTagError.value = toApiError(e).message
  } finally {
    tagBusy.value = false
  }
}

async function confirmDeleteTag(): Promise<void> {
  const tag = deletingTag.value
  if (tag === null) return
  tagBusy.value = true
  try {
    await tagsApi.deleteTag(projectKey.value, tag.id)
    tags.value = tags.value.filter((t) => t.id !== tag.id)
    deletingTag.value = null
    tagResult.value = uiText("✓ タグ「{value0}」を削除しました", { value0: tag.name })
  } catch (e) {
    tagsError.value = toApiError(e)
    deletingTag.value = null
  } finally {
    tagBusy.value = false
  }
}

/** 一覧の並び（`ApiDesign.md` 9.11）。サーバと同じ規則を手元でも使う */
function compareTags(a: Tag, b: Tag): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order
  return a.name.localeCompare(b.name, 'ja')
}

/**
 * `⠿` のドラッグで並べ替える（5.9.4、`ApiDesign.md` 9.11.1）。
 *
 * **ポインタが指した位置がそのまま行き先になる**（`lib/dnd.ts`）——上半分なら
 * 相手の前、下半分なら相手の後ろ。**出した線と着地を一致させるため**で、掴んだ
 * 行がどこから来たかには依らない（5.4 と同じ規則）。
 *
 * **画面を先に動かし、サーバへは変わった行だけ送る。** 失敗したら一覧を
 * 取り直して戻す——この操作は原子的ではなく、途中まで反映された状態が
 * 実際に起こりうるためである。
 */
async function dropTag(e: DragEvent, target: Tag): Promise<void> {
  // **掴んでいた ID と落とし先を先に控える。** `endTagDrag()` を通すと
  // `draggingTagId` が消え、判定が必ず空振りする
  const sourceId = draggingTagId.value
  const zone = zoneOf(e)
  endTagDrag()
  if (sourceId === null || sourceId === target.id) return

  const from = tags.value.findIndex((t) => t.id === sourceId)
  if (from < 0) return

  // **掴んだ行を抜いてから相手の位置を数え直す。** 抜く前の添字で挿入すると、
  // 下へ動かしたときだけ1つ手前に入る（5.4 の `dropOnRow` と同じ）
  const next = tags.value.filter((t) => t.id !== sourceId)
  const to = next.findIndex((t) => t.id === target.id)
  if (to < 0) return
  next.splice(zone === 'before' ? to : to + 1, 0, tags.value[from]!)

  // **並びが変わらないなら何も送らない。** 送っても `sort_order` は同じ値に
  // なるが、「✓ 並び順を変更しました」だけが出て操作が効いたように見える
  if (next.every((t, i) => t.id === tags.value[i]?.id)) return

  const before = tags.value
  tags.value = next

  tagBusy.value = true
  try {
    const sent = await tagsApi.reorderTags(projectKey.value, next)
    if (sent > 0) await loadTags()
    tagResult.value = uiText("✓ 並び順を変更しました")
  } catch (e) {
    tags.value = before
    tagsError.value = toApiError(e)
    await loadTags()
  } finally {
    tagBusy.value = false
  }
}

// ── スプリント（5.9.5。`ApiDesign.md` 9.12）──────────────────────

const sprints = ref<Sprint[]>([])
const sprintsLoaded = ref(false)
const sprintsLoading = ref(false)
const sprintsError = ref<ApiError | null>(null)
const sprintResult = ref('')
const sprintBusy = ref(false)

/** モーダルの状態。`'new'` は追加、Sprint は編集、null は閉じている */
const editingSprint = ref<Sprint | 'new' | null>(null)
const sprintFieldErrors = ref<Record<string, string>>({})

/** 削除確認の対象 */
const deletingSprint = ref<Sprint | null>(null)

async function loadSprints(): Promise<void> {
  sprintsLoading.value = true
  sprintsError.value = null
  try {
    sprints.value = (await sprintsApi.listSprints(projectKey.value)).items
    sprintsLoaded.value = true
  } catch (e) {
    sprintsError.value = toApiError(e)
  } finally {
    sprintsLoading.value = false
  }
}

function openSprintModal(target: Sprint | 'new'): void {
  editingSprint.value = target
  sprintFieldErrors.value = {}
  sprintResult.value = ''
}

async function saveSprint(body: CreateSprintRequest): Promise<void> {
  const target = editingSprint.value
  if (target === null) return

  sprintBusy.value = true
  sprintFieldErrors.value = {}
  try {
    if (target === 'new') {
      await sprintsApi.createSprint(projectKey.value, body)
      sprintResult.value = uiText("✓ スプリント「{value0}」を追加しました", { value0: body.name })
    } else {
      await sprintsApi.updateSprint(projectKey.value, target.id, body)
      sprintResult.value = uiText("✓ スプリント「{value0}」を更新しました", { value0: body.name })
    }
    editingSprint.value = null
    // 並びが start_at に依るので、作成・更新のたびに取り直す。
    // 1件分の応答を差し込むだけでは、日付を変えたときに位置がずれる。
    await loadSprints()
  } catch (e) {
    const err = toApiError(e)
    if (err.status === 422 && err.details) {
      const map: Record<string, string> = {}
      for (const d of err.details) {
        if (d.field) map[d.field] = d.message
      }
      sprintFieldErrors.value = map
    } else {
      sprintsError.value = err
      editingSprint.value = null
    }
  } finally {
    sprintBusy.value = false
  }
}

async function confirmDeleteSprint(): Promise<void> {
  const sprint = deletingSprint.value
  if (sprint === null) return
  sprintBusy.value = true
  try {
    await sprintsApi.deleteSprint(projectKey.value, sprint.id)
    sprints.value = sprints.value.filter((s) => s.id !== sprint.id)
    deletingSprint.value = null
    sprintResult.value = uiText("✓ スプリント「{value0}」を削除しました", { value0: sprint.name })
  } catch (e) {
    sprintsError.value = toApiError(e)
    deletingSprint.value = null
  } finally {
    sprintBusy.value = false
  }
}

/**
 * 期間の表示（5.9.5 の `8/05 — 8/18`）。片方だけでも読める形にする。
 *
 * **`formatPlan` を使う**（7.5「予定日時の出し方」。pb-217）。終日は基準タイムゾーンの
 * 日付（終わりは1日戻す）で出す——見る人のタイムゾーンを通すと UTC より西の地域で
 * 前日へずれる。
 */
function sprintPeriod(s: Sprint): string {
  if (s.start_at === null && s.end_at === null) return '—'
  const tz = store.planTimezone
  const from = s.start_at !== null ? formatPlan(s.start_at, s.all_day, tz) : uiText("未定")
  const to = s.end_at !== null ? formatPlan(s.end_at, s.all_day, tz, true) : uiText("未定")
  return `${from} — ${to}`
}

// ── タブの切り替えで初回だけ取りに行く ──────────────────────────
//
// 一般タブしか見ない利用者に、使わない2本を払わせない（5.9）。
watch(tab, (next) => {
  if (next === 'tags' && !tagsLoaded.value && !tagsLoading.value) void loadTags()
  if (next === 'sprints' && !sprintsLoaded.value && !sprintsLoading.value) void loadSprints()
})


// ── 変更の検出 ────────────────────────────────────────────────
const current = computed(() => store.current)

const nameChanged = computed(() => current.value !== null && name.value.trim() !== current.value.name)

const descriptionChanged = computed(
  () => current.value !== null && description.value.trim() !== (current.value.description ?? ''),
)

const docClassChanged = computed(
  () => current.value !== null && defaultDocClass.value !== current.value.default_doc_classification,
)

/**
 * リポジトリの変更判定。
 *
 * 保存するときと同じ整形（空行を落とし、空文字のキーを外す）を通してから
 * 比べる。そうしないと「空の行を足して消した」だけで変更ありになる。
 */
const repositoriesChanged = computed(() => {
  const p = current.value
  if (p === null) return false
  const next = projectsApi.mergeRepositories(p.settings, repositories.value)['repositories']
  return JSON.stringify(next) !== JSON.stringify(projectsApi.readRepositories(p.settings))
})

// ── 表示するビュー（5.9.1。pb-296）────────────────────────────
//
// 候補は本体のガントと、プラグインの登録表から作る（5.15「プラグインの境界」）。

/** `repositories` を除いた `settings` の比較（表示するビューの欄が変わったか） */
function withoutRepositories(v: ProjectDetail['settings']): string {
  const rest: Record<string, unknown> = { ...v }
  delete rest['repositories']
  return JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]))
}

const viewsChanged = computed(() => {
  const p = current.value
  return p !== null && withoutRepositories(viewDraft.value) !== withoutRepositories(p.settings)
})

const viewChoices = computed(() => [
  { key: 'gantt', label: uiText('ガント'), description: uiText('時間軸に置いて、期日と依存関係を見る'), fallback: true, panel: null },
  ...viewPlugins.map((pl) => ({
    key: pl.menu.settingKey,
    label: uiText(pl.menu.label),
    description: uiText(pl.settings.description),
    fallback: pl.menu.defaultVisible,
    panel: pl.settings.panel ? defineAsyncComponent(pl.settings.panel) : null,
  })),
])

function viewOn(key: string, fallback: boolean): boolean {
  return projectsApi.readViewEnabled(viewDraft.value, key, fallback)
}

function setViewOn(key: string, on: boolean): void {
  changeViews(projectsApi.mergeViews(viewDraft.value, { [key]: on }))
}

// 変えたその場で保存する（5.9.1「表示するビュー」。pb-319）。基本情報の `[保存]` とは別の口で、
// ブロックの外のボタンで保存すると思わせない。
const viewSaving = ref(false)
const viewSaved = ref(false)
const viewError = ref<ApiError | null>(null)
const viewConflict = computed(() => viewError.value?.status === 409)

function changeViews(next: ProjectDetail['settings']): void {
  viewDraft.value = next
  viewSaved.value = false
  void flushViews()
}

/**
 * 下書きがサーバの値と違うあいだ送る。**送っている間の変更は、応答の後にまとめて送る**
 * （順に1本ずつ。並べて送ると、2本目が古い `version` で 409 になる）。
 * 土台はサーバの `settings`——入力中で未保存のリポジトリは送らない。
 */
async function flushViews(): Promise<void> {
  if (viewSaving.value) return
  viewSaving.value = true
  viewError.value = null
  try {
    while (current.value !== null && viewsChanged.value) {
      const p = current.value
      const sent = viewDraft.value
      const settings: ProjectDetail['settings'] = { ...sent }
      delete settings['repositories']
      if (p.settings['repositories'] !== undefined) settings['repositories'] = p.settings['repositories']
      const res = await projectsApi.updateProject(p.key, p.version, { settings })
      // 基本情報の入力中の値は消さない（resetForm を通さない）。version はストアが持つ
      store.setCurrent(res)
      if (viewDraft.value === sent) viewDraft.value = { ...res.settings }
    }
    viewSaved.value = true
  } catch (e: unknown) {
    viewError.value = toApiError(e)
    // 画面の値をサーバの値に戻す。保存されていない選択を残さない
    if (current.value) viewDraft.value = { ...current.value.settings }
  } finally {
    viewSaving.value = false
  }
}

/** 409 のあと、このブロックだけを取り直す。基本情報の入力中の値は残す */
async function reloadViews(): Promise<void> {
  viewError.value = null
  viewSaved.value = false
  await store.fetchCurrent(projectKey.value)
  if (store.current) viewDraft.value = { ...store.current.settings }
}

const dirty = computed(() => nameChanged.value || descriptionChanged.value || docClassChanged.value || repositoriesChanged.value)

/** 入力し直したら前回の結果表示を消す。古い `✓ 保存しました` を残さない */
watch(dirty, (d) => {
  if (d) saved.value = false
})

// ── 入力の検証（サーバ側の検証が正本。ここは押す前に気づかせるためのもの）──
const nameError = computed(() => {
  const v = name.value.trim()
  if (v === '') return uiText("プロジェクト名を入力してください")
  if (charLength(v) > MAX_NAME) return uiText("{value0}文字以内で入力してください", { value0: MAX_NAME })
  return null
})

/**
 * 保存してよい状態か。
 *
 * **リポジトリ1件ごとの検証は `RepositoryModal` が持つ**（5.9.1）。不正な行を
 * 一覧へ入れない作りにしてあるので、ここで行を見る必要がない。一覧側で弾くと、
 * 1行の不備が名前・説明の保存まで止める（手順11b の実機確認で起きた）。
 */
const valid = computed(
  () => nameError.value === null && charLength(description.value.trim()) <= MAX_DESCRIPTION,
)

// **基本情報を変えられるのは project.edit を持つ人（オーナー）だけ。** PM は読むだけ（DbDesign.md 6.36）
const canSave = computed(() => canEditProject.value && dirty.value && valid.value && !saving.value && !viewSaving.value)

// 入力欄に紐づくエラー（2.5 の details）。ログイン画面・作成モーダルと同じ扱い
const nameDetail = computed(() => saveError.value?.detailFor('name'))
const descriptionDetail = computed(() => saveError.value?.detailFor('description'))

/** 入力欄に紐づかないエラーだけを保存ボタンの近くに出す（同じ文言を二重に見せない） */
const generalSaveError = computed(() => {
  const e = saveError.value
  if (!e) return null
  if (e.detailFor('name') || e.detailFor('description')) return null
  return e.message
})

/** 409（2.8）。他の誰かが先に更新した。取り込むかどうかは利用者が決める */
const conflict = computed(() => saveError.value?.status === 409)

// ── 保存 ─────────────────────────────────────────────────────
async function save(): Promise<void> {
  const p = current.value
  if (p === null || !canSave.value) return

  saving.value = true
  saveError.value = null
  saved.value = false

  // 変更されたフィールドだけを送る（5.5 の部分更新）。
  const body: UpdateProjectRequest = {}
  if (nameChanged.value) body.name = name.value.trim()
  if (descriptionChanged.value) {
    // 空文字は「説明を消す」。5.5 は null と未送信を区別する
    const v = description.value.trim()
    body.description = v === '' ? null : v
  }
  if (docClassChanged.value) body.default_doc_classification = defaultDocClass.value
  if (repositoriesChanged.value) {
    // settings は丸ごと置き換わる。取得した値を土台にして、画面が知らないキーを落とさない（5.5）。
    // 表示するビューはその場で保存済みなので、サーバの値のまま送る（pb-319）
    body.settings = projectsApi.mergeRepositories(p.settings, repositories.value)
  }

  try {
    const res = await projectsApi.updateProject(p.key, p.version, body)
    store.setCurrent(res)
    resetForm(res)
    saved.value = true

    // メニューとプロジェクト切替（4.4）が出す名前は `GET /me` 由来である。
    // 取り直さないと、改名しても左のメニューは古い名前のままになる。
    if (body.name !== undefined) {
      try {
        await auth.refresh()
      } catch {
        // 表示が古いままになるだけ。保存そのものは済んでいる
      }
    }
  } catch (e: unknown) {
    saveError.value = toApiError(e)
  } finally {
    saving.value = false
  }
}

/** 409 のあと、サーバの最新を取り込む。入力中の内容は最新の値で置き換わる */
async function reload(): Promise<void> {
  saveError.value = null
  saved.value = false
  await load()
}

// ── リポジトリ（5.9.1）───────────────────────────────────────
//
// 一覧は表、追加と編集はモーダル。**確定しても画面上の一覧が変わるだけ**で、
// サーバへ送るのは一般タブの `[保存]` である。

/** 編集中の位置。`null` は閉じている、`-1` は新規追加 */
const editingIndex = ref<number | null>(null)
const editingDraft = ref<ProjectRepository>({ url: '' })

const isNewRepository = computed(() => editingIndex.value === -1)

function addRepository(): void {
  if (repositories.value.length >= MAX_REPOSITORIES) return
  editingDraft.value = { url: '' }
  editingIndex.value = -1
}

function editRepository(index: number): void {
  // 複製を渡す。キャンセルで元へ戻せるようにする
  editingDraft.value = { ...repositories.value[index]! }
  editingIndex.value = index
}

function applyRepository(next: ProjectRepository): void {
  if (editingIndex.value === null) return
  if (editingIndex.value === -1) repositories.value.push(next)
  else repositories.value[editingIndex.value] = next
  editingIndex.value = null
}

function removeRepository(index: number): void {
  repositories.value.splice(index, 1)
}

// ── アーカイブ（5.6 / 6.3）───────────────────────────────────
const isArchived = computed(() => current.value?.status === 'archived')

/**
 * `project.archive` を持つか。
 *
 * **`GET /projects/:key` が返した `my_permissions` を見る**（5.4）。auth ストアの
 * 写しではなくサーバがいま返した値なので、ここが最も新しい。
 */
const canArchive = computed(() => current.value?.my_permissions.includes('project.archive') ?? false)
const canEditProject = computed(() => current.value?.my_permissions.includes('project.edit') ?? false)
/** 暦の変更とタグ・スプリントの削除（オーナーと PM。DbDesign.md 6.36） */
const canPlan = computed(() => current.value?.my_permissions.includes('project.planning.manage') ?? false)

/**
 * `agent.setup` を持つか（手順28a）。
 *
 * **エージェント連携セットアップ（5.11）への導線を出し分ける。** この画面の
 * 必要権限は `project.edit` で、セットアップ側は `agent.setup` である
 * ——**0010 ではどちらも `project_owner` だけが持つが、同じとは限らない**ので
 * 導線の側でも見る（`GuiDesign.md` 7.3）。
 */
const canSetupAgents = computed(
  () => current.value?.my_permissions.includes('agent.setup') ?? false,
)

/** セットアップ画面（`GuiDesign.md` 5.11）。**タブではなく独立したルートである** */
const agentSetupPath = computed(() => `/p/${projectKey.value}/settings/agents`)

/**
 * アーカイブは確認を挟む（6.3）。**解除は挟まない。**
 * 6.3 が確認を求めているのはアーカイブであり、解除は失うものが無い。
 */
function requestArchiveToggle(): void {
  if (isArchived.value) {
    void runArchiveToggle()
    return
  }
  confirmOpen.value = true
}

async function runArchiveToggle(): Promise<void> {
  const p = current.value
  if (p === null) return

  archiving.value = true
  archiveError.value = null
  try {
    // API は冪等なので、二重送信しても状態は壊れない（5.6）
    const res = isArchived.value
      ? await projectsApi.unarchiveProject(p.key)
      : await projectsApi.archiveProject(p.key)
    // 応答は 5.4 と同形式。status と version が1往復で更新される
    store.setCurrent(res)
    resetForm(res)
    confirmOpen.value = false
  } catch (e: unknown) {
    archiveError.value = toApiError(e)
    confirmOpen.value = false
  } finally {
    archiving.value = false
  }
}

// ── 削除（5.9.3 / 6.3。`ApiDesign.md` 5.6.1）──────────────────────
/** `project.delete` を持つか（administrator だけ。`DbDesign.md` 7.2）。持たなければブロックごと出さない */
const canDelete = computed(() => current.value?.my_permissions.includes('project.delete') ?? false)
const deleteOpen = ref(false)
const deleting = ref(false)
const deleteError = ref<ApiError | null>(null)

function openDelete(): void {
  deleteError.value = null
  deleteOpen.value = true
}

/**
 * 消したら一覧へ移る。**`GET /me` を取り直す**——メニューのプロジェクト切替（4.4）から
 * 消すため。失敗しても移動は続ける（次のリロードで揃う）。
 */
async function runDelete(typed: string): Promise<void> {
  const p = current.value
  if (p === null) return
  deleting.value = true
  deleteError.value = null
  try {
    await projectsApi.deleteProject(p.key, typed.trim())
  } catch (e: unknown) {
    deleteError.value = toApiError(e)
    deleting.value = false
    return
  }
  try {
    await auth.refresh()
  } catch {
    // メニューの表示が古くなるだけで、削除そのものは済んでいる
  }
  deleting.value = false
  deleteOpen.value = false
  await router.replace('/projects')
}

// ── メンバータブ（5.9.2）─────────────────────────────────────
//
// ロールの表示名は `GET /roles?scope=project` から取る（`ApiDesign.md` 7.1）。
// **この画面は `project.edit` で開ける**——プロジェクト管理者は `user.manage` を
// 持たないため、`scope` を指定せずに呼ぶと 403 になる。7.1 が `?scope=project`
// だけを開放しているのは、まさにこの画面のためである。
//
// 手順14 より前は `lib/roles.ts` が対応表の写しを持っていた（`GuiDesign.md` 5.6
// 「同じものは全画面で同じ表記にする」）。正本は `DbDesign.md` 7.3 のシード。
const rolesStore = useRolesStore()

function roleLabel(role: string): string {
  return rolesStore.roleLabel(role)
}

</script>

<template>
  <div class="page" :class="{ mobile: ui.mobile, side: mobileSideBySide }">
    <!-- モバイル表示では上部バーが画面名を出す（2.7.3）。エージェント連携セットアップ（初回の接続）は
         PC の画面で行う（2.7.5）ので、導線も出さない -->
    <PageHeader v-if="!ui.mobile" :title="$ui('プロジェクト設定')">
      <template #actions>
        <!-- **タブにしない**（5.9）。独立したルートで必要権限も違うため、
             タブ列に混ぜると「同じ画面の続き」に見える -->
        <RouterLink v-if="canSetupAgents" class="secondary setup-link" :to="agentSetupPath"> {{ $ui('エージェント連携セットアップ →') }} </RouterLink>
      </template>
    </PageHeader>

    <div class="page-body">
      <!-- エラー（6.2）。原因はサーバが返した message をそのまま出す -->
      <EmptyState
        v-if="store.currentError && !store.current"
        :title="$ui('プロジェクトを取得できませんでした')"
        :description="store.currentError.message"
      >
        <template #action>
          <button type="button" class="primary" @click="load">{{ $ui('再試行') }}</button>
        </template>
      </EmptyState>

      <!-- 読み込み中はスケルトン。実際のブロックの形を模す（6.2） -->
      <div v-else-if="store.currentLoading && !store.current" class="blocks" aria-busy="true">
        <div v-for="n in 3" :key="n" class="block">
          <span class="skeleton title"></span>
          <span class="skeleton"></span>
          <span class="skeleton short"></span>
        </div>
      </div>

      <template v-else-if="store.current">
        <!-- モバイル表示の入口（2.7.5）。iPad 横では項目と並べ、開いている項目を示す -->
        <MobileSettingsList
          v-if="mobileListShown"
          class="m-list"
          :groups="mobileGroups"
          :current="mobileSideBySide ? tab : null"
          @select="openMobileItem"
        />
        <div v-if="panelShown" class="panel" data-testid="settings-panel">
        <div v-if="!ui.mobile" class="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="tab"
            :class="{ selected: tab === 'general' }"
            :aria-selected="tab === 'general'"
            @click="tab = 'general'"
          > {{ $ui('一般') }} </button>
          <button
            type="button"
            role="tab"
            class="tab"
            :class="{ selected: tab === 'members' }"
            :aria-selected="tab === 'members'"
            @click="tab = 'members'"
          > {{ $ui('メンバー') }} </button>
          <button
            type="button"
            role="tab"
            class="tab"
            :class="{ selected: tab === 'tags' }"
            :aria-selected="tab === 'tags'"
            @click="tab = 'tags'"
          > {{ $ui('タグ') }} </button>
          <button
            type="button"
            role="tab"
            class="tab"
            :class="{ selected: tab === 'sprints' }"
            :aria-selected="tab === 'sprints'"
            @click="tab = 'sprints'"
          > {{ $ui('スプリント') }} </button>
          <button
            type="button"
            role="tab"
            class="tab"
            :class="{ selected: tab === 'calendar' }"
            :aria-selected="tab === 'calendar'"
            @click="tab = 'calendar'"
          > {{ $ui('カレンダー') }} </button>
          <!-- ロールと権限（5.9.7）。表の編集は role.manage（オーナーと PM。Design.md 6.4.7） -->
          <button
            v-if="current?.my_permissions.includes('role.manage')"
            type="button"
            role="tab"
            class="tab"
            :class="{ selected: tab === 'roles' }"
            :aria-selected="tab === 'roles'"
            @click="tab = 'roles'"
          > {{ $ui('ロールと権限') }} </button>
        <button v-if="current?.my_permissions.includes('agent.manage')" type="button" role="tab" class="tab" :class="{selected:tab==='agents'}" :aria-selected="tab==='agents'" @click="tab='agents'">{{$ui('エージェント')}}</button>
      </div>

        <!-- ── 一般タブ（5.9.1）──────────────────────────────── -->
        <div v-if="tab === 'general'" class="blocks" role="tabpanel">
          <form class="block" @submit.prevent="save">
            <h2 class="block-title">{{ $ui('基本情報') }}</h2>

            <!-- 名前が先頭。キーは「一意に指すための識別子」であって
                 プロジェクトの一属性にすぎない（5.9.1） -->
            <label class="field">
              <span class="label">{{ $ui('プロジェクト名') }} <span class="required">*</span></span>
              <input
                v-model="name"
                type="text"
                name="name"
                v-max-chars="MAX_NAME"
                :aria-invalid="nameDetail !== undefined || nameError !== null"
                :disabled="saving || !canEditProject"
              />
              <span v-if="nameDetail" class="detail">{{ nameDetail.message }}</span>
              <span v-else-if="nameError && dirty" class="detail">✕ {{ nameError }}</span>
            </label>

            <div class="field">
              <span class="label">{{ $ui('プロジェクトキー') }}</span>
              <p class="static-value">{{ store.current.key }}</p>
              <!-- warning は「面」で表す（8.4.1）。理由は 5.2.1 にある -->
              <p class="warn">{{ $ui('⚠ キーは変更できません') }}</p>
            </div>

            <label class="field">
              <span class="label">{{ $ui('説明') }}</span>
              <textarea
                v-model="description"
                name="description"
                rows="3"
                v-max-chars="MAX_DESCRIPTION"
                :aria-invalid="descriptionDetail !== undefined"
                :disabled="saving || !canEditProject"
              ></textarea>
              <span v-if="descriptionDetail" class="detail">{{ descriptionDetail.message }}</span>
            </label>

            <!-- 新しい文書の区分（5.9.1。Design.md 6.4.8） -->
            <label class="field">
              <span class="label">{{ $ui('新しい文書の区分') }}</span>
              <select
                v-model="defaultDocClass"
                name="default_doc_classification"
                data-testid="default-doc-classification"
                class="doc-class-select"
                :disabled="saving || !canEditProject"
              >
                <option v-for="o in docClassOptions" :key="o.key" :value="o.key">{{ o.label }}</option>
              </select>
              <span class="hint">{{ $ui('既にある文書の区分は変わりません') }}</span>
            </label>

            <!-- リポジトリ（5.9.1）。PBはこのURLで自動的に何もしない -->
            <div class="field">
              <div class="field-head">
                <span class="label">{{ $ui('リポジトリ') }}</span>
                <button
                  type="button"
                  class="secondary small"
                  :disabled="saving || !canEditProject || repositories.length >= MAX_REPOSITORIES"
                  @click="addRepository"
                > {{ $ui('+ 追加') }} </button>
              </div>

              <p v-if="repositories.length === 0" class="hint"> {{ $ui('関連するリポジトリを登録できます。画面からリンクで開けるほか、 エージェントがMCP経由でプロジェクトの情報として受け取ります。') }} </p>

              <!-- 一覧は表。編集はモーダル（5.9.1）。入力欄を並べると
                   件数ぶん縦に伸び、他の設定が画面から押し出される -->
              <table v-if="repositories.length > 0" class="table repos">
                <thead>
                  <tr>
                    <th scope="col">URL</th>
                    <th scope="col">{{ $ui('表示名') }}</th>
                    <th scope="col">{{ $ui('説明') }}</th>
                    <th scope="col"><span class="sr-only">{{ $ui('操作') }}</span></th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="(repo, i) in repositories"
                    :key="i"
                    class="row"
                    @click="editRepository(i)"
                  >
                    <td class="url-cell">
                      <!-- ブラウザで開けるものだけリンクにする。行クリック（編集）と
                           競合しないよう伝播を止める -->
                      <a
                        v-if="isWebUrl(repo.url)"
                        :href="repo.url.trim()"
                        target="_blank"
                        rel="noopener noreferrer"
                        @click.stop
                      >
                        {{ repo.url }}
                      </a>
                      <span v-else>{{ repo.url }}</span>
                    </td>
                    <td>{{ repo.name || '—' }}</td>
                    <td class="muted">{{ repo.description || '—' }}</td>
                    <td class="actions-cell">
                      <button
                        type="button"
                        class="link-button"
                        :disabled="saving || !canEditProject"
                        @click.stop="removeRepository(i)"
                      > {{ $ui('削除') }} </button>
                    </td>
                  </tr>
                </tbody>
              </table>

              <p v-if="repositories.length >= MAX_REPOSITORIES" class="hint"> {{ $ui('登録できるのは') }}{{ MAX_REPOSITORIES }}{{ $ui('件までです。') }} </p>
            </div>

            <!-- 結果は操作した場所に出す（6.4）。トーストは使わない -->
            <div class="actions">
              <p v-if="generalSaveError" class="alert" role="alert">
                {{ generalSaveError }}
                <button v-if="conflict" type="button" class="link-button" @click="reload"> {{ $ui('最新の内容を取得') }} </button>
              </p>
              <p v-else-if="saved" class="ok" role="status">{{ $ui('✓ 保存しました') }}</p>
              <span v-else class="spacer"></span>

              <button type="submit" class="primary" :disabled="!canSave">
                {{ saving ? $ui("保存中…") : $ui("保存") }}
              </button>
            </div>
          </form>

          <!-- 表示するビュー（5.9.1）。変えたその場で保存する（pb-319） -->
          <section class="block views-block">
            <h2 class="block-title">{{ $ui('表示するビュー') }}</h2>
            <div v-for="v in viewChoices" :key="v.key" class="view-choice">
              <label class="view-line">
                <input
                  type="checkbox"
                  :checked="viewOn(v.key, v.fallback)"
                  :disabled="saving || !canEditProject"
                  @change="setViewOn(v.key, ($event.target as HTMLInputElement).checked)"
                />
                <span class="view-name">{{ v.label }}</span>
                <span class="hint view-desc">{{ v.description }}</span>
              </label>
              <component
                :is="v.panel"
                v-if="v.panel && viewOn(v.key, v.fallback)"
                :project-key="projectKey"
                :settings="viewDraft"
                :disabled="saving || !canEditProject"
                @update="changeViews($event)"
              />
            </div>
            <p class="hint">{{ $ui('ⓘ バックログとチケット検索はいつも出ます。隠したビューも URL で開けます') }}</p>
            <p v-if="viewError" class="alert" role="alert">
              {{ viewError.message }}
              <button v-if="viewConflict" type="button" class="link-button" @click="reloadViews"> {{ $ui('最新の内容を取得') }} </button>
            </p>
            <p v-else-if="viewSaving" class="hint" role="status">{{ $ui('保存中…') }}</p>
            <p v-else-if="viewSaved" class="ok" role="status">{{ $ui('✓ 保存しました') }}</p>
          </section>

          <!-- ワークフロー（参照のみ。5.9.1。拡充か削除かは実物を見て決める） -->
          <section class="block">
            <h2 class="block-title">{{ $ui('ワークフロー') }}<span class="note">{{ $ui('（参照のみ）') }}</span></h2>
            <template v-if="store.current.workflow">
              <p class="static-value">{{ store.current.workflow.name }}</p>
              <p class="statuses">
                <span v-for="(s, i) in store.current.workflow.statuses" :key="s.key">
                  <span v-if="i > 0" class="sep" aria-hidden="true"> ─ </span>{{ statusLabel(s.key, s.name) }}
                </span>
              </p>
            </template>
            <p v-else class="hint">{{ $ui('ワークフローが設定されていません。') }}</p>
          </section>

          <!-- プロジェクトの状態（5.6 / 6.3）。権限が無ければブロックごと出さない -->
          <section v-if="canArchive" class="block">
            <h2 class="block-title">{{ $ui('プロジェクトの状態') }}</h2>
            <div class="state-line">
              <!-- 状態を色だけで示さない（9.2）ので文字で出す -->
              <p class="static-value">
                {{ isArchived ? $ui("● アーカイブ済み") : $ui("● 有効") }}
              </p>
              <button
                type="button"
                class="secondary"
                :disabled="archiving"
                @click="requestArchiveToggle"
              >
                {{ isArchived ? $ui("アーカイブを解除") : $ui("アーカイブする") }}
              </button>
            </div>
            <p v-if="archiveError" class="alert" role="alert">{{ archiveError.message }}</p>
            <p v-else class="hint"> {{ $ui('アーカイブすると、プロジェクト一覧の既定の表示から外れます。解除もできます。') }} </p>
          </section>

          <!-- 物理削除（5.9.3）。project.delete を持たなければブロックごと出さない。
               **アーカイブ済みのときだけ押せる**（サーバも 409 で拒む） -->
          <section v-if="canDelete" class="block delete-block">
            <h2 class="block-title">{{ $ui('プロジェクトの削除') }}</h2>
            <div class="state-line">
              <p class="static-value">{{ $ui('チケット・コメント・文書ごと消え、戻せません。') }}</p>
              <button
                type="button"
                class="danger"
                :disabled="!isArchived || deleting"
                @click="openDelete"
              > {{ $ui('プロジェクトを削除') }} </button>
            </div>
            <p class="hint">
              {{ isArchived ? $ui('削除しても監査ログは残ります。') : $ui('アーカイブしてから削除できます。') }}
            </p>
          </section>
        </div>

        <!-- ── メンバータブ（5.9.2）─────────────────────────── -->
        <div v-else-if="tab === 'members'" class="blocks" role="tabpanel">
          <section class="block">
            <!-- 見出しは置かず、[+ メンバーを追加] だけを右端に寄せる（タグ・スプリントの .block-head と同じ並び） -->
            <div v-if="canManageMembers" class="block-head block-head--end">
              <button class="primary" type="button" :disabled="memberBusy" @click="openAddMember">{{ $ui('+ メンバーを追加') }}</button>
            </div>
            <p v-if="memberResult" class="ok" role="status">{{ memberResult }}</p>
            <p v-if="memberError" class="alert" role="alert">{{ memberError }}</p>
            <div class="members-table-scroll">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col" class="icon-col"><span class="sr-only">{{ $ui('種別') }}</span></th>
                  <th scope="col">{{ $ui('名前') }}</th>
                  <th scope="col">{{ $ui('メール') }}</th>
                  <th scope="col">{{ $ui('ロール') }}</th>
                  <th scope="col">{{ $ui('参加日') }}</th>
                  <th v-if="canManageMembers" scope="col">{{ $ui('操作') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="m in store.current.members" :key="m.actor_id">
                  <td class="icon-col">
                    <span v-if="m.kind === 'system'" :aria-label="$ui('システム')">⚙</span>
                    <Avatar v-else :name="m.display_name" :kind="m.kind" :id="m.actor_id" :size="20" />
                  </td>
                  <td>{{ m.display_name }}</td>
                  <!-- エージェントとシステムは app_user を持たないため null（5.9.2） -->
                  <td class="muted">{{ m.email ?? '—' }}</td>
                  <!-- 持つロールをすべて出す。**評価者は枠で目立たせる**（5.9.2） -->
                  <td>
                    <span class="roles-cell">
                      <span v-for="r in m.roles" :key="r" class="role-name" :class="{ evaluator: r === 'project_evaluator' }">{{ roleLabel(r) }}</span>
                    </span>
                  </td>
                  <td class="date">{{ formatDate(m.joined_at) }}</td>
                  <td v-if="canManageMembers">
                    <span v-if="m.kind === 'user'" class="member-actions">
                      <button type="button" class="secondary" :disabled="memberBusy"
                        :aria-label="$ui('{value0} のロールを変更', { value0: m.display_name })" @click="openEditMember(m)">{{ $ui('ロールを変更') }}</button>
                      <button type="button" class="secondary" :disabled="memberBusy || hasLockedRole(m.roles)"
                        :title="hasLockedRole(m.roles) ? $ui('あなたが持たない権限を含むロールがあるため外せません') : undefined"
                        :aria-label="$ui('{value0} をメンバーから削除', { value0: m.display_name })" @click="deletingMember = m">{{ $ui('削除') }}</button>
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
            </div>

            <p class="count">{{ store.current.members.length }}{{ $ui('件') }}</p>
            <p v-if="!canManageMembers" class="hint">{{ $ui('メンバーの管理はプロジェクトオーナーかプロジェクトマネージャに依頼してください。') }}</p>
          </section>
        </div>

        <!-- ── タグタブ（5.9.4）──────────────────────────────── -->
        <div v-else-if="tab === 'tags'" class="blocks" role="tabpanel">
          <section class="block">
            <div class="block-head">
              <h2 class="block-title">{{ $ui('タグ') }}</h2>
              <button
                type="button"
                class="secondary"
                :disabled="tagBusy || newTagName !== null"
                @click="startAddTag"
              > {{ $ui('+ 追加') }} </button>
            </div>

            <!-- 操作の結果は操作した場所に出す（6.4）。追加・改名・削除・
                 並べ替えで1つの欄を使い回す -->
            <p v-if="tagResult" class="ok" role="status">{{ tagResult }}</p>
            <p v-if="tagsError" class="alert" role="alert">✕ {{ tagsError.message }}</p>

            <div v-if="tagsLoading && !tagsLoaded" class="loading" aria-busy="true">
              <span class="skeleton"></span>
              <span class="skeleton short"></span>
            </div>

            <table v-else-if="tags.length > 0 || newTagName !== null" class="table tags">
              <thead>
                <tr>
                  <th scope="col" class="grip-col"><span class="sr-only">{{ $ui('並べ替え') }}</span></th>
                  <th scope="col">{{ $ui('名前') }}</th>
                  <th scope="col" class="count-col">{{ $ui('使用中') }}</th>
                  <th scope="col" class="actions-col"><span class="sr-only">{{ $ui('操作') }}</span></th>
                </tr>
              </thead>
              <tbody>
                <!-- **`dragover` に `.prevent` を付けない**（6.8）。受け取れる相手の
                     上でだけ既定を止めるので、止めるかどうかはハンドラが決める -->
                <tr
                  v-for="tag in tags"
                  :key="tag.id"
                  :class="{
                    dragging: draggingTagId === tag.id,
                    'drop-before': hintsTag(tag, 'before'),
                    'drop-after': hintsTag(tag, 'after'),
                  }"
                  @dragover="onDragOverTag($event, tag)"
                  @drop.prevent="dropTag($event, tag)"
                >
                  <td class="grip-col">
                    <span
                      class="grip"
                      draggable="true"
                      role="button"
                      :aria-label="$ui('{value0} を並べ替える', { value0: tag.name })"
                      @dragstart="draggingTagId = tag.id"
                      @dragend="endTagDrag()"
                      >⠿</span
                    >
                  </td>
                  <td class="name-col">
                    <template v-if="renamingTagId === tag.id">
                      <form class="inline-edit" @submit.prevent="submitRenameTag(tag)">
                        <input
                          v-model="renamingTagName"
                          type="text"
                          class="tag-name-input"
                          v-max-chars="30"
                          :aria-label="$ui('{value0} の新しい名前', { value0: tag.name })"
                          @keydown.esc="renamingTagId = null"
                        />
                        <button type="submit" class="primary small" :disabled="tagBusy"> {{ $ui('変更') }} </button>
                        <button
                          type="button"
                          class="secondary small"
                          :disabled="tagBusy"
                          @click="renamingTagId = null"
                        > {{ $ui('取消') }} </button>
                      </form>
                      <span v-if="renameTagError" class="detail">✕ {{ renameTagError }}</span>
                    </template>
                    <template v-else>{{ tag.name }}</template>
                  </td>
                  <td class="count-col">{{ tag.ticket_count }}{{ $ui('件') }}</td>
                  <td class="actions-col">
                    <div class="row-actions">
                      <button
                        type="button"
                        class="secondary small"
                        :disabled="tagBusy || renamingTagId === tag.id"
                        @click="startRenameTag(tag)"
                      > {{ $ui('名前を変更') }} </button>
                      <button
                        type="button"
                        class="danger small"
                        :disabled="tagBusy"
                        @click="deletingTag = tag"
                      > {{ $ui('削除') }} </button>
                    </div>
                  </td>
                </tr>

                <!-- 追加は行内（編集できるのが名前1つなので、モーダルは重い） -->
                <tr v-if="newTagName !== null" class="new-row">
                  <td class="grip-col"></td>
                  <td class="name-col">
                    <form class="inline-edit" @submit.prevent="submitNewTag">
                      <input
                        v-model="newTagName"
                        type="text"
                        class="tag-name-input"
                        v-max-chars="30"
                        :aria-label="$ui('新しいタグの名前')"
                        :placeholder="$ui('タグ名')"
                        @keydown.esc="newTagName = null"
                      />
                      <button type="submit" class="primary small" :disabled="tagBusy">{{ $ui('追加') }}</button>
                      <button
                        type="button"
                        class="secondary small"
                        :disabled="tagBusy"
                        @click="newTagName = null"
                      > {{ $ui('取消') }} </button>
                    </form>
                    <span v-if="newTagError" class="detail">✕ {{ newTagError }}</span>
                  </td>
                  <td class="count-col"></td>
                  <td class="actions-col"></td>
                </tr>
              </tbody>
            </table>

            <EmptyState
              v-else
              :title="$ui('タグがありません')"
              :message="$ui('タグはチケットを横断的に分類します。[+ 追加] から作成してください。')"
            />

            <p class="hint"> {{ $ui('ⓘ タグはチケットを横断的に分類します。「どの大きな仕事の一部か」はチケットの親子関係で表します') }} </p>
          </section>
        </div>

        <!-- ── カレンダータブ（5.9.6）。そのタブを開いたときに取りに行く ── -->
        <div v-else-if="tab === 'agents' && current?.my_permissions.includes('agent.manage')" role="tabpanel"><AgentMonitorSettings v-if="canEditProject" :project-key="projectKey" @updated="store.fetchCurrent(projectKey)" /><ManagedAgents :project-key="projectKey" /></div>
        <ProjectRoleTableTab
          v-else-if="tab === 'roles' && current?.my_permissions.includes('role.manage')"
          :key="`roles-${projectKey}`"
          :project-key="projectKey"
          :my-permissions="current.my_permissions"
        />
        <ProjectCalendarTab
          v-else-if="tab === 'calendar' && current"
          :key="projectKey"
          role="tabpanel"
          :project-key="projectKey"
          :project="current"
          :can-edit="canPlan"
          @updated="store.setCurrent"
        />

        <!-- ── スプリントタブ（5.9.5）───────────────────────── -->
        <div v-else class="blocks" role="tabpanel">
          <section class="block">
            <div class="block-head">
              <h2 class="block-title">{{ $ui('スプリント') }}</h2>
              <button
                type="button"
                class="secondary"
                :disabled="sprintBusy"
                @click="openSprintModal('new')"
              > {{ $ui('+ 追加') }} </button>
            </div>

            <p v-if="sprintResult" class="ok" role="status">{{ sprintResult }}</p>
            <p v-if="sprintsError" class="alert" role="alert">✕ {{ sprintsError.message }}</p>

            <div v-if="sprintsLoading && !sprintsLoaded" class="loading" aria-busy="true">
              <span class="skeleton"></span>
              <span class="skeleton short"></span>
            </div>

            <table v-else-if="sprints.length > 0" class="table sprints">
              <thead>
                <tr>
                  <th scope="col">{{ $ui('名前') }}</th>
                  <th scope="col">{{ $ui('期間') }}</th>
                  <th scope="col" class="status-col">{{ $ui('状態') }}</th>
                  <th scope="col" class="count-col">{{ $ui('進捗') }}</th>
                  <th scope="col" class="actions-col"><span class="sr-only">{{ $ui('操作') }}</span></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in sprints" :key="s.id">
                  <td class="name-col">
                    {{ s.name }}
                    <span v-if="s.goal" class="goal">{{ s.goal }}</span>
                  </td>
                  <td class="period">{{ sprintPeriod(s) }}</td>
                  <td class="status-col">{{ sprintStatusLabels[s.status] }}</td>
                  <!-- グラフは出さない（バーンダウンは進捗分析、/p/:key/insights。GuiDesign.md 5.9.5） -->
                  <td class="count-col">{{ s.closed_count }}/{{ s.ticket_count }}</td>
                  <td class="actions-col">
                    <div class="row-actions">
                      <button
                        type="button"
                        class="secondary small"
                        :disabled="sprintBusy"
                        @click="openSprintModal(s)"
                      > {{ $ui('編集') }} </button>
                      <button
                        type="button"
                        class="danger small"
                        :disabled="sprintBusy"
                        @click="deletingSprint = s"
                      > {{ $ui('削除') }} </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>

            <EmptyState
              v-else
              :title="$ui('スプリントがありません')"
              :message="$ui('[+ 追加] から作成すると、チケットに割り当てられるようになります。')"
            />
          </section>
        </div>
        </div>
      </template>
    </div>

    <RepositoryModal
      v-if="editingIndex !== null"
      :repository="editingDraft"
      :is-new="isNewRepository"
      @save="applyRepository"
      @close="editingIndex = null"
    />

    <Modal v-if="addingMember" :title="$ui('メンバーを追加')" @close="!memberBusy && (addingMember = false)">
      <form class="member-form" @submit.prevent="searchMembers">
        <label>{{ $ui('名前・メールで検索') }}<input v-model="memberQuery" :disabled="memberBusy || candidatesLoading" /></label>
        <button type="submit" class="secondary" :disabled="memberBusy || candidatesLoading || memberQuery.trim() === ''">{{ $ui('検索') }}</button>
        <label>{{ $ui('ユーザー') }}<select v-model="selectedMember" :aria-label="$ui('ユーザー')" :disabled="memberBusy || candidatesLoading">
          <option value="">{{ $ui('ユーザーを選択') }}</option>
          <option v-for="u in memberCandidates" :key="u.id" :value="u.id">{{ u.display_name }} — {{ u.email }}</option>
        </select></label>
        <p class="hint">{{ $ui('名前かメールアドレスの一部で探します（最大20件。所属済みの人は出ません）。') }}</p>
        <RoleChecklist v-model="selectedRoles" :locked="lockedRoles" :disabled="memberBusy" />
        <p v-if="memberError" class="alert" role="alert">{{ memberError }}</p>
      </form>
      <template #footer>
        <button type="button" class="secondary" :disabled="memberBusy" @click="addingMember = false">{{ $ui('キャンセル') }}</button>
        <button type="button" class="primary" :disabled="memberBusy || candidatesLoading || !selectedMember || selectedRoles.length === 0" @click="saveMember(selectedMember, selectedRoles)">{{ $ui('追加') }}</button>
      </template>
    </Modal>
    <Modal v-if="editingMember" :title="$ui('{value0} のロール', { value0: editingMember.display_name })" @close="!memberBusy && (editingMember = null)">
      <RoleChecklist v-model="selectedRoles" :locked="lockedRoles" :disabled="memberBusy" />
      <p class="hint">{{ $ui('1つ以上選びます。外すときは「削除」を使います。') }}</p>
      <p v-if="memberError" class="alert" role="alert">{{ memberError }}</p>
      <template #footer>
        <button type="button" class="secondary" :disabled="memberBusy" @click="editingMember = null">{{ $ui('キャンセル') }}</button>
        <button type="button" class="primary" :disabled="memberBusy || selectedRoles.length === 0" @click="saveMember(editingMember.actor_id, selectedRoles)">{{ $ui('保存') }}</button>
      </template>
    </Modal>
    <ConfirmDialog v-if="deletingMember" :title="$ui('メンバーを削除')"
      :message="$ui('「{value0}」をこのプロジェクトのメンバーから削除します。ユーザーアカウントは残ります。', { value0: deletingMember.display_name })"
      :confirm-label="$ui('削除する')" :busy="memberBusy" danger
      @confirm="saveMember(deletingMember.actor_id, null)" @cancel="!memberBusy && (deletingMember = null)" />

    <DeleteProjectDialog
      v-if="deleteOpen && current"
      :project-key="current.key"
      :name="current.name"
      :busy="deleting"
      :error-message="deleteError?.message ?? null"
      @confirm="runDelete"
      @cancel="!deleting && (deleteOpen = false)"
    />

    <ConfirmDialog
      v-if="confirmOpen"
      :title="$ui('プロジェクトをアーカイブ')"
      :message="$ui('「{value0}」をアーカイブします。\nプロジェクト一覧の既定の表示から外れます。あとで解除できます。', { value0: store.current?.name ?? '' })"
      :confirm-label="$ui('アーカイブする')"
      :busy="archiving"
      @confirm="runArchiveToggle"
      @cancel="confirmOpen = false"
    />

    <!-- タグの削除（6.3）。**使用中の件数を出す**——使用中でも消せるが、
         何件から外れるのかを知ったうえで押せるようにする -->
    <ConfirmDialog
      v-if="deletingTag"
      :title="$ui('タグを削除')"
      :message="$ui('タグ「{value0}」を削除します。\n{value1}', { value0: deletingTag.name, value1: deletingTag.ticket_count > 0
          ? $ui('{value0}件のチケットで使われています。チケットは消えず、このタグが外れます。', { value0: deletingTag.ticket_count })
          : $ui('このタグはどのチケットでも使われていません。') })"
      :confirm-label="$ui('削除する')"
      danger
      :busy="tagBusy"
      @confirm="confirmDeleteTag"
      @cancel="deletingTag = null"
    />

    <!-- スプリントの削除（6.3）。**チケットは消えない**旨を明記する -->
    <ConfirmDialog
      v-if="deletingSprint"
      :title="$ui('スプリントを削除')"
      :message="$ui('スプリント「{value0}」を削除します。\n割り当てられている{value1}件のチケットは消えず、スプリント未設定に戻ります。', { value0: deletingSprint.name, value1: deletingSprint.ticket_count })"
      :confirm-label="$ui('削除する')"
      danger
      :busy="sprintBusy"
      @confirm="confirmDeleteSprint"
      @cancel="deletingSprint = null"
    />

    <SprintModal
      v-if="editingSprint"
      :key="editingSprint === 'new' ? 'new' : editingSprint.id"
      :sprint="editingSprint === 'new' ? null : editingSprint"
      :busy="sprintBusy"
      :field-errors="sprintFieldErrors"
      @save="saveSprint"
      @close="editingSprint = null"
    />
  </div>
</template>

<style scoped>
/* ボタンと同じ高さに揃える（`base.css` の .secondary は button 前提の指定） */
.setup-link {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 var(--pb-space-3);
  border-radius: var(--pb-radius);
  font-weight: 600;
  white-space: nowrap;
  text-decoration: none;
}

.page {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.page-body {
  flex: 1;
  overflow: auto;
  padding: var(--pb-space-6);
}

/* ── タブ（5.9）────────────────────────────────────────── */
.tabs {
  overflow-x: auto;
  display: flex;
  gap: var(--pb-space-1);
  margin-bottom: var(--pb-space-4);
  border-bottom: 1px solid var(--pb-border);
}

.tab {
  flex-shrink: 0;
  white-space: nowrap;
  padding: var(--pb-space-2) var(--pb-space-4);
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--pb-text-muted);
  font: inherit;
  cursor: pointer;
}

.tab:hover {
  color: var(--pb-text);
}

/* 選択中を色だけで示さない（9.2）。下線の太さでも区別できるようにする */
.tab.selected {
  border-bottom-color: var(--pb-accent);
  color: var(--pb-text);
  font-weight: 600;
}

/* ── ブロック ──────────────────────────────────────────── */
.blocks {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-4);
  max-width: 880px;
}

.block {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-4);
  padding: var(--pb-space-4);
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-radius);
  background: var(--pb-surface);
}

.block-title {
  font-size: 14px;
  font-weight: 600;
}

.note {
  margin-left: var(--pb-space-2);
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 400;
}

/* ── 入力（作成モーダルと同じ形にそろえる）────────────────── */
.field {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-1);
  min-width: 0;
}

.field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--pb-space-3);
}

.label {
  color: var(--pb-text-muted);
  font-size: 13px;
}

.required {
  color: var(--pb-danger-text);
}

.static-value {
  margin: 0;
  font-weight: 600;
}

input[type='text'],
textarea {
  width: 100%;
  padding: 0 var(--pb-space-3);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  background: var(--pb-bg);
  color: inherit;
  font: inherit;
}

input[type='text'] {
  height: 36px;
}

/* 新しい文書の区分（Design.md 6.4.8）。入力欄と同じ高さ・枠にし、幅は選択肢に合わせる */
.doc-class-select {
  align-self: flex-start;
  min-width: 160px;
  height: 36px;
  padding: 0 var(--pb-space-2);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  background: var(--pb-bg);
  color: inherit;
  font: inherit;
}

textarea {
  padding: var(--pb-space-2) var(--pb-space-3);
  resize: vertical;
}

input[aria-invalid='true'],
textarea[aria-invalid='true'] {
  border-color: var(--pb-danger-border);
}

input:disabled,
textarea:disabled {
  opacity: 0.6;
}

.detail {
  color: var(--pb-danger-text);
  font-size: 13px;
}

.views-block .view-choice {
  display: grid;
  gap: var(--pb-space-2);
  padding: var(--pb-space-1) 0;
}

.view-line {
  display: flex;
  align-items: baseline;
  gap: var(--pb-space-2);
}

.view-name {
  min-width: 8em;
  font-weight: 600;
}

.view-desc {
  margin: 0;
}

.hint {
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
  line-height: 1.7;
}

/* warning は面で表す（8.4.1）。文字はベース色のまま */
.warn {
  margin: 0;
  padding: var(--pb-space-1) var(--pb-space-2);
  border: 1px solid var(--pb-warning-border);
  border-radius: var(--pb-radius);
  background: var(--pb-warning-bg);
  color: var(--pb-warning-text);
  font-size: 13px;
}

/* ── リポジトリ（5.9.1）───────────────────────────────── */
.repos {
  table-layout: fixed;
}

.repos th:nth-child(1) {
  width: 45%;
}

.repos th:nth-child(2) {
  width: 20%;
}

.repos th:nth-child(4) {
  width: 64px;
}

.repos td {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.url-cell {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}

.url-cell a {
  color: var(--pb-accent);
}

.muted {
  color: var(--pb-text-muted);
}

.actions-cell {
  text-align: right;
}

.link-button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--pb-text-muted);
  font: inherit;
  font-size: 13px;
  text-decoration: underline;
  white-space: nowrap;
  cursor: pointer;
}

.link-button:hover:not(:disabled) {
  color: var(--pb-text);
}

.row {
  cursor: pointer;
}

.row:hover {
  background: var(--pb-hover);
}

/* ── 保存 ─────────────────────────────────────────────── */
.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--pb-space-3);
}

.spacer {
  flex: 1;
}

.alert {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--pb-space-3);
  margin: 0;
  padding: var(--pb-space-2) var(--pb-space-3);
  border: 1px solid var(--pb-danger-border);
  border-radius: var(--pb-radius);
  background: var(--pb-danger-bg);
  color: var(--pb-danger-text);
  font-size: 13px;
}

.ok {
  flex: 1;
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.state-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--pb-space-3);
}

.statuses {
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.sep {
  color: var(--pb-text-muted);
}

button:disabled {
  cursor: default;
  opacity: 0.5;
}

/* ── メンバー（5.9.2）─────────────────────────────────── */
.table {
  /* 見出しの `.sr-only`（position: absolute）の位置の基準にする。付けないと横に送る枠
     （モバイルの `.block`）より外の祖先を基準に置かれ、枠で切られずに頁を横に溢れさせる
     （iPhone でスプリントの表が頁を 43px 横に送った。MySettingsPage の `.mfa-table` と同じ形） */
  position: relative;
  width: 100%;
  border-collapse: collapse;
}
.member-form { display: flex; flex-direction: column; gap: var(--pb-space-3); }
.member-form label { display: flex; flex-direction: column; gap: var(--pb-space-1); }
.member-form input, .member-form select { width: 100%; min-width: 0; }

.members-table-scroll {
  overflow-x: auto;
}
.members-table-scroll table { min-width: 720px; }
.members-table-scroll td:nth-child(2) { min-width: 8em; white-space: nowrap; }
/* ロールは複数並ぶ（5.9.2）。評価者は枠で囲む——オーナーが自分を評価者にしたことに気づけるように */
.roles-cell { display: inline-flex; flex-wrap: wrap; gap: var(--pb-space-1) var(--pb-space-2); }
.role-name { white-space: nowrap; }
.role-name.evaluator {
  padding: 0 var(--pb-space-2);
  border: 1px solid var(--pb-border);
  border-radius: var(--pb-radius);
  font-size: 12px;
}
.member-actions { display: inline-flex; gap: var(--pb-space-2); white-space: nowrap; }

th {
  padding: var(--pb-space-2) var(--pb-space-3);
  border-bottom: 1px solid var(--pb-border);
  color: var(--pb-text-muted);
  font-size: 13px;
  font-weight: 600;
  text-align: left;
}

td {
  padding: var(--pb-space-3);
  border-bottom: 1px solid var(--pb-line);
}

.icon-col {
  width: 32px;
}

.date {
  color: var(--pb-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.count {
  margin: 0;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.sr-only {
  position: absolute;
  overflow: hidden;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* ── 読み込み中（6.2）─────────────────────────────────── */
.skeleton {
  display: block;
  height: 14px;
  border-radius: var(--pb-radius);
  background: var(--pb-hover);
}

.skeleton.title {
  width: 30%;
}

.skeleton.short {
  width: 60%;
}

/* ── タグ・スプリント（5.9.4 / 5.9.5）──────────────────── */

/* 見出しと [+ 追加] を1行に並べる */
.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--pb-space-3);
}

.block-head .block-title {
  margin: 0;
}

/* 見出しを持たない行（メンバータブ。5.9.2）。ボタンだけを右端に寄せる */
.block-head--end {
  justify-content: flex-end;
}

.loading {
  display: flex;
  flex-direction: column;
  gap: var(--pb-space-2);
}

/* `⠿` のドラッグ列。掴む対象だと分かるようにカーソルを変える */
.grip-col {
  width: 32px;
}

.grip {
  display: inline-block;
  color: var(--pb-text-muted);
  cursor: grab;
  user-select: none;
}

.grip:active {
  cursor: grabbing;
}

tr.dragging {
  opacity: 0.5;
}

/* ドロップ先の挿入線（5.9.4。判定は `lib/dnd.ts`）。
   **罫線ではなく `box-shadow` の内側で描く**——`border` を足すと行の高さが
   2px 変わり、掴んで動かすたびに表全体が上下にずれる（5.4 と同じ）。
   **面は使わない。** タグは親子を持たないので「その行**に**入る」が無い。
   色は `--pb-accent`（8.6 が禁じるのは danger / warning / ai の意味色である） */
tr.drop-before td {
  box-shadow: inset 0 2px 0 0 var(--pb-accent);
}

tr.drop-after td {
  box-shadow: inset 0 -2px 0 0 var(--pb-accent);
}

.name-col {
  /* 名前を優先して伸ばす。他の列は内容ぶんで足りる */
  width: 100%;
}

/* ゴールは名前の下に小さく添える（別の列にすると横幅を食う） */
.goal {
  display: block;
  margin-top: 2px;
  color: var(--pb-text-muted);
  font-size: 13px;
}

.count-col,
.status-col {
  width: 1%;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* 数える列は右寄せ。桁が揃って読み比べられる */
.count-col {
  text-align: right;
}

.period {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/*
 * **セルに display:flex を掛けない。** th / td を flex にすると表の
 * レイアウトから外れ、行の区切り線が操作列の手前で切れる（1440px と 900px の
 * どちらでも起きた）。getBoundingClientRect() は妥当な箱を返すので、
 * 実測では拾えない——スクリーンショットを見て気づいた崩れである。
 * 並べるのは中の入れ物の役目にする。
 */
.actions-col {
  width: 1%;
  white-space: nowrap;
}

.row-actions {
  display: flex;
  gap: var(--pb-space-2);
  justify-content: flex-end;
}

/* 行内編集（タグは編集できるのが名前1つなのでモーダルにしない） */
.inline-edit {
  display: flex;
  align-items: center;
  gap: var(--pb-space-2);
}

/*
 * **要素セレクタに勝てる詳細度で書く。** 上の `input[type='text']` は
 * (0,1,1) で `width: 100%` を持ち、クラス1つ (0,1,0) では負ける。
 * ここは flex の中なので 100% だとボタンを押し出してしまう。
 */
.inline-edit input[type='text'] {
  width: auto;
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
}

.new-row td {
  background: var(--pb-hover);
}

/* ── モバイル表示（`GuiDesign.md` 2.7.4・2.7.5・2.7.8）──────────────
   入口のリストから項目へ進む。項目の中身は PC のタブのまま、余白 16px・カードの角丸 14px・
   押せる大きさ 44px・入力欄 16px（iOS は 16px 未満の欄で画面を拡大する）に整える */
.mobile .page-body {
  padding: 0;
}

.mobile .panel {
  padding: var(--pb-space-4);
}

.mobile .page-body > .blocks {
  padding: var(--pb-space-4);
}

/* iPad 横：リスト（390px）と項目を並べ、それぞれが自分の中でスクロールする（2.7.3） */
.mobile.side .page-body {
  display: flex;
  overflow: hidden;
}

.mobile.side .m-list {
  flex: 0 0 390px;
  min-height: 0;
  overflow-y: auto;
  border-right: 1px solid var(--pb-line);
}

.mobile.side .panel {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
}

.mobile .block {
  border-radius: 14px;
  /* 表は表の中だけで横に送る（頁を横に溢れさせない） */
  overflow-x: auto;
}

.mobile input[type='text'],
.mobile input[type='url'],
.mobile input[type='search'],
.mobile input[type='date'],
.mobile input[type='number'],
.mobile input:not([type]),
.mobile select {
  height: 44px;
  font-size: 16px;
}

.mobile textarea {
  font-size: 16px;
}

.mobile button {
  min-height: 44px;
}
</style>
