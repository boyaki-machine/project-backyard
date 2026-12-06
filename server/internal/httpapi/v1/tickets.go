// GET /api/v1/projects/{key}/tickets（ApiDesign.md 9.2）。
//
// **バックログ画面（GuiDesign.md 5.4）の唯一のデータ源**であり、未実装の
// カンバン・ガントも同じエンドポイントを読む。同一データの別の描き方であって、
// 別のクエリではない（4.1.1）。
//
// **既定が他の一覧と2か所ちがう**（9.2.1）。
//
//   - per_page の既定が 200（他は 25）。この画面はページャを持たず、
//     フィルタ後の全件を1回で取り切る（9.2.3）
//   - sort の既定が sort_key（他は updated_at）。人が手で並べた順序（9.4）を
//     既定の見え方にする
//
// **ページャは規約どおり返す**（9.2.3）。画面が出さないだけである。total が
// per_page を超えたら、画面が件数とともに「フィルタで絞り込んでください」を出す。
// サーバは 200 件で打ち切るだけでエラーにしない。
package v1

import (
	"context"
	"fmt"
	"hash/fnv"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
	"github.com/boyaki-machine/project-backyard/server/internal/store/search"
)

// ticketTypeEpic は種別「エピック」（DbDesign.md 6.6）。
//
// **3値のうちこれだけが名前で参照される。** エピックはバックログに行として出さず
// フィルタになるため（GuiDesign.md 5.4）、画面もサーバも「エピックかどうか」を
// 見る箇所がある。story と task は値域の一員としてしか出てこない。
const ticketTypeEpic = "epic"

// チケットの権限キー（DbDesign.md 7.2 の権限カタログ）。
//
// **ルート定義で宣言するものはここに置かない**（routes.go に文字列で並べる方が、
// 眺めたときに必要権限が読める。Design.md 6.4.4）。ここに在るのは
// **本文の内容によって追加で要る権限**で、宣言では表せないものだけである。
const (
	// permTicketAssign は assignee_id を変えるときに追加で要る（ApiDesign.md 9.5.2）。
	//
	// **遷移（9.6）の required_permission はここに置かない。** あちらは
	// workflow_transition の列から読む値であり、プロジェクトごとに変わる。
	permTicketAssign = "ticket.assign"

	// permTicketEdit / permTicketSelfEdit は 9.5.2 と 9.9 の「どの項目を送ったか
	// で可否が決まる」判定に使う（0029）。
	//
	// **ルート定義は RequireAnyProjectPermission で両方を並べる**ので、
	// どちらか一方を持っていれば通る。**狭いほうしか持たない呼び出し元に
	// 対して、送れる項目を絞るのがハンドラの仕事である。**
	//
	// **ハンドラに置く判定の一覧と、ハンドラに残す理由は Design.md 6.4.4 にある。**
	permTicketEdit            = "ticket.edit"
	permTicketSelfEdit        = "ticket.self_edit"
	permTicketActualPointEdit = "ticket.actual_point.edit"
	// permTicketExecutionEdit は実行モード・readiness・スコープ境界の変更（DbDesign.md 6.36）。
	permTicketExecutionEdit = "ticket.execution.edit"
)

// selfEditDeniedFields は ticket.self_edit だけを持つ呼び出し元が送れない項目
// （ApiDesign.md 9.5.2、DbDesign.md 6.13）。
//
// **エージェントを縛る側が書くものを、エージェント自身に書かせない**——
// execution_mode / readiness / readiness_note / scope がそれである
// （9.5.2「スコープ境界は縛る側が書くものである」）。
//
// **type も入る**。種別の切り替えは盤面の見え方を
// 変える——タスクをエピックへ変えると、その行はバックログから消えてフィルタの
// 選択肢になる（GuiDesign.md 5.4）。
//
// **working_agent_id は自己申告の欄**（DbDesign.md 6.6）で、遷移の副作用として
// 自動で立つ。**actual_hours は pb_submit_result の cost と二重になる。**
// **sprint_id は 0028 以降どの経路からも書けない**（use_sprint_endpoint）。
var selfEditDeniedFields = []string{
	"type",
	"execution_mode", "readiness", "readiness_note", "scope",
	"working_agent_id", "actual_hours",
	// 時間重複チェックとアンカー（9.5.2。pb-296）。人が置く連鎖のずらしの縛りで、
	// エージェントが書き換えると人の連鎖の結果が変わる——scope を開けないのと同じ理由。
	"no_overlap", "start_pinned", "due_pinned",
}

// チケットの値域（ApiDesign.md 9.2.1 / 9.3、DbDesign.md 6.6 の CHECK と同じ）。
var (
	actualPointVersionPattern = regexp.MustCompile(`^actual-v[0-9]+$`)
	ticketTypes               = []string{"epic", "story", "task"}
	ticketPriorities          = []string{"lowest", "low", "medium", "high", "highest"}
	ticketStatusCatego        = []string{"todo", "in_progress", "review", "done"}

	// 手順27 で PATCH に開けた3つ（ApiDesign.md 9.5.2、DbDesign.md 6.6 の CHECK）。
	ticketExecutionModes = []string{"human_only", "agent_only", "agent_draft"}
	ticketReadinessSet   = []string{"red", "yellow", "green"}

	// ticketScopeArrayKeys は scope の既知のキー（Requirements.md 10.5.3）。
	//
	// **形だけを見る。** ここに挙がったキーは「文字列の配列であること」だけを
	// 検証し、**未知のキーは拒まずそのまま保存する**（9.5.2）——境界の表し方は
	// プロジェクトごとに育つので、知らないキーを1つ付けただけで更新が丸ごと
	// 落ちると往復が増えるだけになる（9.15 の完了レポートと同じ判断）。
	ticketScopeArrayKeys = []string{"allow", "deny", "repositories", "external_apis"}
)

