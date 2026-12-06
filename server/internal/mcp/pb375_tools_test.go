package mcp

import (
	"encoding/json"
	"strings"
	"testing"
)

// pb-375：MCP の不足機能（絞り込みの全開放・見渡す read 系・返信先・コメントの修正・
// 起票のアンカー・文書の属性）。

// queryOnly は REST に 422 を返させ、最初の1回の要求だけを記録させる。
// 一覧系は成功するとプロジェクトの基準タイムゾーンを引きにもう1回叩くので、
// そちらでクエリの記録が上書きされるのを避ける。
func queryOnly() *fakeREST {
	return &fakeREST{status: 422, body: `{"error":{"code":"validation_failed","message":"x"}}`}
}

func TestListTasksOpensAllTicketFilters(t *testing.T) {
	rest := queryOnly()
	callTool1(t, New(rest, "v0"), toolCallBody("pb_list_tasks", `{
		"type":"task,story","priority":"high","tag":"none","sprint":"active",
		"retired":false,"overdue":true,"due_within":"7d","stale":"14d",
		"seq_from":3,"seq_to":"9","search_mode":"backlog","q":"検索",
		"planned_from":"2026-09-30T09:00:00+09:00","closed_before":"2026-10-01T00:00:00Z",
		"sort":"closed_at","order":"desc","page":2,"per_page":50}`))

	want := map[string]string{
		"type": "task,story", "priority": "high", "tag": "none", "sprint": "active",
		"retired": "false", "overdue": "true", "due_within": "7d", "stale": "14d",
		"seq_from": "3", "seq_to": "9", "search_mode": "backlog", "q": "検索",
		// ISO8601 はエポックミリ秒へ直して渡す（REST はエポックしか受けない）
		"planned_from": "1790726400000", "closed_before": "1790812800000",
		"sort": "closed_at", "order": "desc", "page": "2", "per_page": "50",
	}
	for k, v := range want {
		if got := rest.gotQuery.Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	if len(rest.gotQuery) != len(want) {
		t.Errorf("余計なクエリがある: %v", rest.gotQuery)
	}
}

func TestListTasksDropsFalseForTrueOnlyFilters(t *testing.T) {
	// staged / overdue は REST が true しか受けない（false は 422）。指定なしとして扱う。
	rest := queryOnly()
	callTool1(t, New(rest, "v0"), toolCallBody("pb_list_tasks", `{"staged":false,"overdue":false}`))
	if len(rest.gotQuery) != 0 {
		t.Errorf("false を送っている: %v", rest.gotQuery)
	}
}

func TestListTasksRejectsNonISOInstant(t *testing.T) {
	rest := queryOnly()
	res := decodeRPC(t, callMCP(t, New(rest, "v0"), agentPrincipal(),
		toolCallBody("pb_list_tasks", `{"started_since":"1790726400000"}`)))
	if res.Error == nil || res.Error.Code != codeInvalidParams {
		t.Fatalf("エラー = %+v, want invalid params", res.Error)
	}
	if rest.calls != 0 {
		t.Errorf("誤った日時で REST を叩いている（%d 回）", rest.calls)
	}
}

func TestPlanningDataConvertsISOAndFixesView(t *testing.T) {
	// pb-375 まで planned_from を文字列のまま渡し、REST が必ず 422 を返していた。
	rest := queryOnly()
	callTool1(t, New(rest, "v0"), toolCallBody("pb_get_planning_data",
		`{"planned_from":"2026-09-30T09:00:00+09:00","planned_to":"2026-10-01T09:00:00+09:00","type":"task","staged":false,"assignee":"me"}`))
	q := rest.gotQuery
	if q.Get("view") != "gantt" || q.Get("planned_from") != "1790726400000" ||
		q.Get("planned_to") != "1790812800000" || q.Get("type") != "task" {
		t.Errorf("クエリ = %v", q)
	}
	if q.Has("staged") {
		t.Errorf("staged=false を送っている: %v", q)
	}
	// me は所有者へ写す（pb_list_tasks と同じ）
	if q.Get("assignee") == "me" || q.Get("assignee") == "" {
		t.Errorf("assignee = %q, me を所有者へ写していない", q.Get("assignee"))
	}
}

func TestListActivityBuildsEntityFromSeq(t *testing.T) {
	rest := &fakeREST{body: `{"items":[{"id":"01A","action":"transition","occurred_at":1786407164000}],"page":1,"per_page":20,"total":1,"total_pages":1}`}
	out := callTool1(t, New(rest, "v0"), toolCallBody("pb_list_activity", `{"seq":31,"action":"transition","per_page":5}`))
	if out.IsError {
		t.Fatal(out)
	}
	if rest.gotPath != "/api/v1/projects/demo/activity" {
		t.Errorf("path = %s", rest.gotPath)
	}
	if rest.gotQuery.Get("entity") != "ticket:31" || rest.gotQuery.Get("action") != "transition" || rest.gotQuery.Get("per_page") != "5" {
		t.Errorf("クエリ = %v", rest.gotQuery)
	}
	// 日時は ISO8601 で返す（rest.go の isoTimes）
	if !strings.Contains(out.Content[0].Text, `"occurred_at":"2026-`) {
		t.Errorf("occurred_at が ISO8601 になっていない: %s", out.Content[0].Text)
	}
}

func TestListActivityWithoutSeqIsProjectWide(t *testing.T) {
	rest := &fakeREST{body: `{"items":[]}`}
	callTool1(t, New(rest, "v0"), toolCallBody("pb_list_activity", `{}`))
	if len(rest.gotQuery) != 0 {
		t.Errorf("引数なしでクエリが付いている: %v", rest.gotQuery)
	}
}

func TestListSprintsHitsSprints(t *testing.T) {
	rest := &fakeREST{body: `{"items":[]}`}
	out := callTool1(t, New(rest, "v0"), toolCallBody("pb_list_sprints", `{}`))
	if out.IsError || rest.gotPath != "/api/v1/projects/demo/sprints" || rest.gotMethod != "GET" {
		t.Fatalf("%+v %+v", rest, out)
	}
}

func TestDelegationSummaryConvertsPeriod(t *testing.T) {
	rest := &fakeREST{body: `{"summary_md":"x"}`}
	callTool1(t, New(rest, "v0"), toolCallBody("pb_get_delegation_summary",
		`{"seq":12,"from":"2026-09-30T09:00:00+09:00"}`))
	if rest.gotPath != "/api/v1/projects/demo/tickets/12/summary" {
		t.Errorf("path = %s", rest.gotPath)
	}
	if rest.gotQuery.Get("from") != "1790726400000" || rest.gotQuery.Has("to") {
		t.Errorf("クエリ = %v", rest.gotQuery)
	}
}

func TestPostNotePassesInReplyTo(t *testing.T) {
	rest := &fakeREST{status: 201, body: `{"id":"01N","kind":"discussion","created_at":1}`}
	callTool1(t, New(rest, "v0"), toolCallBody("pb_post_note", `{"seq":3,"body_md":"返事","in_reply_to":"01PARENT"}`))
	var body map[string]any
	if err := json.Unmarshal([]byte(rest.gotBody), &body); err != nil {
		t.Fatal(err)
	}
	if body["in_reply_to"] != "01PARENT" {
		t.Errorf("本文 = %v", body)
	}
}

func TestUpdateNotePatchesOnlySentFields(t *testing.T) {
	rest := &fakeREST{body: `{"id":"01C","kind":"caveat","body_md":"長い本文","updated_at":1786237200000}`}
	out := callTool1(t, New(rest, "v0"), toolCallBody("pb_update_note", `{"seq":3,"id":"01C","kind":"caveat"}`))
	if out.IsError {
		t.Fatal(out)
	}
	if rest.gotMethod != "PATCH" || rest.gotPath != "/api/v1/projects/demo/tickets/3/comments/01C" {
		t.Errorf("%s %s", rest.gotMethod, rest.gotPath)
	}
	if rest.gotBody != `{"kind":"caveat"}` {
		t.Errorf("本文 = %s", rest.gotBody)
	}
	// 応答は要点だけ（本文を返さない）
	if strings.Contains(out.Content[0].Text, "長い本文") {
		t.Errorf("応答に本文が載っている: %s", out.Content[0].Text)
	}
}

func TestUpdateNoteRejectsEmptyPatchAndEmptyBody(t *testing.T) {
	for _, args := range []string{`{"seq":3,"id":"01C"}`, `{"seq":3,"id":"01C","body_md":"  "}`, `{"seq":3,"kind":"caveat"}`} {
		rest := &fakeREST{}
		res := decodeRPC(t, callMCP(t, New(rest, "v0"), agentPrincipal(), toolCallBody("pb_update_note", args)))
		if res.Error == nil || res.Error.Code != codeInvalidParams {
			t.Errorf("%s: エラー = %+v, want invalid params", args, res.Error)
		}
		if rest.calls != 0 {
			t.Errorf("%s: REST を叩いている", args)
		}
	}
}

func TestCreateTicketPassesAnchors(t *testing.T) {
	rest := &fakeREST{status: 201, body: `{"id":"01T","seq":5}`}
	callTool1(t, New(rest, "v0"), toolCallBody("pb_create_ticket",
		`{"type":"task","title":"t","no_overlap":true,"start_pinned":false,"due_pinned":true}`))
	var body map[string]any
	if err := json.Unmarshal([]byte(rest.gotBody), &body); err != nil {
		t.Fatal(err)
	}
	if body["no_overlap"] != true || body["start_pinned"] != false || body["due_pinned"] != true {
		t.Errorf("本文 = %v", body)
	}
}

func TestCreateDocPassesPackMode(t *testing.T) {
	rest := &fakeREST{status: 201, body: `{"path":"a"}`}
	callTool1(t, New(rest, "v0"), toolCallBody("pb_create_doc", `{"slug":"a","title":"A","pack_mode":"full"}`))
	if !strings.Contains(rest.gotBody, `"pack_mode":"full"`) {
		t.Errorf("本文 = %s", rest.gotBody)
	}
}

func TestPutDocChangesAttributesWithoutBody(t *testing.T) {
	// 表題と pack_mode だけを変える。本文は送らない（送ると全置換になる）。
	rest := &fakeREST{steps: []fakeStep{{200, `{"version":4}`}, {200, `{"path":"rules","version":5}`}}}
	out := callTool1(t, New(rest, "v0"), toolCallBody("pb_put_doc", `{"path":"rules","title":"規約","pack_mode":"outline"}`))
	if out.IsError {
		t.Fatal(out)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(rest.gotBody), &body); err != nil {
		t.Fatal(err)
	}
	if _, ok := body["body_md"]; ok {
		t.Errorf("本文を送っている: %v", body)
	}
	if body["title"] != "規約" || body["pack_mode"] != "outline" || rest.gotIfMatch == "" {
		t.Errorf("本文 = %v If-Match = %q", body, rest.gotIfMatch)
	}
}

func TestPutDocStillRejectsEmptyBodyAndNoChange(t *testing.T) {
	// 空の本文は憲章を消す。何も変えない呼び出しは「直した」と誤解させる。
	for _, args := range []string{`{"path":"rules","body_md":""}`, `{"path":"rules"}`} {
		rest := &fakeREST{}
		res := decodeRPC(t, callMCP(t, New(rest, "v0"), agentPrincipal(), toolCallBody("pb_put_doc", args)))
		if res.Error == nil || res.Error.Code != codeInvalidParams {
			t.Errorf("%s: エラー = %+v, want invalid params", args, res.Error)
		}
		if rest.calls != 0 {
			t.Errorf("%s: REST を叩いている", args)
		}
	}
}
