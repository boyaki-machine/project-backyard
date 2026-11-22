package mcp

// PM を支援するツール（Design.md 8.2。pb-384）。
//
// タグの作成・変更、スプリントの作成・変更・開始・終了、当初計画の版の保存。
// **権限は project.edit から切り出した tag.edit / sprint.manage / schedule_baseline.create**
// で、エージェントに足せるのは所有者がそのプロジェクトで持つときだけである
// （ApiDesign.md 4.5.3）。削除は project.edit のままで、MCP に口を置かない。
//
// 中身は REST を叩くだけで、検証と権限の判定は REST が持つ（Design.md 8.4）。

import (
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

func pmTools() []tool {
	id := func(what string) property { return property{Type: "string", Description: what + "の ULID"} }
	sprintSchedule := map[string]property{
		"start_date": {Type: "string", Description: "開始日（終日）。YYYY-MM-DD。プロジェクトの基準タイムゾーンの日付"},
		"end_date":   {Type: "string", Description: "最終日（終日）。YYYY-MM-DD。**最終日そのもの**を渡す（翌日にしない）"},
		"start_at":   {Type: "string", Description: "開始（時刻付き）。時差を含む ISO8601。start_date / end_date と混ぜない"},
		"end_at":     {Type: "string", Description: "終わり（時刻付き）。時差を含む ISO8601。この瞬間を含まない"},
	}
	withSchedule := func(props map[string]property) map[string]property {
		for k, v := range sprintSchedule {
			props[k] = v
		}
		return props
	}
	return []tool{
		{
			Name:        "pb_create_tag",
			Description: "タグを1件作る。名前はプロジェクト内で一意（大文字と小文字は区別する）。作る前に pb_list_tags で似た名前が無いかを確かめること。tag.edit が必要。",
			InputSchema: schema{Type: "object", Properties: map[string]property{
				"name":       {Type: "string", Description: "1〜30文字"},
				"sort_order": {Type: "integer", Description: "並び順。省くと末尾"},
			}, Required: []string{"name"}},
			call: func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
				return callPMWrite(h, r, args, http.MethodPost, projectPath(key)+"/tags", []string{"name", "sort_order"})
			},
		},
		{
			Name:        "pb_update_tag",
			Description: "タグの名前か並び順を変える。渡した項目だけを変える。削除は人が画面で行う。tag.edit が必要。",
			InputSchema: schema{Type: "object", Properties: map[string]property{
				"id":         id("タグ"),
				"name":       {Type: "string", Description: "1〜30文字"},
				"sort_order": {Type: "integer", Description: "並び順"},
			}, Required: []string{"id"}},
			call: func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
				return callPMUpdate(h, r, key, args, "/tags/", []string{"name", "sort_order"}, false)
			},
		},
		{
			Name:        "pb_create_sprint",
			Description: "スプリントを予定（planned）として1件作る。いますぐ始めるなら pb_start_sprint を使う（開始は常に新規作成で、作った予定を開始する口は無い）。sprint.manage が必要。",
			InputSchema: schema{Type: "object", Properties: withSchedule(map[string]property{
				"name": {Type: "string", Description: "1〜50文字"},
				"goal": {Type: "string", Description: "目標"},
			}), Required: []string{"name"}},
			call: func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
				return callSprintWrite(h, r, key, args, http.MethodPost, projectPath(key)+"/sprints")
			},
		},
		{
			Name:        "pb_update_sprint",
			Description: "スプリントの名前・目標・期間を直す。渡した項目だけを変える。状態は変えない（開始・終了は pb_start_sprint / pb_finish_sprint）。削除は人が画面で行う。sprint.manage が必要。",
			InputSchema: schema{Type: "object", Properties: withSchedule(map[string]property{
				"id":   id("スプリント"),
				"name": {Type: "string", Description: "1〜50文字"},
				"goal": {Type: "string", Description: "目標"},
			}), Required: []string{"id"}},
			call: func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
				return callPMUpdate(h, r, key, args, "/sprints/", []string{"name", "goal"}, true)
			},
		},
		{
			Name:        "pb_start_sprint",
			Description: "スプリントを新しく作って始め、オンステージに載っているチケットとその配下を入れる。進行中のスプリントが既にあれば 409。オンステージが空でも始められる。sprint.manage が必要。",
			InputSchema: schema{Type: "object", Properties: withSchedule(map[string]property{
				"name": {Type: "string", Description: "1〜50文字"},
				"goal": {Type: "string", Description: "目標"},
			}), Required: []string{"name"}},
			call: func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
				return callSprintWrite(h, r, key, args, http.MethodPost, projectPath(key)+"/sprints/start")
			},
		},
		{
			Name:        "pb_finish_sprint",
			Description: "進行中のスプリントを終える。完了したオンステージの根を段から降ろし、未完了のものはオンステージに残す（次のスプリントへ入る）。進行中でなければ 409。sprint.manage が必要。",
			InputSchema: schema{Type: "object", Properties: map[string]property{"id": id("スプリント")}, Required: []string{"id"}},
			call: func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
				var in struct {
					ID string `json:"id"`
				}
				if e := decodeArgs(args, &in); e != nil {
					return toolResult{}, e
				}
				if strings.TrimSpace(in.ID) == "" {
					return toolResult{}, newError(codeInvalidParams, "id を指定してください（pb_list_sprints で得る）")
				}
				res, err := h.callREST(r, http.MethodPost, projectPath(key)+"/sprints/"+url.PathEscape(in.ID)+"/finish", nil, nil, nil)
				return passThrough(r, res, err)
			},
		},
		{
			Name:        "pb_create_schedule_baseline",
			Description: "当初計画の版として、いまのタイムライン全体を1つ保存する。版は書き換えられず、あとから実績と重ねて比べる。削除は人が画面で行う。schedule_baseline.create が必要。",
			InputSchema: schema{Type: "object", Properties: map[string]property{
				"label": {Type: "string", Description: "版の名前。1〜100文字。省略可"},
			}},
			call: func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
				return callPMWrite(h, r, args, http.MethodPost, projectPath(key)+"/schedule-baselines", []string{"label"})
			},
		},
	}
}