// ticketSortSpec は 9.2.1 の sort / order / per_page の既定と許可リスト。
var ticketSortSpec = SortSpec{
	Allowed: []string{
		"sort_key", "seq", "title", "status", "priority",
		"due_at", "created_at", "updated_at",
		// closed_at はチケット検索の「完了日」の列（9.2.1）
		"closed_at",
	},
	DefaultSort:    "sort_key",
	DefaultOrder:   OrderAsc,
	DefaultPerPage: 200,
}

// ticketViewGantt は view=gantt（9.2.6）。ganttMaxTickets はそのときの件数の上限。
//
// **上限を外さない。** 外すと応答の大きさがデータ量で決まり、性能の予測が立たなくなる
// （9.2.3）。ページで区切らないのは、取得の途中の並べ替え・追加で行が抜けたり重なったり
// するためで、その代わりに上限を 200 から 5,000 へ上げる。
const (
	ticketViewGantt = "gantt"
	ganttMaxTickets = 5000
)

// ganttLinkTypes はガントが描く依存の種別（GuiDesign.md 5.14）。ListLinksAmongTickets の
// IN 句と同じ並びで、試験が突き合わせる。
var ganttLinkTypes = []string{"FS", "SS", "FF", "SF", "blocks"}

// ganttSortSpec は view=gantt のときの並べ替え。許可する項目は一覧と同じで、
// 件数だけを変える（page / per_page は parseGanttPage が受けない）。
var ganttSortSpec = SortSpec{
	Allowed:        ticketSortSpec.Allowed,
	DefaultSort:    ticketSortSpec.DefaultSort,
	DefaultOrder:   ticketSortSpec.DefaultOrder,
	DefaultPerPage: ganttMaxTickets,
}

// filterAll / filterOpen / filterClosed は open クエリの内部表現（9.2.1）。
const (
	filterAll    = "all"
	filterOpen   = "open"
	filterClosed = "closed"
)

// assigneeMe / filterNone / sprintActive はクエリに書ける特別な値（9.2.1）。
//
// **配列の値としてSQLへ渡さない。** ULID の値域と重ならない保証が無く、
// 混ぜると「none という ID のアクター」と区別できなくなるためである。
const (
	assigneeMe   = "me"
	filterNone   = "none"
	sprintActive = "active"
)

// dueWithinPattern は due_within の書式（9.2.1 の「7d 形式」）。
var dueWithinPattern = regexp.MustCompile(`^([0-9]+)d$`)

// ticketFilters は 9.2.1 のクエリパラメータを解析した結果。
type ticketFilters struct {
	statusKeys       []string
	statusCategories []string
	types            []string
	priorities       []string
	assigneeIDs      []string
	assigneeNone     bool
	tagIDs           []string
	tagNone          bool
	sprintIDs        []string
	sprintNone       bool
	openFilter       string
	dueWithinDays    int32
	overdueOnly      bool
	plannedFrom      *time.Time
	plannedTo        *time.Time
	staleDays        int32
	parentSeqs       []int32

	// sprintActive は sprint=active（9.2.1）。進行中のスプリントに属するもの。
	// ULID は SQL が問い合わせのたびに引く（画面の手持ちの ULID は古くなりうる）。
	sprintActive bool

	// 検索の条件（9.2.1「検索の条件」）。
	//
	// keywordTerms は q を語に分けたもの（store/search が作る）。**パターンへの変換と
	// 問い合わせの形の選択も store/search が行う**。一致の判定は一覧のクエリに
	// 持ち込まず、ID に変えてから渡す（Design.md 4.6 の隔離）。keywordSet は
	// 「q に語が1つ以上あった」。
	keywordTerms  []string
	keywordSet    bool
	backlogSearch bool

	// seqFrom / seqTo は両端を含む。**0 は指定なし**（seq は1から始まる）。
	seqFrom int32
	seqTo   int32

	// 日時の範囲は since 以上・before 未満。Valid が偽なら指定なし。
	startedSince  *time.Time
	startedBefore *time.Time
	closedSince   *time.Time
	closedBefore  *time.Time

	// includeRetired は retired（9.2.1）。**既定は false** で、
	// スプリントを終えて棚に戻ったものを一覧から外す。
	includeRetired bool

	// stagedOnly は staged（9.2.1「オンステージで絞る」）。**画面は送らない**
	// ——MCP の pb_list_tasks が、オンステージの行とその配下だけを取るための条件である。
	stagedOnly bool

	// gantt は view=gantt（9.2.6）。件数の上限・棚に戻ったものの既定・依存の同梱が変わる。
	gantt bool
	// timeline は view=timeline（9.2.7。pb-296）。上限と棚に戻ったものの既定はガントと同じで、
	// 対象を settings.timeline_epics の配下の時刻付きに絞り、epics[]・baselines を足す。
	timeline bool

	// normalized は ETag の材料（9.2.5）。解析後の値から作るので、
	// 同じ意味の違う書き方（?type=bug,task と ?type=task,bug）が同じ値になる。
	normalized string
}

