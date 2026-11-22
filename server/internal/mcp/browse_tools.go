package mcp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
)

// browseTools はプロジェクトを見渡す read 系の3本（Design.md 8.2。pb-375）。
//
//   - pb_list_activity：活動ログ（ApiDesign.md 9.13.2）。pb_wait はチケット1件の変化を待つ口で、
//     こちらは「プロジェクト全体で最近何が起きたか」を過去へ遡って読む口である
//   - pb_list_sprints：スプリントの一覧（9.12）。pb_list_tasks の sprint に渡す ULID を得るため
//   - pb_get_delegation_summary：自律実行の根の進捗（計画の版・指標・予算。Delegation.md）
func browseTools() []tool {
	page := property{Type: "integer", Description: "ページ番号。既定1", Minimum: intPtr(1)}
	return []tool{
		{
			Name: "pb_list_activity",
			Description: "プロジェクトの活動ログ（チケットの作成・更新・削除・状態遷移）を新しい順に返す。" +
				"「前回から何が変わったか」を把握するために使う。seq を渡すとそのチケットだけに絞る。" +
				"これから先の変化を待つなら pb_wait を使う。project.view が必要。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":    {Type: "integer", Description: "チケット番号。省略するとプロジェクト全体", Minimum: intPtr(1)},
					"action": {Type: "string", Description: "操作の種類で絞る（1つだけ）", Enum: []string{"create", "update", "delete", "transition"}},
					"page":   page,
					"per_page": {Type: "integer", Description: "返す件数。既定20、上限200", Minimum: intPtr(1),
						Maximum: intPtr(perPageMax)},
				},
			},
			call: callListActivity,
		},
		{
			Name: "pb_list_sprints",
			Description: "プロジェクトのスプリント（予定・進行中・終了）を一覧で返す。" +
				"pb_list_tasks / pb_get_planning_data の sprint に渡す ULID はここで得る" +
				"（進行中のものだけなら sprint に active を渡せば足りる）。ticket.view が必要。",
			InputSchema: schema{Type: "object", Properties: map[string]property{}},
			call:        callListSprints,
		},
		{
			Name: "pb_get_delegation_summary",
			Description: "自律実行（委任）の根チケットについて、期間内の進捗をまとめて返す——計画の版と評価の判定、" +
				"指標の値、予算の消化、要約の Markdown。**委任の根でないチケットでは 422 になる。** " +
				"from / to を省くと、前回の定期報告の時点から今まで。ticket.view が必要。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":  {Type: "integer", Description: "委任の根のチケット番号", Minimum: intPtr(1)},
					"from": {Type: "string", Description: "期間の始まり。時差を含む ISO8601。省略すると前回の定期報告の時点"},
					"to":   {Type: "string", Description: "期間の終わり。時差を含む ISO8601。省略すると今"},
				},
				Required: []string{"seq"},
			},
			call: callDelegationSummary,
		},
	}
}

func callListActivity(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in struct {
		Seq     flexInt `json:"seq"`
		Action  string  `json:"action"`
		Page    flexInt `json:"page"`
		PerPage flexInt `json:"per_page"`
	}
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	q := url.Values{}
	if in.Seq.set {
		seq, rpcErr := requireSeq(in.Seq)
		if rpcErr != nil {
			return toolResult{}, rpcErr
		}
		// **entity の書式（ticket:<seq>）は MCP が組む。** エージェントに書式を覚えさせない。
		q.Set("entity", "ticket:"+strconv.FormatInt(seq, 10))
	}
	setIfNotEmpty(q, "action", in.Action)
	if in.Page.set {
		if in.Page.value < 1 {
			return toolResult{}, newError(codeInvalidParams, "page は 1 以上の整数である")
		}
		q.Set("page", strconv.FormatInt(in.Page.value, 10))
	}
	if in.PerPage.set {
		if in.PerPage.value < 1 || in.PerPage.value > perPageMax {
			return toolResult{}, newError(codeInvalidParams, fmt.Sprintf("per_page は 1 以上 %d 以下である", perPageMax))
		}
		q.Set("per_page", strconv.FormatInt(in.PerPage.value, 10))
	}
	res, err := h.getREST(r, projectPath(key)+"/activity", q)
	return passThrough(r, res, err)
}

func callListSprints(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	if rpcErr := requireObjectArgs(args); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	res, err := h.getREST(r, projectPath(key)+"/sprints", nil)
	return passThrough(r, res, err)
}

func callDelegationSummary(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in map[string]json.RawMessage
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	var rawSeq flexInt
	if raw, ok := in["seq"]; ok {
		if err := rawSeq.UnmarshalJSON(raw); err != nil {
			return toolResult{}, newError(codeInvalidParams, "seq は整数である")
		}
	}
	seq, rpcErr := requireSeq(rawSeq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	q := url.Values{}
	for _, k := range []string{"from", "to"} {
		raw, ok := in[k]
		if !ok || string(raw) == "null" {
			continue
		}
		ms, rpcErr := isoArgToMillis(raw, k)
		if rpcErr != nil {
			return toolResult{}, rpcErr
		}
		setIfNotEmpty(q, k, ms)
	}
	res, err := h.getREST(r, ticketPath(key, seq)+"/summary", q)
	return passThrough(r, res, err)
}
