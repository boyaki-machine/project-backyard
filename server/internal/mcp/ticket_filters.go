package mcp

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
)

// チケット一覧の絞り込み（ApiDesign.md 9.2.1）を、pb_list_tasks と pb_get_planning_data が
// 共有する（Design.md 8.5.2 / 8.5.7。pb-375）。
//
// **REST の絞り込みのうち view 以外をすべて開ける。** view は画面のための条件である
// （9.2.6 / 9.2.7 の「MCP には出さない」）。pb_get_planning_data は内部で view=gantt を付ける。
//
// **MCP 層がするのは形の変換だけである**（8.1）。
//   - 日時は ISO8601 で受け、REST のエポックミリ秒へ直す（規約の「MCP では ISO8601 UTC」）。
//     直さずに渡すと、REST が「エポックミリ秒の整数で」と 422 を返す——pb-375 まで
//     pb_get_planning_data の planned_from / planned_to はこの形で必ず落ちていた
//   - assignee の me は所有者へ写す（resolveAssignee）
//   - staged / overdue は REST が true しか受けないので、false は指定なしとして扱う
//
// 値の検証（範囲の向き・列挙値・長さ）は REST に任せる。

// filterKind は引数の型と、REST へ渡すときの変換を表す。
type filterKind int

const (
	filterText     filterKind = iota // 文字列をそのまま渡す
	filterSeqList                    // 整数か、カンマ区切りの文字列
	filterInt                        // 整数
	filterBool                       // true / false をそのまま渡す
	filterTrueOnly                   // true のときだけ渡す（false は指定なし）
	filterInstant                    // ISO8601 をエポックミリ秒へ直す
)

type ticketFilter struct {
	name string
	kind filterKind
	desc string
}

// ticketFilters は 9.2.1 の絞り込み（page / per_page / view を除く）。並びは 9.2.1 の表に揃える。
var ticketFilters = []ticketFilter{
	{"status", filterText, "ワークフローのステータスキー。カンマ区切りで複数指定すると OR"},
	{"status_category", filterText, "todo / in_progress / review / done。カンマ区切りで OR"},
	{"type", filterText, "epic / story / task。カンマ区切りで OR"},
	{"assignee", filterText, "担当者。me で自分（エージェントのトークンでは所有者）、none で未割当、アクターの ULID も渡せる。カンマ区切りで OR"},
	{"priority", filterText, "lowest / low / medium / high / highest。カンマ区切りで OR"},
	{"tag", filterText, "タグの ULID（pb_list_tags）。none で未分類。カンマ区切りで OR"},
	{"sprint", filterText, "スプリントの ULID（pb_list_sprints）。none で未割当、active でいま進行中のスプリント。カンマ区切りで OR"},
	{"open", filterBool, "true で未完了だけ、false で完了だけ"},
	{"retired", filterBool, "true で「棚に戻ったもの」も含める。既定は含めない"},
	{"staged", filterTrueOnly, "true でオンステージの行とその全子孫だけ（エピックを除く）。false は指定なしと同じ"},
	{"due_within", filterText, "7d の形。今日から N 日以内に期限があるもの（期限超過を含む）"},
	{"overdue", filterTrueOnly, "true で期限を過ぎた未完了のもの。false は指定なしと同じ"},
	{"planned_from", filterInstant, "予定期間の下限（含む）。時差を含む ISO8601。予定が少しでも重なるもの"},
	{"planned_to", filterInstant, "予定期間の上限（含まない）。時差を含む ISO8601"},
	{"stale", filterText, "14d の形。その日数より前から更新されていない未完了のもの"},
	{"parent", filterSeqList, "チケット番号（seq）。そのチケットと全子孫に絞る。カンマ区切りで OR"},
	{"q", filterText, "キーワード。空白で区切った語をすべて含むもの（タイトル・本文・コメントの部分一致。大文字小文字を区別しない）。200文字まで"},
	{"search_mode", filterText, "q の探し方。fulltext（既定）/ backlog（番号・タイトル・本文・祖先エピック・タグ名に当て、親を補う。コメントは見ない）"},
	{"seq_from", filterInt, "チケット番号の下限（含む）"},
	{"seq_to", filterInt, "チケット番号の上限（含む）"},
	{"started_since", filterInstant, "実際に着手した日時の下限（含む）。時差を含む ISO8601。未着手は外れる"},
	{"started_before", filterInstant, "実際に着手した日時の上限（含まない）。時差を含む ISO8601"},
	{"closed_since", filterInstant, "完了した日時の下限（含む）。時差を含む ISO8601。未完了は外れる"},
	{"closed_before", filterInstant, "完了した日時の上限（含まない）。時差を含む ISO8601"},
	{"sort", filterText, "並べ替えの項目。sort_key（既定）/ seq / title / status / priority / due_at / created_at / updated_at / closed_at"},
	{"order", filterText, "asc（既定）/ desc"},
}