// listTickets は GET /api/v1/projects/{key}/tickets を処理する。
func (h *handler) listTickets(w http.ResponseWriter, r *http.Request) {
	p, _, projectID, ok := projectScopeContext(w, r, h.q, "GET /projects/{key}/tickets")
	if !ok {
		return
	}

	filters, filterErr := parseTicketFilters(r, p)
	// **ページの読み方はクエリの view から直接決める。** 絞り込みに誤りがあると filters は
	// ゼロ値で返るので、filters.gantt を見ると page / per_page の誤りを取りこぼす。
	var page Page
	var pageErr *apierr.Error
	if v := r.URL.Query().Get("view"); v == ticketViewGantt || v == ticketViewTimeline {
		page, pageErr = parseGanttPage(r, v)
	} else {
		page, pageErr = ParsePage(r, ticketSortSpec)
	}
	// 2.6 の details は「項目ごとの誤り」を並べるものなので、
	// 先に見つかったほうだけを返さず、両方を1つの 422 にまとめる。
	if e := mergeValidationErrors(pageErr, filterErr); e != nil {
		apierr.Write(w, r, e)
		return
	}

	// キーワードは store/search で一致する ID に変えてから渡す（9.2.1「検索の条件」。
	// Design.md 4.6 の隔離）。**一覧のクエリは語もパターンも知らない。**
	keywordIDs := []string{}
	if filters.keywordSet {
		searchIDs := search.TicketIDs
		if filters.backlogSearch {
			searchIDs = search.BacklogTicketIDs
		}
		ids, err := searchIDs(r.Context(), h.q, projectID, filters.keywordTerms)
		if err != nil {
			apierr.Write(w, r, apierr.New(apierr.InternalError).
				WithCause(fmt.Errorf("キーワード検索を行えない: %w", err)))
			return
		}
		// **nil を渡さない**——pgx は nil を NULL として送る（parentSeqs と同じ扱い）
		if ids != nil {
			keywordIDs = ids
		}
	}

	// due_within の境界（9.2.1）。**基準タイムゾーンで N 日後の日の終わり**（翌日の0時）を
	// ここで計算して瞬間で渡す（pb-217）。SQL で timezone() を入れ子にすると sqlc の書き換えが崩れる。
	var dueBefore *time.Time
	if filters.dueWithinDays >= 0 {
		loc, err := projectLocation(r.Context(), h.q, projectID)
		if err != nil {
			apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(err))
			return
		}
		t := dayStartIn(time.Now(), loc, int(filters.dueWithinDays)+1)
		dueBefore = &t
	}

	// view=timeline（9.2.7）。プロジェクトの行を1回読み、タイムライン対象エピックを決める（DbDesign.md 6.4）。
	// **選んだエピックが無ければ items も epics も空**——SQL の起点が無くなるだけで、分岐を持たない。
	timelineEpics := []int32{}
	var tlProject gen.GetProjectTimelineSettingsRow
	var tlSettings timelineSettings
	if filters.timeline {
		row, err := h.q.GetProjectTimelineSettings(r.Context(), projectID)
		if err != nil {
			apierr.Write(w, r, apierr.New(apierr.InternalError).
				WithCause(fmt.Errorf("タイムラインの設定を読めない: %w", err)))
			return
		}
		tlProject = row
		tlSettings = readTimelineSettings(row.Settings)
		timelineEpics = tlSettings.Epics
	}

	rows, err := h.q.ListTickets(r.Context(), gen.ListTicketsParams{
		ProjectID:        projectID,
		StatusKeys:       filters.statusKeys,
		StatusCategories: filters.statusCategories,
		Types:            filters.types,
		Priorities:       filters.priorities,
		AssigneeIds:      filters.assigneeIDs,
		AssigneeNone:     filters.assigneeNone,
		TagIds:           filters.tagIDs,
		TagNone:          filters.tagNone,
		SprintIds:        filters.sprintIDs,
		SprintNone:       filters.sprintNone,
		SprintActive:     filters.sprintActive,
		OpenFilter:       filters.openFilter,
		DueBefore:        dueBefore,
		OverdueOnly:      filters.overdueOnly,
		PlannedFrom:      filters.plannedFrom,
		PlannedTo:        filters.plannedTo,
		StaleDays:        filters.staleDays,
		ParentSeqs:       filters.parentSeqs,
		KeywordSet:       filters.keywordSet,
		BacklogSearch:    filters.backlogSearch && filters.keywordSet,
		KeywordIds:       keywordIDs,
		SeqFrom:          filters.seqFrom,
		SeqTo:            filters.seqTo,
		StartedSince:     filters.startedSince,
		StartedBefore:    filters.startedBefore,
		ClosedSince:      filters.closedSince,
		ClosedBefore:     filters.closedBefore,
		IncludeRetired:   filters.includeRetired,
		StagedOnly:       filters.stagedOnly,
		TimelineOnly:     filters.timeline,
		TimelineEpicSeqs: timelineEpics,
		Sort:             page.Sort,
		SortOrder:        page.Order,
		PageLimit:        int32(page.Limit()),
		PageOffset:       int32(page.Offset()),
	})
	if err != nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(fmt.Errorf("チケット一覧を読めない: %w", err)))
		return
	}

	// tags[] は行ごとに引かず1回でまとめる（9.2.2 の要点）。
	ticketIDs := make([]string, 0, len(rows))
	for _, row := range rows {
		ticketIDs = append(ticketIDs, row.ID)
	}
	tagsByTicket, err := ticketTagsFor(r.Context(), h.q, ticketIDs)
	if err != nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(err))
		return
	}

	marks, err := delegationMarksFor(r.Context(), h.q, projectID, ticketIDs)
	if err != nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(err))
		return
	}

	items := make([]ticketListItem, 0, len(rows))
	var total int64
	var lastUpdated time.Time
	for _, row := range rows {
		item := buildTicketListItem(row, tagsByTicket[row.ID])
		item.Delegation = marks[row.ID]
		items = append(items, item)
		// 窓関数の値はどの行も同じ。0件のときは 0 のままでよい。
		total, lastUpdated = row.Total, row.LastUpdatedAt
	}

	etag := withDelegationMarks(ticketsETag(filters.normalized, page, total, lastUpdated), items)
	if !filters.gantt && !filters.timeline {
		// 差分取得（2.7 / 9.2.5）。**If-None-Match が一致すれば 304**（pb-296）。一致を見るのは
		// 材料を集めた後なので、減るのは転送と JSON の組み立てである（Timeline.md 5.7）。
		if writeNotModified(w, r, etag) {
			return
		}
		w.Header().Set("ETag", etag)
		WriteJSON(w, http.StatusOK, NewList(items, page, int(total)))
		return
	}

	// view=gantt（9.2.6）と view=timeline（9.2.7）。依存は返したチケットの ID で1回だけ引く（設計方針3）。
	links := []ganttLinkItem{}
	if len(ticketIDs) > 0 {
		linkRows, err := h.q.ListLinksAmongTickets(r.Context(), ticketIDs)
		if err != nil {
			apierr.Write(w, r, apierr.New(apierr.InternalError).
				WithCause(fmt.Errorf("ガントの依存を読めない: %w", err)))
			return
		}
		for _, l := range linkRows {
			links = append(links, ganttLinkItem{
				ID: l.ID, SourceSeq: l.SourceSeq, TargetSeq: l.TargetSeq,
				LinkType: l.LinkType, LagDays: l.LagDays, LagSeconds: l.LagSeconds, Origin: l.Origin,
			})
		}
	}
	etag = ganttETag(etag, links)
	if filters.timeline {
		// タイムラインの links[] は依存の4種だけに絞る（9.2.7）。ETag の④⑤は絞る前の依存で
		// 作る——材料が多いぶん変わりやすいだけで、変わったのに一致することは無い
		h.writeTimelineList(w, r, projectID, filters, page, rows, items, total, etag, links, tlProject, tlSettings)
		return
	}
	if writeNotModified(w, r, etag) {
		return
	}
	w.Header().Set("ETag", etag)
	WriteJSON(w, http.StatusOK, ganttList{List: NewList(items, page, int(total)), Links: links})
}