// pickArgs は allowed の引数だけを本文へ写す。**受けない引数は断る**——黙って捨てると、
// 呼んだ側が変更済みと誤認する。
func pickArgs(in map[string]json.RawMessage, allowed []string, extra ...string) (map[string]json.RawMessage, *rpcError) {
	body := map[string]json.RawMessage{}
	for k, v := range in {
		switch {
		case slices.Contains(allowed, k):
			body[k] = v
		case slices.Contains(extra, k):
		default:
			return nil, newError(codeInvalidParams, "受け付けない引数: "+k)
		}
	}
	return body, nil
}

// callPMWrite は作成（POST）を叩く。
func callPMWrite(h *Handler, r *http.Request, args json.RawMessage, method, path string, allowed []string) (toolResult, *rpcError) {
	var in map[string]json.RawMessage
	if e := decodeArgs(args, &in); e != nil {
		return toolResult{}, e
	}
	body, e := pickArgs(in, allowed)
	if e != nil {
		return toolResult{}, e
	}
	raw, _ := json.Marshal(body)
	res, err := h.callREST(r, method, path, nil, raw, nil)
	return passThrough(r, res, err)
}

// callPMUpdate は id で指す1件を PATCH する。schedule が true なら期間の引数も受ける。
func callPMUpdate(h *Handler, r *http.Request, key string, args json.RawMessage, sub string, allowed []string, schedule bool) (toolResult, *rpcError) {
	var in map[string]json.RawMessage
	if e := decodeArgs(args, &in); e != nil {
		return toolResult{}, e
	}
	var id string
	if err := json.Unmarshal(in["id"], &id); err != nil || strings.TrimSpace(id) == "" {
		return toolResult{}, newError(codeInvalidParams, "id を指定してください")
	}
	extra := []string{"id"}
	if schedule {
		extra = append(extra, "start_date", "end_date", "start_at", "end_at")
	}
	picked, e := pickArgs(in, allowed, extra...)
	if e != nil {
		return toolResult{}, e
	}
	body := map[string]any{}
	for k, v := range picked {
		body[k] = v
	}
	if schedule {
		if e := h.applySprintSchedule(r, key, in, body); e != nil {
			return toolResult{}, e
		}
	}
	// 空の PATCH は何も変えないので、呼んだ側が「直した」と誤解する（pb_update_ticket と同じ）。
	if len(body) == 0 {
		return toolResult{}, newError(codeInvalidParams, "直す項目を1つ以上渡すこと")
	}
	raw, _ := json.Marshal(body)
	res, err := h.callREST(r, http.MethodPatch, projectPath(key)+sub+url.PathEscape(id), nil, raw, nil)
	return passThrough(r, res, err)
}

// callSprintWrite はスプリントの作成・開始を叩く。期間は日付でも受け、基準タイムゾーンで直す。
func callSprintWrite(h *Handler, r *http.Request, key string, args json.RawMessage, method, path string) (toolResult, *rpcError) {
	var in map[string]json.RawMessage
	if e := decodeArgs(args, &in); e != nil {
		return toolResult{}, e
	}
	picked, e := pickArgs(in, []string{"name", "goal"}, "start_date", "end_date", "start_at", "end_at")
	if e != nil {
		return toolResult{}, e
	}
	body := map[string]any{}
	for k, v := range picked {
		body[k] = v
	}
	if e := h.applySprintSchedule(r, key, in, body); e != nil {
		return toolResult{}, e
	}
	raw, _ := json.Marshal(body)
	res, err := h.callREST(r, method, path, nil, raw, nil)
	return passThrough(r, res, err)
}

// applySprintSchedule はスプリントの期間を REST の start_at / end_at / all_day へ写す。
// チケットの予定と同じ規則なので applySchedule を使い、due_at を end_at に読み替える
// （ApiDesign.md 9.12 の「チケットの start_at / due_at / all_day と同じ規則」）。
func (h *Handler) applySprintSchedule(r *http.Request, key string, in map[string]json.RawMessage, body map[string]any) *rpcError {
	str := func(k string) (*string, *rpcError) {
		raw, ok := in[k]
		if !ok {
			return nil, nil
		}
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return nil, newError(codeInvalidParams, k+" は文字列で渡すこと")
		}
		return &s, nil
	}
	var a scheduleArgs
	for _, f := range []struct {
		name string
		dst  **string
	}{{"start_date", &a.StartDate}, {"end_date", &a.DueDate}, {"start_at", &a.StartAt}, {"end_at", &a.DueAt}} {
		v, e := str(f.name)
		if e != nil {
			return e
		}
		*f.dst = v
	}
	tmp := map[string]any{}
	if e := h.applySchedule(r, key, a, tmp); e != nil {
		return e
	}
	for k, v := range tmp {
		if k == "due_at" {
			k = "end_at"
		}
		body[k] = v
	}
	return nil
}