// ticketFilterProps は ticketFilters を inputSchema の properties へ写す。
func ticketFilterProps() map[string]property {
	props := make(map[string]property, len(ticketFilters))
	for _, f := range ticketFilters {
		p := property{Type: "string", Description: f.desc}
		switch f.kind {
		case filterBool, filterTrueOnly:
			p.Type = "boolean"
		case filterInt:
			p.Type = "integer"
			p.Minimum = intPtr(1)
		}
		props[f.name] = p
	}
	return props
}

// ticketFilterQuery は引数から 9.2.1 のクエリを組み立てる。
//
// in に無い名前は無視する（呼び出し側が自分の引数を別に読む）。
func ticketFilterQuery(r *http.Request, in map[string]json.RawMessage) (url.Values, *rpcError) {
	q := url.Values{}
	for _, f := range ticketFilters {
		raw, ok := in[f.name]
		if !ok || string(raw) == "null" {
			continue
		}
		switch f.kind {
		case filterText:
			var s string
			if err := json.Unmarshal(raw, &s); err != nil {
				return nil, newError(codeInvalidParams, f.name+" は文字列で指定してください")
			}
			if f.name == "assignee" {
				s = resolveAssignee(s, auth.PrincipalFromContext(r.Context()))
			}
			setIfNotEmpty(q, f.name, strings.TrimSpace(s))
		case filterSeqList:
			var v flexString
			if err := v.UnmarshalJSON(raw); err != nil {
				return nil, newError(codeInvalidParams, f.name+" はチケット番号（整数かカンマ区切りの文字列）で指定してください")
			}
			setIfNotEmpty(q, f.name, v.value)
		case filterInt:
			var v flexInt
			if err := v.UnmarshalJSON(raw); err != nil || !v.set {
				return nil, newError(codeInvalidParams, f.name+" は整数で指定してください")
			}
			q.Set(f.name, strconv.FormatInt(v.value, 10))
		case filterBool, filterTrueOnly:
			var b bool
			if err := json.Unmarshal(raw, &b); err != nil {
				return nil, newError(codeInvalidParams, f.name+" は真偽値で指定してください")
			}
			if f.kind == filterBool || b {
				q.Set(f.name, strconv.FormatBool(b))
			}
		case filterInstant:
			ms, rpcErr := isoArgToMillis(raw, f.name)
			if rpcErr != nil {
				return nil, rpcErr
			}
			if ms != "" {
				q.Set(f.name, ms)
			}
		}
	}
	return q, nil
}

// isoArgToMillis は ISO8601 の引数をエポックミリ秒の文字列へ直す。空文字は "" を返す。
func isoArgToMillis(raw json.RawMessage, name string) (string, *rpcError) {
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", newError(codeInvalidParams, name+" は時差を含む ISO8601 の文字列で指定してください（例: 2026-09-30T09:00:00+09:00）")
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return "", nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return "", newError(codeInvalidParams, name+" は時差を含む ISO8601 で指定してください（例: 2026-09-30T09:00:00+09:00）")
	}
	return strconv.FormatInt(t.UnixMilli(), 10), nil
}