// ganttList は view=gantt の応答（9.2.6）。9.2.2 のエンベロープに links を足した形。
type ganttList struct {
	List[ticketListItem]
	Links []ganttLinkItem `json:"links"`
}

// ganttLinkItem は view=gantt の links[] の1本（9.2.6）。
//
// **origin を含める**——未確認の AI 提案を紫の破線で描くため（GuiDesign.md 8.4.2）。
// created_at は出さず、ETag の材料にだけ使う。
type ganttLinkItem struct {
	ID        string `json:"id"`
	SourceSeq int32  `json:"source_seq"`
	TargetSeq int32  `json:"target_seq"`
	LinkType  string `json:"link_type"`
	LagDays   int32  `json:"lag_days"`
	// LagSeconds は秒のずらし（DbDesign.md 6.6.3。pb-332）
	LagSeconds int32  `json:"lag_seconds"`
	Origin     string `json:"origin"`
}

// parseGanttPage は view=gantt の並べ替えを読む（9.2.6）。
//
// **page / per_page は受けない。** 受けると「2ページ目のガント」が作れ、依存の
// 「両端が items に含まれる」がページごとに変わる。黙って無視せず 422 にする——
// 送った側の誤りが、1ページ目を返されて気づかれないまま残るため。
func parseGanttPage(r *http.Request, view string) (Page, *apierr.Error) {
	q := r.URL.Query()
	var details []apierr.Detail
	for _, field := range []string{"page", "per_page"} {
		if q.Has(field) {
			details = append(details, apierr.Detail{
				Field: field, Code: "invalid",
				Message: field + " は view=" + view + " と一緒に指定できません（上限 " +
					strconv.Itoa(ganttMaxTickets) + " 件を1回で返します）",
			})
		}
	}
	page, err := ParsePage(r, ganttSortSpec)
	if len(details) > 0 {
		return Page{}, mergeValidationErrors(apierr.New(apierr.ValidationFailed).WithDetails(details...), err)
	}
	return page, err
}

// parseTicketFilters は 9.2.1 のクエリを解析する。
//
// **解釈できない値は既定へ丸めず 422**（2.6）。ただし status / assignee / tag /
// sprint の値そのもの（ステータスキー・ULID）は照合しない——存在しない値は
// 何にも当たらないだけであり、他プロジェクトの ID を投げて存在を探れる経路を
// 作らないためでもある（Design.md 6.4.5）。
func parseTicketFilters(r *http.Request, p *auth.Principal) (ticketFilters, *apierr.Error) {
	q := r.URL.Query()
	var details []apierr.Detail
	f := ticketFilters{
		statusKeys:       []string{},
		statusCategories: []string{},
		types:            []string{},
		priorities:       []string{},
		assigneeIDs:      []string{},
		tagIDs:           []string{},
		sprintIDs:        []string{},
		// **nil にしない。** pgx は nil スライスを SQL の NULL として送るため、
		// cardinality(NULL) = NULL となり「指定なし」の判定が偽になって
		// 1件も返らなくなる。他の配列フィルタが splitFilter の空スライスで
		// 埋まっているのと同じ理由である。
		parentSeqs:    []int32{},
		openFilter:    filterAll,
		dueWithinDays: -1,
		// staleDays も「指定なし」を負で表す（dueWithinDays と同じ）。
		// 0 は「0日以上更新なし」＝全件になってしまうため使えない。
		staleDays: -1,
	}
	var parts []string
	add := func(name string, values []string) {
		if len(values) > 0 {
			sorted := slices.Clone(values)
			slices.Sort(sorted)
			parts = append(parts, name+"="+strings.Join(sorted, ","))
		}
	}

	// view（9.2.6）。**gantt だけを受ける。** 棚に戻ったものの既定がこれで変わるので、
	// retired より先に読む。
	switch v := q.Get("view"); v {
	case "":
	case ticketViewGantt:
		f.gantt = true
		parts = append(parts, "view="+ticketViewGantt)
	case ticketViewTimeline:
		f.timeline = true
		parts = append(parts, "view="+ticketViewTimeline)
	default:
		details = append(details, apierr.Detail{
			Field: "view", Code: "invalid", Message: "view は gantt または timeline で指定してください",
		})
	}

	f.statusKeys = splitFilter(q.Get("status"))
	add("status", f.statusKeys)

	f.statusCategories = splitFilter(q.Get("status_category"))
	details = appendEnumErrors(details, "status_category", f.statusCategories, ticketStatusCatego)
	add("status_category", f.statusCategories)

	f.types = splitFilter(q.Get("type"))
	details = appendEnumErrors(details, "type", f.types, ticketTypes)
	add("type", f.types)

	f.priorities = splitFilter(q.Get("priority"))
	details = appendEnumErrors(details, "priority", f.priorities, ticketPriorities)
	add("priority", f.priorities)

	// assignee は me（自分）と none（未割当）を含みうる（9.2.1）。
	for _, v := range splitFilter(q.Get("assignee")) {
		switch v {
		case assigneeMe:
			f.assigneeIDs = append(f.assigneeIDs, p.ActorID)
		case filterNone:
			f.assigneeNone = true
		default:
			f.assigneeIDs = append(f.assigneeIDs, v)
		}
	}
	add("assignee", f.assigneeIDs)
	if f.assigneeNone {
		parts = append(parts, "assignee_none=1")
	}

	for _, v := range splitFilter(q.Get("tag")) {
		if v == filterNone {
			f.tagNone = true
			continue
		}
		f.tagIDs = append(f.tagIDs, v)
	}
	add("tag", f.tagIDs)
	if f.tagNone {
		parts = append(parts, "tag_none=1")
	}

	for _, v := range splitFilter(q.Get("sprint")) {
		switch v {
		case filterNone:
			f.sprintNone = true
		case sprintActive:
			f.sprintActive = true
		default:
			f.sprintIDs = append(f.sprintIDs, v)
		}
	}
	add("sprint", f.sprintIDs)
	if f.sprintNone {
		parts = append(parts, "sprint_none=1")
	}
	if f.sprintActive {
		parts = append(parts, "sprint_active=1")
	}

	// retired（9.2.1）。**棚に戻ったものを出すかどうか**で、
	// 既定は出さない。バックログの状態フィルタで完了を明示的に選んだときに
	// 画面が送る（GuiDesign.md 5.4「状態と期限のフィルタ」）。
	//
	// **view=gantt のときは既定で含める**（9.2.6）。ガントは過去も時間軸に並べる画面である。
	// retired=false を明示すれば外れる。
	switch v := q.Get("retired"); v {
	case "":
		if f.gantt || f.timeline {
			f.includeRetired = true
			parts = append(parts, "retired=true")
		}
	case "false":
		if f.gantt || f.timeline {
			parts = append(parts, "retired=false")
		}
	case "true":
		f.includeRetired = true
		parts = append(parts, "retired=true")
	default:
		details = append(details, apierr.Detail{
			Field: "retired", Code: "invalid",
			Message: "retired は true または false で指定してください",
		})
	}

	switch v := q.Get("open"); v {
	case "":
	case "true":
		f.openFilter = filterOpen
		parts = append(parts, "open=true")
	case "false":
		f.openFilter = filterClosed
		parts = append(parts, "open=false")
	default:
		details = append(details, apierr.Detail{
			Field: "open", Code: "invalid",
			Message: "open は true または false で指定してください",
		})
	}

	if v := q.Get("due_within"); v != "" {
		m := dueWithinPattern.FindStringSubmatch(v)
		if m == nil {
			details = append(details, apierr.Detail{
				Field: "due_within", Code: "invalid",
				Message: "due_within は 7d のように日数で指定してください",
			})
		} else {
			days, err := strconv.Atoi(m[1])
			if err != nil || days > 3650 {
				details = append(details, apierr.Detail{
					Field: "due_within", Code: "out_of_range",
					Message: "due_within は 3650d 以下で指定してください",
				})
			} else {
				f.dueWithinDays = int32(days)
				parts = append(parts, "due_within="+strconv.Itoa(days))
			}
		}
	}

	// overdue（9.2.1。手順19b）。**true 以外は受け付けない**——false は
	// 「期限を過ぎていないもの」ではなく「絞らない」であり、それはキーを
	// 送らないことで表せる。値を2つ持つと同じ意味の書き方が2通りになる。
	// staged（9.2.1「オンステージで絞る」）。**true 以外は受け付けない**
	// ——overdue と同じ形で、バックログ段だけを取る用途が無い。
	switch v := q.Get("staged"); v {
	case "":
	case "true":
		f.stagedOnly = true
		parts = append(parts, "staged=true")
	default:
		details = append(details, apierr.Detail{
			Field: "staged", Code: "invalid",
			Message: "staged は true で指定してください",
		})
	}

	switch v := q.Get("overdue"); v {
	case "":
	case "true":
		f.overdueOnly = true
		parts = append(parts, "overdue=true")
	default:
		details = append(details, apierr.Detail{
			Field: "overdue", Code: "invalid",
			Message: "overdue は true で指定してください",
		})
	}

	// 予定期間（9.2.1）はエポックミリ秒の半開区間で受ける（pb-217）。日の境界は画面が
	// 基準タイムゾーンで作る。started_* は実際の着手日時なので流用しない。
	f.plannedFrom, details = parseTicketInstant(q.Get("planned_from"), "planned_from", details)
	f.plannedTo, details = parseTicketInstant(q.Get("planned_to"), "planned_to", details)
	if f.plannedFrom != nil && f.plannedTo != nil && !f.plannedFrom.Before(*f.plannedTo) {
		details = append(details, apierr.Detail{
			Field: "planned_to", Code: "invalid",
			Message: "planned_to は planned_from より後の日時で指定してください",
		})
	}
	if f.plannedFrom != nil {
		parts = append(parts, "planned_from="+strconv.FormatInt(f.plannedFrom.UnixMilli(), 10))
	}
	if f.plannedTo != nil {
		parts = append(parts, "planned_to="+strconv.FormatInt(f.plannedTo.UnixMilli(), 10))
	}

	// stale（9.2.1。手順19b）。書式は due_within と同じ <N>d で、上限も同じ。
	if v := q.Get("stale"); v != "" {
		m := dueWithinPattern.FindStringSubmatch(v)
		if m == nil {
			details = append(details, apierr.Detail{
				Field: "stale", Code: "invalid",
				Message: "stale は 14d のように日数で指定してください",
			})
		} else {
			days, err := strconv.Atoi(m[1])
			if err != nil || days > 3650 {
				details = append(details, apierr.Detail{
					Field: "stale", Code: "out_of_range",
					Message: "stale は 3650d 以下で指定してください",
				})
			} else {
				f.staleDays = int32(days)
				parts = append(parts, "stale="+strconv.Itoa(days))
			}
		}
	}

	// parent は**カンマ区切りで複数指定できる**（9.2.1）。それぞれの部分木の
	// OR になる。バックログのエピックフィルタがこれを使う（GuiDesign.md 5.4）。
	//
	// **正規化では数値として並べ替える。** 他のフィルタは ULID や語なので
	// 文字列の並べ替えでよいが、seq は数なので "10" < "9" になってしまい、
	// ?parent=9,10 と ?parent=10,9 が別の ETag になる（9.2.5）。
	if raw := q.Get("parent"); raw != "" {
		seqs := make([]int32, 0, 4)
		for _, v := range splitFilter(raw) {
			n, err := strconv.ParseInt(v, 10, 32)
			if err != nil || n < 1 {
				details = append(details, apierr.Detail{
					Field: "parent", Code: "invalid",
					Message: "parent はチケット番号（1以上の整数）で指定してください",
				})
				continue
			}
			if !slices.Contains(seqs, int32(n)) {
				seqs = append(seqs, int32(n))
			}
		}
		if len(seqs) > 0 {
			slices.Sort(seqs)
			f.parentSeqs = seqs
			labels := make([]string, len(seqs))
			for i, n := range seqs {
				labels[i] = strconv.Itoa(int(n))
			}
			parts = append(parts, "parent="+strings.Join(labels, ","))
		}
	}

	// ── 検索の条件（9.2.1「検索の条件」）────────────────────
	//
	// **語は並べ替えて正規化する**（9.2.5）。語どうしは AND なので、順番違いは
	// 同じ意味である。空白だけの q は指定なしと同じ。
	if raw := q.Get("q"); raw != "" {
		if search.TooLong(raw) {
			details = append(details, apierr.Detail{
				Field: "q", Code: "out_of_range",
				Message: fmt.Sprintf("q は%d文字以内で指定してください", search.MaxQueryRunes),
			})
		} else if terms := search.Terms(raw); len(terms) > 0 {
			f.keywordSet = true
			f.keywordTerms = terms
			sorted := slices.Clone(terms)
			slices.Sort(sorted)
			parts = append(parts, "q="+strings.Join(sorted, " "))
		}
	}

	switch mode := q.Get("search_mode"); mode {
	case "", "fulltext":
	case "backlog":
		f.backlogSearch = true
		parts = append(parts, "search_mode=backlog")
	default:
		details = append(details, apierr.Detail{Field: "search_mode", Code: "invalid", Message: "search_mode は fulltext または backlog で指定してください"})
	}

	f.seqFrom, details = parseTicketSeqBound(q.Get("seq_from"), "seq_from", details)
	f.seqTo, details = parseTicketSeqBound(q.Get("seq_to"), "seq_to", details)
	if f.seqFrom > 0 && f.seqTo > 0 && f.seqFrom > f.seqTo {
		details = append(details, apierr.Detail{
			Field: "seq_to", Code: "invalid",
			Message: "seq_to は seq_from 以上で指定してください",
		})
	}
	if f.seqFrom > 0 {
		parts = append(parts, "seq_from="+strconv.Itoa(int(f.seqFrom)))
	}
	if f.seqTo > 0 {
		parts = append(parts, "seq_to="+strconv.Itoa(int(f.seqTo)))
	}

	f.startedSince, details = parseTicketInstant(q.Get("started_since"), "started_since", details)
	f.startedBefore, details = parseTicketInstant(q.Get("started_before"), "started_before", details)
	details, parts = appendTicketInstantRange(f.startedSince, f.startedBefore,
		"started_since", "started_before", details, parts)

	f.closedSince, details = parseTicketInstant(q.Get("closed_since"), "closed_since", details)
	f.closedBefore, details = parseTicketInstant(q.Get("closed_before"), "closed_before", details)
	details, parts = appendTicketInstantRange(f.closedSince, f.closedBefore,
		"closed_since", "closed_before", details, parts)

	if len(details) > 0 {
		return ticketFilters{}, apierr.New(apierr.ValidationFailed).WithDetails(details...)
	}

	slices.Sort(parts)
	f.normalized = strings.Join(parts, "&")
	return f, nil
}

// parseTicketSeqBound は seq_from / seq_to を読む（9.2.1「検索の条件」）。
// 未指定は 0。1以上の整数でなければ details に積む。
func parseTicketSeqBound(raw, field string, details []apierr.Detail) (int32, []apierr.Detail) {
	if raw == "" {
		return 0, details
	}
	n, err := strconv.ParseInt(raw, 10, 32)
	if err != nil || n < 1 {
		return 0, append(details, apierr.Detail{
			Field: field, Code: "invalid",
			Message: field + " はチケット番号（1以上の整数）で指定してください",
		})
	}
	return int32(n), details
}

// parseTicketInstant は started_* / closed_* を読む（9.2.1「検索の条件」）。
//
// **エポックミリ秒の瞬間だけを受ける**（ApiDesign.md 2.2、pb-224）。日付だけの
// `2026-09-01` は受けない——どのタイムゾーンの0時かをサーバが決めることになり、
// 画面が利用者のタイムゾーンで表示している日付とずれうる（日の境界は画面が作る）。
func parseTicketInstant(raw, field string, details []apierr.Detail) (*time.Time, []apierr.Detail) {
	t, ok := parseAPIInstant(raw)
	if !ok {
		return nil, append(details, apierr.Detail{
			Field: field, Code: "invalid",
			Message: field + " はエポックミリ秒の整数で指定してください（例：1788188400000）",
		})
	}
	return t, details
}

// appendTicketInstantRange は since < before を確かめ、正規化の材料を足す（9.2.1 / 9.2.5）。
//
// **前後が逆なら 422 にする。** 黙って空の結果を返すと、入力の誤りが「該当なし」に見える。
// 正規化は UTC に揃える——同じ瞬間を違う時差で書いても同じ ETag になるようにする。
func appendTicketInstantRange(
	since, before *time.Time, sinceField, beforeField string,
	details []apierr.Detail, parts []string,
) ([]apierr.Detail, []string) {
	if since != nil && before != nil && !since.Before(*before) {
		details = append(details, apierr.Detail{
			Field: beforeField, Code: "invalid",
			Message: beforeField + " は " + sinceField + " より後の日時で指定してください",
		})
	}
	if since != nil {
		parts = append(parts, sinceField+"="+since.UTC().Format(time.RFC3339Nano))
	}
	if before != nil {
		parts = append(parts, beforeField+"="+before.UTC().Format(time.RFC3339Nano))
	}
	return details, parts
}

// splitFilter はカンマ区切りの複数指定を分解する（9.2.1）。
// 空要素と前後の空白は落とし、重複も畳む。
func splitFilter(raw string) []string {
	if raw == "" {
		return []string{}
	}
	out := make([]string, 0, 4)
	for _, v := range strings.Split(raw, ",") {
		v = strings.TrimSpace(v)
		if v != "" && !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

// appendEnumErrors は値域の決まっているフィルタを照合する。
func appendEnumErrors(
	details []apierr.Detail, field string, values, allowed []string,
) []apierr.Detail {
	for _, v := range values {
		if !slices.Contains(allowed, v) {
			details = append(details, apierr.Detail{
				Field: field, Code: "invalid",
				Message: fmt.Sprintf("%s は %s のいずれかで指定してください",
					field, strings.Join(allowed, " / ")),
			})
			return details // 同じ項目で何件も並べない
		}
	}
	return details
}

// ticketsETag は一覧の ETag を作る（ApiDesign.md 9.2.5）。
//
// 「①フィルタ条件を正規化した文字列のハッシュ ②結果の件数 ③結果の
// MAX(updated_at)」から生成する。
//
// **フィルタ条件をハッシュに混ぜるのは本エンドポイント固有である**（9.2.5）。
// 5.1 の /projects と違い条件の組み合わせが多く、「件数と最終更新が同じで
// 内容が違う結果」が現実に起こりうる（?type=bug と ?type=task が偶然どちらも
// 12件で最終更新が同じ、など）。
//
// **sort / order / page / per_page もハッシュに含める。** ETag は応答本文を
// 指す検証子であり（RFC 9110 8.8.1）、並び順やページが違えば本文も違う。
// 9.2.5 の「フィルタ条件」を条件節だけに読むと、2ページ目と1ページ目が
// 同じ ETag になる。
// ganttETag は view=gantt / view=timeline の ETag（9.2.5）。一覧の ETag に、同梱した依存の件数と
// 中身のハッシュを足す。**依存の増減もずらしの変更も、どちらのチケットの updated_at も動かさない**
// （9.10.1）ので、チケットの材料だけでは線やずらしを変えても ETag が変わらない。
//
// **中身（id・両端・種別・ずらし・origin）を混ぜる**（pb-335）。以前は件数と MAX(created_at) で、
// PATCH でずらしを変えても ETag が動かず、他の人の画面が 304 を受け続けて線の札が古いまま残った。
// 依存は読み込み済みなので、列（updated_at）を足さずに済む。1本ごとのハッシュを足し合わせるのは、
// 並びに依らない値にするため。
//
// 一覧の ETag の閉じ引用符の内側に足す。弱い検証子（W/"…"）の形を崩さない。
func ganttETag(ticketsETag string, links []ganttLinkItem) string {
	var sum uint64
	for _, l := range links {
		h := fnv.New64a()
		fmt.Fprintf(h, "%s|%d|%d|%s|%d|%d|%s", l.ID, l.SourceSeq, l.TargetSeq, l.LinkType, l.LagDays, l.LagSeconds, l.Origin)
		sum += h.Sum64()
	}
	body := strings.TrimSuffix(ticketsETag, `"`)
	return fmt.Sprintf(`%s-lnk-%d-%016x"`, body, len(links), sum)
}

func ticketsETag(normalized string, page Page, total int64, lastUpdated time.Time) string {
	h := fnv.New32a()
	fmt.Fprintf(h, "%s|sort=%s|order=%s|page=%d|per_page=%d",
		normalized, page.Sort, page.Order, page.Page, page.PerPage)

	stamp := etagStamp(lastUpdated)
	return fmt.Sprintf(`W/"tkt-%08x-%d-%d"`, h.Sum32(), total, stamp)
}

// delegationMarksFor は一覧の行に出す自律実行の印を、チケット ID ごとに引く（pb-276）。
func delegationMarksFor(ctx context.Context, q gen.Querier, projectID string, ticketIDs []string) (map[string]*delegationMark, error) {
	out := map[string]*delegationMark{}
	if len(ticketIDs) == 0 {
		return out, nil
	}
	rows, err := q.ListDelegationMarks(ctx, gen.ListDelegationMarksParams{ProjectID: projectID, TicketIds: ticketIDs})
	if err != nil {
		return nil, fmt.Errorf("自律実行の印を読めない: %w", err)
	}
	for _, m := range rows {
		out[m.TicketID] = &delegationMark{
			RootSeq: m.RootSeq, IsRoot: m.IsRoot, Status: m.Status, OpenConfirmations: m.OpenConfirmations,
			Reported: m.Reported,
		}
	}
	return out, nil
}

// withDelegationMarks は ETag に印を混ぜる（pb-276）。確認待ちが立った・委任が止まった・
// 完了レポートを出した（pb-307）だけではチケットの updated_at が動かないので、混ぜないと
// 画面が差分なしと読んで印を出し直さない。印が1つも無ければ元の ETag のまま。
func withDelegationMarks(etag string, items []ticketListItem) string {
	h := fnv.New32a()
	n := 0
	for _, it := range items {
		if m := it.Delegation; m != nil {
			fmt.Fprintf(h, "%d:%d:%s:%d:%t|", it.Seq, m.RootSeq, m.Status, m.OpenConfirmations, m.Reported)
			n++
		}
	}
	if n == 0 {
		return etag
	}
	return strings.TrimSuffix(etag, `"`) + fmt.Sprintf(`-d%08x"`, h.Sum32())
}
