package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
)

// tool は1件のツール定義（Design.md 8.2 / 8.5）。
//
// **description はエージェントの行動を規定する**（8.6）。日本語で書くのは、
// 憲章・チケット・文書がすべて日本語であり、指示する語彙と読む対象の語彙を
// 揃えるためである。
type tool struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	InputSchema schema `json:"inputSchema"`

	// call は REST を1回叩いて結果を組み立てる。JSON には出さない。
	call func(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) `json:"-"`

	// long は長く走るツール（pb_wait）の処理。call の代わりに持つ。JSON には出さない。
	// **クライアントが切ったことを ctx で知り、progress で進捗の通知を送る**（wait.go）。
	long func(ctx context.Context, h *Handler, r *http.Request, key string, args json.RawMessage, progress progressFunc) (toolResult, *rpcError) `json:"-"`
}

// schema は入力の JSON Schema。**object に限る**（MCP の要求）。
type schema struct {
	Type       string              `json:"type"`
	Properties map[string]property `json:"properties"`
	Required   []string            `json:"required,omitempty"`
}

// property は1つの引数のスキーマ。
//
// **Items / Properties は手順26c で足した。** pb_submit_result の引数
// （Requirements.md 10.6.1 のレポート）が配列とオブジェクトの入れ子を持つため
// である。**ここが表せないと、モデルは中身の形を知らないまま埋めることになる**
// ——description で言葉にするより、スキーマで宣言したほうが取り違えが減る。
//
// **AdditionalProperties を持つ。** pb_get_context の charter_versions が
// 「文書のパス → 版」の対応で、キーを先に列挙できないためである。値の型（整数）を
// ここで宣言しておくと、クライアントが渡す前に検査できる。
type property struct {
	Type                 string              `json:"type"`
	Description          string              `json:"description"`
	Enum                 []string            `json:"enum,omitempty"`
	Minimum              *int                `json:"minimum,omitempty"`
	Maximum              *int                `json:"maximum,omitempty"`
	Items                *property           `json:"items,omitempty"`
	Properties           map[string]property `json:"properties,omitempty"`
	AdditionalProperties *property           `json:"additionalProperties,omitempty"`
	Required             []string            `json:"required,omitempty"`
}

// objectItems は「オブジェクトの配列」を1行で書くための小道具。
func objectItems(desc string, props map[string]property, required ...string) property {
	return property{
		Type:        "array",
		Description: desc,
		Items: &property{
			Type:       "object",
			Properties: props,
			Required:   required,
		},
	}
}

// toolResult は tools/call の result。
//
// **IsError は「呼び出しは届いたが、結果が失敗だった」を表す**（Design.md 8.4）。
// 権限不足や見つからないはここに入り、モデルが読んで利用者へ伝えられる。
type toolResult struct {
	Content []contentBlock `json:"content"`
	IsError bool           `json:"isError,omitempty"`
}

type contentBlock struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

// textResult は成功の結果を1つのテキストブロックにする。
func textResult(text string) toolResult {
	return toolResult{Content: []contentBlock{{Type: "text", Text: text}}}
}

// errorResult は失敗の結果を1つのテキストブロックにする。
func errorResult(text string) toolResult {
	return toolResult{Content: []contentBlock{{Type: "text", Text: text}}, IsError: true}
}

// perPageMax は 9.2.1 と 2.6 が定める一覧の上限。
const perPageMax = 200

// readTools は read 系6件を返す（Design.md 8.2 の read 行から pb_get_context を
// 除いたもの。あれは contextTools で、context_pack.go にある——REST を1本叩くだけの
// 6件と違い、3種類の応答を合成するため）。
//
// **並び順がそのまま tools/list の順になる。** /pb-onboard が呼ぶ順
// （Requirements.md 10.8.5）に並べてある。
func readTools() []tool {
	return []tool{
		{
			Name: "pb_get_project",
			Description: "このプロジェクトの名前・説明・ワークフロー・メンバー・自分の役割を返す。" +
				"参画したときに最初に呼ぶ。リポジトリの所在は settings.repositories にある。",
			InputSchema: schema{Type: "object", Properties: map[string]property{
				"workflow_version": {Type: "integer", Description: "配置手順の先頭にある pb-workflow-version の版番号。1以上の32bit整数。指定すると現在の配布版と、古ければ再取得を促す警告を返す", Minimum: intPtr(1), Maximum: intPtr(2147483647)},
			}},
			call: callGetProject,
		},
		{
			Name: "pb_list_docs",
			Description: "プロジェクト文書（憲章）の目次を返す。文書ごとのパス・表題と、本文の見出し一覧（outline）を含む。" +
				"本文は含まないので、読む章を決めてから pb_get_doc を呼ぶこと。",
			InputSchema: schema{Type: "object", Properties: map[string]property{}},
			call:        callListDocs,
		},
		{
			Name: "pb_get_doc",
			Description: "プロジェクト文書の本文を Markdown で返す。" +
				"section に見出しを渡すとその章だけを返す。" +
				"価値観・規約・学びと知見にあたる文書は全文を読み、判断の記録とそれ以外の文書は目次から必要な章だけを読むこと。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"path": {Type: "string", Description: "文書のパス。pb_list_docs が返す path をそのまま渡す（例: rules、rules/naming）"},
					"section": {Type: "string", Description: "見出しテキスト。outline の section をそのまま渡す。" +
						"省略すると全文を返す。見つからないときは、その文書にある見出しの一覧を添えて失敗する"},
				},
				Required: []string{"path"},
			},
			call: callGetDoc,
		},
		{
			Name: "pb_list_tags",
			Description: "プロジェクトのタグを列挙する。**チケットにタグを付けるには ULID が要る**ので、" +
				"pb_create_ticket / pb_update_ticket の tag_ids を渡す前に引く。" +
				"タグの新規作成はできない——**語彙を決めるのは人である**（プロジェクト設定で追加する）。",
			InputSchema: schema{Type: "object", Properties: map[string]property{}},
			call:        callListTags,
		},
		{
			Name: "pb_list_tasks",
			Description: "チケットの一覧を軽量な形で返す。ボードの状況把握と、自分の担当を知るために使う。" +
				"1件の詳細（本文・完了条件・関連リンク）が要るときは pb_get_task を呼ぶこと。" +
				"「オンステージのチケットに着手して」と頼まれたら、未完了の全件を取らずに staged:true を使う。" +
				"日時の絞り込みは時差を含む ISO8601 で渡す。",
			InputSchema: schema{
				Type:       "object",
				Properties: listTasksProps(),
			},
			call: callListTasks,
		},
		{
			Name: "pb_get_task",
			Description: "チケット1件の契約内容（本文・種別・状態・優先度・完了条件・関連リンク）を返す。" +
				"seq は画面と URL に出るチケット番号である。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "チケット番号（プロジェクト内で一意の連番）", Minimum: intPtr(1)},
				},
				Required: []string{"seq"},
			},
			call: callGetTask,
		},
		{
			Name: "pb_list_comments",
			Description: "チケットの既存コメント（引き継ぎノート・決定事項・注意点を含む）を一覧で返す。" +
				"pb_post_note が書く口、pb_wait が「これから先」の変化を待つ口なのに対し、" +
				"こちらは**過去に書かれたコメントを読む口**である。" +
				"kind で絞ると、decision（決めたこと）や caveat（注意点）だけを拾える。" +
				"本文を含めて返す——pb_list_tasks の軽量化とは目的が異なる。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"kind": {Type: "string", Description: "種類で絞る。カンマ区切りで複数指定するとOR。" +
						"discussion / decision / artifact / caveat / reference / progress。省略すると全種類"},
					"page":     {Type: "integer", Description: "ページ番号。既定1", Minimum: intPtr(1)},
					"per_page": {Type: "integer", Description: "返す件数。既定50、上限200", Minimum: intPtr(1), Maximum: intPtr(perPageMax)},
					"order": {Type: "string", Description: "並び順。既定は古い順（asc）。" +
						"新しいものから読みたいときは desc",
						Enum: []string{"asc", "desc"}},
				},
				Required: []string{"seq"},
			},
			call: callListComments,
		},
	}
}

func intPtr(v int) *int { return &v }

// ── ツール本体 ──────────────────────────────────────────────

func callGetProject(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in struct {
		WorkflowVersion json.RawMessage `json:"workflow_version"`
	}
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	q := url.Values{}
	if len(in.WorkflowVersion) > 0 {
		var version flexInt
		if err := json.Unmarshal(in.WorkflowVersion, &version); err != nil || !version.set || version.value < 1 || version.value > 2147483647 {
			return toolResult{}, newError(codeInvalidParams, "workflow_version は1以上の32bit整数で指定してください")
		}
		q.Set("workflow_version", strconv.FormatInt(version.value, 10))
	}
	res, err := h.getREST(r, projectPath(key), q)
	return passThrough(r, res, err)
}

func callListDocs(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	if rpcErr := requireObjectArgs(args); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	// **目次は常に outline つきで取る**（ApiDesign.md 10.2）。見出しが無いと、
	// エージェントは「どの章を読むか」を決められず全文を読むことになる。
	res, err := h.getREST(r, projectPath(key)+"/docs", url.Values{"outline": {"1"}})
	return passThrough(r, res, err)
}

// docArgs は pb_get_doc の引数。
type docArgs struct {
	Path    string `json:"path"`
	Section string `json:"section"`
}

func callGetDoc(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in docArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	path := strings.Trim(in.Path, "/")
	if path == "" {
		return toolResult{}, newError(codeInvalidParams, "path は必須である")
	}

	q := url.Values{}
	if in.Section != "" {
		q.Set("section", in.Section)
	}
	res, err := h.getREST(r, projectPath(key)+"/docs/"+escapePath(path), q)
	if err != nil {
		return toolResult{}, newError(codeInternalError, err.Error())
	}
	if !res.ok() {
		return failed(r, res), nil
	}

	// **本文だけを返す**（Design.md 8.5）。JSON でくるむと、Markdown が
	// エスケープされて読みにくくなるうえ、本文の大きさに対して器が無駄になる。
	var doc struct {
		BodyMD string `json:"body_md"`
	}
	if err := json.Unmarshal(res.body, &doc); err != nil {
		return toolResult{}, newError(codeInternalError, "文書の応答を解釈できない: "+err.Error())
	}
	return textResult(doc.BodyMD), nil
}

// taskArgs は pb_get_task の引数。
type taskArgs struct {
	Seq flexInt `json:"seq"`
}

func callGetTask(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in taskArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}

	res, err := h.getREST(r, ticketPath(key, seq), nil)
	if err != nil || !res.ok() {
		return passThrough(r, res, err)
	}
	// 終日なら締切日を含む start_date / due_date を添える（8.5.1。pb-217）。
	// 基準タイムゾーンを引くのは終日のときだけ——REST をもう1回叩く。
	if bytes.Contains(res.body, []byte(`"all_day":true`)) {
		loc, rpcErr := h.projectLocation(r, key)
		if rpcErr != nil {
			return toolResult{}, rpcErr
		}
		res.body = withScheduleDates(res.body, loc)
	}
	return passThrough(r, res, nil)
}

// commentsArgs は pb_list_comments の引数（Design.md 8.5.2。pb-259）。
type commentsArgs struct {
	Seq     flexInt `json:"seq"`
	Kind    string  `json:"kind"`
	Page    flexInt `json:"page"`
	PerPage flexInt `json:"per_page"`
	Order   string  `json:"order"`
}

// callListComments はチケットの既存コメントを読む（ApiDesign.md 9.8。pb-259）。
//
// **passThrough で本文ごと返す。** pb_list_tasks の軽量化（lighten）とは逆の
// 目的である——引き継ぎノートを読むのがこのツールの動機であり、本文を
// 落とすと用を成さない。
func callListComments(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in commentsArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}

	q := url.Values{}
	setIfNotEmpty(q, "kind", in.Kind)
	setIfNotEmpty(q, "order", in.Order)
	if in.Page.set {
		if in.Page.value < 1 {
			return toolResult{}, newError(codeInvalidParams, "page は 1 以上の整数である")
		}
		q.Set("page", strconv.FormatInt(in.Page.value, 10))
	}
	if in.PerPage.set {
		if in.PerPage.value < 1 || in.PerPage.value > perPageMax {
			return toolResult{}, newError(codeInvalidParams,
				fmt.Sprintf("per_page は 1 以上 %d 以下である", perPageMax))
		}
		q.Set("per_page", strconv.FormatInt(in.PerPage.value, 10))
	}

	res, err := h.getREST(r, ticketPath(key, seq)+"/comments", q)
	return passThrough(r, res, err)
}

// listTasksProps は pb_list_tasks の引数（Design.md 8.5.2）。
//
// **9.2.1 の絞り込みを view 以外すべて開ける**（ticket_filters.go。pb-375）。それに
// ページ送りを足す。
func listTasksProps() map[string]property {
	props := ticketFilterProps()
	props["page"] = property{Type: "integer", Description: "ページ番号。既定1", Minimum: intPtr(1)}
	props["per_page"] = property{Type: "integer", Description: "返す件数。既定 200、上限 200", Minimum: intPtr(1), Maximum: intPtr(perPageMax)}
	return props
}

func callListTasks(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in map[string]json.RawMessage
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	q, rpcErr := ticketFilterQuery(r, in)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	for _, k := range []string{"page", "per_page"} {
		raw, ok := in[k]
		if !ok || string(raw) == "null" {
			continue
		}
		var v flexInt
		if err := v.UnmarshalJSON(raw); err != nil || !v.set {
			return toolResult{}, newError(codeInvalidParams, k+" は整数である")
		}
		if v.value < 1 || (k == "per_page" && v.value > perPageMax) {
			return toolResult{}, newError(codeInvalidParams,
				fmt.Sprintf("page は 1 以上、per_page は 1 以上 %d 以下である", perPageMax))
		}
		q.Set(k, strconv.FormatInt(v.value, 10))
	}

	res, err := h.getREST(r, projectPath(key)+"/tickets", q)
	if err != nil {
		return toolResult{}, newError(codeInternalError, err.Error())
	}
	if !res.ok() {
		return failed(r, res), nil
	}

	light, err := lighten(res.body, func() *time.Location {
		loc, rpcErr := h.projectLocation(r, key)
		if rpcErr != nil {
			return nil
		}
		return loc
	})
	if err != nil {
		return toolResult{}, newError(codeInternalError, "一覧の応答を解釈できない: "+err.Error())
	}
	return textResult(string(light)), nil
}

// resolveAssignee は me を実際のアクターへ写す（Design.md 8.5）。
//
// **エージェントのアクターに担当は付かない**（担当を持つのは人である）。
// me を文字どおり REST へ渡すと、/pb-onboard の「自分の担当を知る」が必ず
// 0件になる。6.5 の委譲が権限の根拠を所有者に置くのと同じ理由で、担当の
// 視点も所有者に置く。**人のトークンでは AuthzActorID が自分自身を返す**ので、
// 種別で分岐しない。
//
// カンマ区切りの複数指定（9.2.1）を保つため、要素ごとに写す。
func resolveAssignee(value string, p *auth.Principal) string {
	if value == "" || p == nil {
		return value
	}
	parts := strings.Split(value, ",")
	for i, v := range parts {
		if strings.TrimSpace(v) == "me" {
			parts[i] = p.AuthzActorID()
		}
	}
	return strings.Join(parts, ",")
}

// lightItem は pb_list_tasks が残す11項目（Design.md 8.5）。
//
// **すべて json.RawMessage で持つ。** 値の型を写すと、null を取りうる欄
// （priority / assignee / due_date …）ごとにポインタの判断が要り、REST 側が
// 欄を増やしたときに型の食い違いで落ちる。ここが行うのは選別だけである。
type lightItem struct {
	Seq      json.RawMessage `json:"seq"`
	Type     json.RawMessage `json:"type"`
	Title    json.RawMessage `json:"title"`
	Status   json.RawMessage `json:"status"`
	Priority json.RawMessage `json:"priority"`
	Assignee json.RawMessage `json:"assignee"`
	// WorkingAgent は「誰が実際に処理しているか」（手順26b で11項目目にした）。
	//
	// **一覧に残すのは、排他が無いためである。** 同じ所有者の別のエージェントが
	// 既に触ったチケットを、それと知らずにもう一度進めることが起こりうる
	// （ApiDesign.md 9.6 は上書きを許す）。/pb-onboard の
	// pb_list_tasks(assignee=me) でこれが見えていれば、モデルが気づける。
	WorkingAgent json.RawMessage `json:"working_agent"`
	ParentSeq    json.RawMessage `json:"parent_seq"`
	StagedAt     json.RawMessage `json:"staged_at"`
	// DueAt は期限（半開区間の終わり。pb-217）。終日なら DueDate に締切日を添える——
	// due_at だけを見ると締切が1日後に読める（Design.md 8.5.1）。
	DueAt     json.RawMessage `json:"due_at"`
	AllDay    json.RawMessage `json:"all_day,omitempty"`
	DueDate   string          `json:"due_date,omitempty"`
	UpdatedAt json.RawMessage `json:"updated_at"`
}

// lightList は軽量化した一覧。ページングの4項目は 2.6 のまま残す。
type lightList struct {
	Items      []lightItem     `json:"items"`
	Page       json.RawMessage `json:"page,omitempty"`
	PerPage    json.RawMessage `json:"per_page,omitempty"`
	Total      json.RawMessage `json:"total,omitempty"`
	TotalPages json.RawMessage `json:"total_pages,omitempty"`
}

// lighten は 9.2.2 の応答から11項目だけを抜き出す（Design.md 8.5）。
//
// **落とした項目が要るときは pb_get_task が全部を返す。** ボードの状況把握に
// 要らない項目を、件数ぶん掛け算しないための選別である。
//
// loc は終日の締切日を出すための基準タイムゾーンを返す。**終日の期限を持つ行が
// あるときだけ呼ぶ**（REST をもう1回叩くため）。nil を返したら締切日は添えない。
func lighten(body []byte, loc func() *time.Location) ([]byte, error) {
	var in struct {
		Items      []lightItem     `json:"items"`
		Page       json.RawMessage `json:"page"`
		PerPage    json.RawMessage `json:"per_page"`
		Total      json.RawMessage `json:"total"`
		TotalPages json.RawMessage `json:"total_pages"`
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, err
	}
	out := lightList{
		Items:      in.Items,
		Page:       in.Page,
		PerPage:    in.PerPage,
		Total:      in.Total,
		TotalPages: in.TotalPages,
	}
	if out.Items == nil {
		out.Items = []lightItem{}
	}
	var l *time.Location
	for i := range out.Items {
		it := &out.Items[i]
		allDay := string(it.AllDay) == "true"
		// **all_day は出さない**——11項目に数えず、終日なら due_date で表す（8.5）。
		it.AllDay = nil
		if !allDay || len(it.DueAt) == 0 || string(it.DueAt) == "null" {
			continue
		}
		if l == nil {
			if l = loc(); l == nil {
				break
			}
		}
		var due string
		if json.Unmarshal(it.DueAt, &due) == nil {
			_, it.DueDate = scheduleDates(map[string]any{"all_day": true, "due_at": due}, l)
		}
	}
	return json.Marshal(out)
}

// pickFields は REST の応答から keys の項目だけを、keys の順に残す（Design.md 8.5.1 / 8.5.3）。
//
// **書いた直後の応答に、チケットの本文や送った本文をもう一度載せない**。
// エージェントは本文を手元に持っているか、pb_get_task で読める。lighten と同じく
// **選別だけを行い**、値は REST の JSON を写す。
//
// **応答に無い項目は出さない。** null を作ると、REST 側が項目を落としたときに
// MCP 層が値をでっち上げることになる。
func pickFields(body []byte, keys ...string) ([]byte, error) {
	var in map[string]json.RawMessage
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, err
	}
	var b bytes.Buffer
	b.WriteByte('{')
	n := 0
	for _, k := range keys {
		v, ok := in[k]
		if !ok {
			continue
		}
		if n > 0 {
			b.WriteByte(',')
		}
		name, _ := json.Marshal(k)
		b.Write(name)
		b.WriteByte(':')
		if err := json.Compact(&b, v); err != nil {
			return nil, err
		}
		n++
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

// 書き込み系の応答に残す項目（Design.md 8.5.1）。
//
// **書いた内容を応答で返さない。** 本文は送った本人の手元にあり、要るなら
// pb_get_task / pb_get_doc で読める。残すのは、続けて使う値と、書けたことを
// 確かめる値だけである。pb_put_dod（足した項目の id が次の update / delete に要る）と
// pb_add_reference（短い1件）は揃えていない。
var (
	createTicketResultFields = []string{"id", "seq", "status", "version", "parent_seq"}
	updateTicketResultFields = []string{"seq", "status", "version", "updated_at"}
	putDocResultFields       = []string{"path", "version", "updated_at"}
	postNoteResultFields     = []string{"id", "kind", "created_at"}
)

// ── 共通の組み立て ──────────────────────────────────────────

// projectPath は /projects/<key> を組み立てる。
//
// **キーは必ずエスケープする。** URL から取った値がそのまま REST のパスへ入る
// ので、組み立てを各ツールに散らすと1か所だけ素通しになりうる。
func projectPath(key string) string {
	return "/projects/" + url.PathEscape(key)
}

// ticketPath は /projects/<key>/tickets/<seq> を組み立てる。
func ticketPath(key string, seq int64) string {
	return projectPath(key) + "/tickets/" + strconv.FormatInt(seq, 10)
}

// requireSeq は seq を検証して値を返す。
//
// **同じ検証を8つのツールが書いていた。** 文言もここ1か所にしておかないと、
// 直したときに片方だけ古い言い方で残る。
func requireSeq(seq flexInt) (int64, *rpcError) {
	if !seq.set || seq.value < 1 {
		return 0, newError(codeInvalidParams, "seq は 1 以上の整数である")
	}
	return seq.value, nil
}

// readVersion は If-Match に載せる版を、書き込む先と同じ REST から読む（8.5.1）。
//
// **pb_update_ticket と pb_put_doc が同じ形で使う。** どちらもエージェントが
// version を持てないので（pb_get_doc は本文しか返さない）、MCP 層が GET で取る。
//
// 戻り値は3つある。**2つ目が非 nil なら、それをそのままツールの結果として返すこと**
// ——403 / 404 は「呼び出しの結果」であって、プロトコルの誤りではない（8.4）。
// what は誤りの文に入れる語（「チケット」「文書」）。
func (h *Handler) readVersion(r *http.Request, path, what string) (int64, *toolResult, *rpcError) {
	cur, err := h.getREST(r, path, nil)
	if err != nil {
		return 0, nil, newError(codeInternalError, err.Error())
	}
	if !cur.ok() {
		res := failed(r, cur)
		return 0, &res, nil
	}
	var body struct {
		Version int64 `json:"version"`
	}
	if err := json.Unmarshal(cur.body, &body); err != nil {
		return 0, nil, newError(codeInternalError, what+"の応答を解釈できない: "+err.Error())
	}
	if body.Version < 1 {
		return 0, nil, newError(codeInternalError, what+"の応答に version が無い")
	}
	return body.Version, nil, nil
}

// ifMatch は版を entity-tag の形のヘッダにする（2.8 / 5.5 の例と同じ形）。
func ifMatch(version int64) http.Header {
	return http.Header{"If-Match": []string{`"` + strconv.FormatInt(version, 10) + `"`}}
}

// passThrough は REST の応答をそのままテキストにする（Design.md 8.5）。
func passThrough(r *http.Request, res restResult, err error) (toolResult, *rpcError) {
	if err != nil {
		return toolResult{}, newError(codeInternalError, err.Error())
	}
	if !res.ok() {
		return failed(r, res), nil
	}
	return textResult(string(res.body)), nil
}

// passThroughFields は成功した応答から keys の項目だけを返す（Design.md 8.5.1 / 8.5.3）。
//
// **失敗は passThrough と同じく本文ごと返す。** 理由の文（message）と、次の一手を
// 選ぶための情報が落ちないようにするためである。
func passThroughFields(r *http.Request, res restResult, err error, keys ...string) (toolResult, *rpcError) {
	if err != nil {
		return toolResult{}, newError(codeInternalError, err.Error())
	}
	if !res.ok() {
		return failed(r, res), nil
	}
	out, err := pickFields(res.body, keys...)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "応答を解釈できない: "+err.Error())
	}
	return textResult(string(out)), nil
}

// failed は REST の 4xx / 5xx を isError のツール結果にする（Design.md 8.4）。
//
// **本文をそのまま添える。** 2.5 のエラー本体には code と message のほか、
// 章が見つからないときの available_sections（10.3）のように**次の一手を選ぶ
// ための情報**が入る。要約すると、それが落ちる。
func failed(r *http.Request, res restResult) toolResult {
	var body struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	head := fmt.Sprintf("PB が要求を拒んだ（HTTP %d）", res.status)
	if err := json.Unmarshal(res.body, &body); err == nil && body.Error.Code != "" {
		head = fmt.Sprintf("PB が要求を拒んだ（HTTP %d %s）: %s",
			res.status, body.Error.Code, body.Error.Message)
	}
	if res.status == http.StatusForbidden {
		head += tokenScopeHint(auth.PrincipalFromContext(r.Context()), body.Error.Message)
	}
	return errorResult(head + "\n" + string(res.body))
}

// setIfNotEmpty は空でない値だけをクエリに載せる。
func setIfNotEmpty(q url.Values, name, value string) {
	if value != "" {
		q.Set(name, value)
	}
}

// escapePath はワイルドカードのパスを、区切りを残したまま安全にする。
func escapePath(path string) string {
	segs := strings.Split(path, "/")
	for i, s := range segs {
		segs[i] = url.PathEscape(s)
	}
	return strings.Join(segs, "/")
}

// decodeArgs は arguments を構造体へ入れる。
//
// **引数が無い呼び出しを許す。** MCP のクライアントは引数を持たないツールで
// arguments 自体を省くことがある。
func decodeArgs(args json.RawMessage, dst any) *rpcError {
	if len(args) == 0 || string(args) == "null" {
		return nil
	}
	if err := json.Unmarshal(args, dst); err != nil {
		return newError(codeInvalidParams, "arguments を解釈できない: "+err.Error())
	}
	return nil
}

// requireObjectArgs は引数を取らないツールのための検証。
//
// **見るのは形（オブジェクトであること）だけである。** 知らない欄は黙って
// 捨てる——弾くと、気を利かせて余分な欄を付けたクライアントが1つも呼べなくなる。
//
// **名前で「知らない引数を拒む」と読めてはいけない。** 拒まないのが仕様であり、
// 以前の名前（rejectUnknownArgs）は中身と反対のことを言っていた。
func requireObjectArgs(args json.RawMessage) *rpcError {
	if len(args) == 0 || string(args) == "null" {
		return nil
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(args, &m); err != nil {
		return newError(codeInvalidParams, "arguments はオブジェクトで渡すこと")
	}
	return nil
}

// flexInt は数値と数字の文字列のどちらでも受ける整数。
//
// **モデルは型を取り違える。** seq を "31" と書いてくる呼び出しを
// -32602 で突き返すより、受けて通したほうが往復が減る。値の妥当性
// （範囲・存在）は REST 層が判定する。
type flexInt struct {
	value int64
	set   bool
}

func (f *flexInt) UnmarshalJSON(b []byte) error {
	s := string(b)
	if s == "null" {
		return nil
	}
	if len(s) >= 2 && s[0] == '"' {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return err
		}
		s = strings.TrimSpace(str)
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return fmt.Errorf("整数として読めない: %s", string(b))
	}
	f.value, f.set = v, true
	return nil
}

// flexString は文字列と数値のどちらでも受ける文字列（parent の "12,30" 用）。
type flexString struct {
	value string
}

func (f *flexString) UnmarshalJSON(b []byte) error {
	s := string(b)
	if s == "null" {
		return nil
	}
	if len(s) >= 2 && s[0] == '"' {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return err
		}
		f.value = strings.TrimSpace(str)
		return nil
	}
	f.value = strings.TrimSpace(s)
	return nil
}

// ── write 系（手順26a。Design.md 8.5.1）─────────────────────

// writeTools は write 系6件を返す（Design.md 8.2）。
//
// **並び順は 10.7.1 の開発フローに合わせてある**——議論の結果を起票し
// （pb_create_ticket）、実装中に分かったことを書き（pb_post_note）、作業の跡を
// 積み（pb_add_reference）、指示があれば憲章へ反映する（pb_put_doc）。
// tools/list はこの順で出る。
//
// **pb_claim_task / pb_release_task は 26b、pb_submit_result は 26c**
// （Design.md 8.2）。
func writeTools() []tool {
	return []tool{
		{
			Name: "pb_create_ticket",
			Description: "チケットを1件起票する。議論の結果として「これは別の作業だ」と決まったものを、" +
				"その場で PB に残すために使う。作ったチケットは必ずバックログに入り、" +
				"担当も状態も後から人が決められる。**勝手に着手しないこと。**" +
				"応答は要点（id / seq / status / version / parent_seq）だけで、送った本文は含まない。" +
				"本文が要るなら pb_get_task で読む。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"type":    {Type: "string", Description: "チケットの種別", Enum: []string{"epic", "story", "task"}},
					"title":   {Type: "string", Description: "1〜200文字。何をするかが1行で分かる文にする"},
					"body_md": {Type: "string", Description: "本文（Markdown）。背景・やること・完了の見分け方を書く"},
					"priority": {Type: "string", Description: "優先度。省略すると未設定",
						Enum: []string{"lowest", "low", "medium", "high", "highest"}},
					"parent_seq": {Type: "integer", Description: "親チケットの番号（seq）。省略するとトップレベル", Minimum: intPtr(1)},
					"assignee_id": {Type: "string", Description: "担当者。指定は承認済みmainの木内のみ。me で自分（エージェントのトークンでは所有者）、" +
						"アクターの ULID も渡せる。省略すると未割当。**当該プロジェクトのメンバーであること**"},
					"tag_ids": {Type: "array", Description: "タグの ULID の配列。**pb_list_tags で列挙できる。** " +
						"すべて当該プロジェクトのタグであること",
						Items: &property{Type: "string"}},
					"estimate_point": {Type: "number", Description: "見積もり（ポイント）。0以上"},
					"estimate_hours": {Type: "number", Description: "見積もり（時間）。0以上"},
					"start_date":     {Type: "string", Description: "開始日（終日）。YYYY-MM-DD。プロジェクトの基準タイムゾーンの日付"},
					"due_date":       {Type: "string", Description: "期限（終日）。YYYY-MM-DD。**締切日そのもの**を渡す（翌日にしない）。start_date があるとき start_date 以降"},
					"start_at":       {Type: "string", Description: "開始（時刻付き）。時差を含む ISO8601（例: 2026-09-30T09:00:00+09:00）。start_date / due_date と混ぜない"},
					"due_at":         {Type: "string", Description: "期限（時刻付き）。時差を含む ISO8601。この瞬間を含まない（その時刻に終わる）"},
					"no_overlap": {Type: "boolean", Description: "true で時間重複チェックの列に入れる（同じ担当の他の予定と重ならないよう、" +
						"連鎖のずらしが後ろへ送る）。既定 false。後から変えるには pb_update_ticket（ticket.plan.edit が必要）"},
					"start_pinned": {Type: "boolean", Description: "true で開始をアンカーにする（連鎖のずらしで動かさない）。既定 false。後から変えるのは no_overlap と同じ"},
					"due_pinned":   {Type: "boolean", Description: "true で期限をアンカーにする（連鎖のずらしで動かさない）。既定 false。後から変えるのは no_overlap と同じ"},
				},
				Required: []string{"type", "title"},
			},
			call: callCreateTicket,
		},
		{
			Name: "pb_update_ticket",
			Description: "チケットの記述を直す。**送った項目だけを更新する。** " +
				"仕様の矛盾や書き漏れに気づいたとき、その場で直すために使う——" +
				"直せないまま人に渡すと、誤った記述がチケットに残り続ける。" +
				"**開けていない項目がある**——種別（type）の切り替え、実行モード・readiness・" +
				"スコープ境界・実行者・実績時間・スプリントは、いずれも人が決めるものである。" +
				"時間重複チェックとアンカー（no_overlap / start_pinned / due_pinned）は ticket.plan.edit を持つエージェントだけが変えられる。" +
				"実績ポイントと算出式の版は、PM が追加権限を付けたエージェントだけが更新できる。" +
				"応答は要点（seq / status / version / updated_at）だけで、本文は含まない。本文が要るなら pb_get_task で読む。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":     {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"title":   {Type: "string", Description: "1〜200文字"},
					"body_md": {Type: "string", Description: "本文（Markdown）。**全置換である**"},
					"priority": {Type: "string", Description: "優先度",
						Enum: []string{"lowest", "low", "medium", "high", "highest"}},
					"parent_seq":  {Type: "integer", Description: "親チケットの番号（seq）", Minimum: intPtr(1)},
					"assignee_id": {Type: "string", Description: "担当者。変更は承認済みmainの木内のみ。me は所有者、アクターの ULID も渡せる"},
					"tag_ids": {Type: "array", Description: "タグの ULID の配列。**丸ごと置き換える**（空配列で全部外す）。" +
						"pb_list_tags で列挙できる",
						Items: &property{Type: "string"}},
					"estimate_point":       {Type: "number", Description: "見積もり（ポイント）。0以上"},
					"estimate_hours":       {Type: "number", Description: "見積もり（時間）。0以上"},
					"actual_point":         {Type: "number", Description: "実績（ポイント）。0以上。actual_point_version と一緒に指定"},
					"actual_point_version": {Type: "string", Description: "算出式の版。例: actual-v0。actual_point と一緒に指定"},
					"start_date":           {Type: "string", Description: "開始日（終日）。YYYY-MM-DD。空文字で外す"},
					"due_date":             {Type: "string", Description: "期限（終日）。YYYY-MM-DD。**締切日そのもの**。空文字で外す"},
					"start_at":             {Type: "string", Description: "開始（時刻付き）。時差を含む ISO8601。start_date / due_date と混ぜない。空文字で外す"},
					"due_at":               {Type: "string", Description: "期限（時刻付き）。時差を含む ISO8601。空文字で外す"},
					// 時間重複チェックとアンカー（ApiDesign.md 9.5.2。pb-384）。ticket.plan.edit で開ける。
					"no_overlap":   {Type: "boolean", Description: "true で時間重複チェックの列に入れる。ticket.plan.edit が必要"},
					"start_pinned": {Type: "boolean", Description: "true で開始をアンカーにする（連鎖のずらしで動かさない）。ticket.plan.edit が必要"},
					"due_pinned":   {Type: "boolean", Description: "true で期限をアンカーにする（連鎖のずらしで動かさない）。ticket.plan.edit が必要"},
				},
				Required: []string{"seq"},
			},
			call: callUpdateTicket,
		},
		{
			Name: "pb_put_dod",
			Description: "チケットの完了条件（DoD）を整える。**いまある一覧に対する追加・編集・削除を、" +
				"まとめて1回で送る**（全置換ではないので、触っていない条件はそのまま残る）。" +
				"**チェック（is_satisfied）は付け外しできない**——完了の判定は人が行う。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"add": objectItems("足す完了条件", map[string]property{
						"body":       {Type: "string", Description: "完了条件の文。1文字以上"},
						"sort_order": {Type: "integer", Description: "並び順。省略すると末尾"},
					}, "body"),
					"update": objectItems("直す完了条件。**pb_get_task の dod[].id を渡す**", map[string]property{
						"id":         {Type: "string", Description: "完了条件の id（ULID）"},
						"body":       {Type: "string", Description: "直した文"},
						"sort_order": {Type: "integer", Description: "並び順"},
					}, "id"),
					"delete": {Type: "array", Description: "消す完了条件の id の配列",
						Items: &property{Type: "string"}},
				},
				Required: []string{"seq"},
			},
			call: callPutDoD,
		},
		{
			Name: "pb_post_note",
			Description: "チケットにコメントを1件書く。途中経過・判明した事実・試して駄目だったことを、" +
				"次に同じ場所を触る人が読める形で残すために使う。" +
				"kind で種類を選ぶと、あとから決定や注意点だけを拾える。" +
				"応答は要点（id / kind / created_at）だけで、書いた本文は含まない。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":     {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"body_md": {Type: "string", Description: "本文（Markdown）。1文字以上"},
					"kind": {Type: "string", Description: "種類。既定は discussion。" +
						"decision=決めたこと、caveat=次の人が踏む落とし穴、artifact=成果物の所在、" +
						"reference=参照先、progress=途中経過",
						Enum: []string{"discussion", "decision", "artifact", "caveat", "reference", "progress"}},
					"in_reply_to": {Type: "string", Description: "返信先のコメントの id（pb_list_comments の items[].id）。" +
						"同じチケットの、削除されていないコメントであること。省略するとスレッドの先頭になる。後から付け替えられない"},
				},
				Required: []string{"seq", "body_md"},
			},
			call: callPostNote,
		},
		{
			Name: "pb_update_note",
			Description: "自分が書いたコメントの本文か種類を直す。誤記や、種類（kind）の付け間違いを直すために使う。" +
				"**直せるのは自分が書いたものだけ**（所有者や他の参加者のコメントは 403）。返信先は変えられない。" +
				"直した前後は変更履歴に残る。comment.edit_own が必要。応答は要点（id / kind / updated_at）だけ。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":     {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"id":      {Type: "string", Description: "直すコメントの id（pb_post_note の応答か pb_list_comments の items[].id）"},
					"body_md": {Type: "string", Description: "直した本文（Markdown）。**全置換である**。省略すると今のまま"},
					"kind": {Type: "string", Description: "直した種類。省略すると今のまま",
						Enum: []string{"discussion", "decision", "artifact", "caveat", "reference", "progress"}},
				},
				Required: []string{"seq", "id"},
			},
			call: callUpdateNote,
		},
		{
			Name: "pb_add_reference",
			Description: "チケットに、作業の跡（リポジトリ・ブランチ・コミット）を1件積む。" +
				"「このブランチで始めた」「このコミットを積んだ」を、次に同じ場所を触る人が" +
				"辿れる形で残すために使う。積んだ行のコミットIDなどは pb_update_reference で直せる。" +
				"消す口は無く、誤って積んだものは人が画面から始末する。仕様書などの URL を指すときは kind に doc を渡す。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"repository": {Type: "string", Description: "リポジトリを識別する文字列。" +
						"**kind=code のとき必須。** プロジェクト設定に登録が無い名前でも受け付ける"},
					"branch":     {Type: "string", Description: "ブランチ名。255文字まで"},
					"commit_sha": {Type: "string", Description: "コミットID。64文字まで。git rev-parse --short の短縮形でよい"},
					"url": {Type: "string", Description: "URL。コミットへのリンクなど。**kind=doc のとき必須。** " +
						"1000文字まで"},
					"label": {Type: "string", Description: "この参照が何かを1行で。200文字まで"},
					"note":  {Type: "string", Description: "補足。500文字まで"},
					"kind": {Type: "string", Description: "種類。既定は code。" +
						"code=リポジトリ・ブランチ・コミット、doc=仕様書などのURL",
						Enum: []string{"code", "doc"}},
				},
				Required: []string{"seq"},
			},
			call: callAddReference,
		},
		{
			Name: "pb_update_reference",
			Description: "チケットに積んだ作業の跡（kind=code）のリポジトリ・ブランチ・コミットIDを直す。" +
				"rebase や amend でコミットIDが変わったとき、積み間違えたときに使う。" +
				"id は pb_get_task の references[].id を渡す。**渡した欄だけを変え**、空文字を渡すとその欄を空にする" +
				"（repository は空にできない）。**変更前と変更後はチケットの変更履歴に残る。** " +
				"削除の口は無い——誤って積んだ行は人が画面から始末する。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":        {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"id":         {Type: "string", Description: "直す参照の ID（pb_get_task の references[].id）"},
					"repository": {Type: "string", Description: "リポジトリを識別する文字列。200文字まで"},
					"branch":     {Type: "string", Description: "ブランチ名。255文字まで"},
					"commit_sha": {Type: "string", Description: "コミットID。64文字まで。git rev-parse --short の短縮形でよい"},
				},
				Required: []string{"seq", "id"},
			},
			call: callUpdateReference,
		},
		{
			Name: "pb_submit_plan",
			Description: "自律実行（Delegated）の main が、委任の根に対して計画の版を提出する" +
				"（Delegation.md 6章）。**呼び出し元がその委任の main でなければ拒まれる。** " +
				"PB が前の承認済み版と比べて変更の段階（minor/structural/scope）を測り、" +
				"自己申告（declared_class）と比べて厳しい方を採る。軽微ならその場で反映される。" +
				"構造の変更は評価エージェントの合格を待ち、範囲の変更は委任を計画中へ戻して" +
				"PM の事前承認を待つ。応答で measured_class と status を確認すること。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":      {Type: "integer", Description: "委任の根となるチケットの番号（seq）", Minimum: intPtr(1)},
					"skeleton": {Type: "object", Description: "骨格：根の直下の枝・予算配分・チェックポイント（Delegation.md 6.2）。形は固定されていない"},
					"scope": {Type: "object", Description: "この版が前提とする委任範囲。省略すると委任のいまの範囲をそのまま使う。" +
						"範囲を変えるときだけ指定する"},
					"body_md":   {Type: "string", Description: "計画の説明"},
					"reason_md": {Type: "string", Description: "前の版から変えた理由"},
					"declared_class": {Type: "string", Description: "この変更が軽微／構造／範囲のどれに当たるかの自己申告。" +
						"省略すると minor 扱いになる（PB の判定のほうが厳しければそちらが採られる）",
						Enum: []string{"minor", "structural", "scope"}},
				},
				Required: []string{"seq", "skeleton", "body_md", "reason_md"},
			},
			call: callSubmitPlan,
		},
		{
			Name: "pb_submit_evaluation",
			Description: "自律実行（Delegated）の評価エージェントが、計画の版または根の完了レポートを評価する" +
				"（Delegation.md 7章）。**呼び出し元がその委任の評価エージェントでなければ拒まれる。** " +
				"target_kind=plan のときは plan_version も指定する。**target_kind=deliverable のときは、評価した完了レポートの ID を " +
				"agent_report_id に渡す**（パックの「最新の完了レポート」）。評価待ちの間も main は出し直せるので、最新でなければ " +
				"409（stale_report）で拒まれる。そのときは新しい報告を読み直して評価する。findings には少なくとも " +
				"purpose_and_dod（目的・完了条件）と values（価値観・世界観）の2観点を、それぞれ " +
				"{aspect, verdict, note_md} で入れる。verdict=fail のときは、不合格にした観点の " +
				"note_md に指摘を必ず書く。unable のときは、PB が確認待ち（evaluation_unable）を自動で立てる。" +
				"同じ対象への不合格が往復の上限に達すると、PB が委任を一時停止し確認待ち（budget_exceeded）を立てる。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "委任の根となるチケットの番号（seq）", Minimum: intPtr(1)},
					"target_kind": {Type: "string", Description: "評価の対象。plan=計画の版、deliverable=根の最新の完了レポート",
						Enum: []string{"plan", "deliverable"}},
					"agent_report_id": {Type: "string", Description: "target_kind=deliverable のとき、評価した完了レポートの ID（パックの「最新の完了レポート」）。" +
						"最新でなければ 409。省くと最新を指すが、取り違えを防ぐため必ず渡す"},
					"plan_version": {Type: "integer", Description: "target_kind=plan のとき必須。評価する計画の版番号", Minimum: intPtr(1)},
					"verdict":      {Type: "string", Description: "合否", Enum: []string{"pass", "fail", "unable"}},
					"findings": objectItems("観点ごとの判定の配列。aspect は少なくとも purpose_and_dod と values を含む",
						map[string]property{
							"aspect":  {Type: "string", Description: "評価の観点。少なくとも purpose_and_dod と values を含む"},
							"verdict": {Type: "string", Description: "この観点の判定。判断不能は全体の verdict=unable とし、理由を note_md に書く", Enum: []string{"pass", "fail"}},
							"note_md": {Type: "string", Description: "判定の根拠。不合格の場合は何が足りないかと、どうなれば合格かを書く"},
						}, "aspect", "verdict", "note_md"),
					"class_check": {Type: "string", Description: "target_kind=plan で構造の変更を評価したときの、分類の妥当性の判定。" +
						"agree=main の申告どおり、stricter=もっと厳しい段階、looser=もっと緩い段階",
						Enum: []string{"agree", "stricter", "looser"}},
					"tokens_used": {Type: "integer", Description: "この評価に使ったトークン数"},
				},
				Required: []string{"seq", "target_kind", "verdict", "findings"},
			},
			call: callSubmitEvaluation,
		},
		{
			Name: "pb_raise_confirmation",
			Description: "自律実行（Delegated）の main が、人への確認待ちを立てる" +
				"（Delegation.md 8章）。**呼び出し元がその委任の main でなければ拒まれる。** " +
				"立てられる理由は scope_change（範囲の外への変更）・irreversible_external（マージ・push・" +
				"デプロイ・外部送信・削除）・charter_change（憲章の変更）・sensitive_area（機微な領域への接触）・" +
				"hearing（計画中の目的・ゴール・制約の掘り下げ）の5つ。" +
				"evaluation_unable・budget_exceeded・checkpoint は PB 自身が別の経路で立てるため、ここでは指定できない。" +
				"hearing 以外が開いているあいだ、委任の木への main・評価の書き込みは止まる（答えるのは PM）。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "委任の根となるチケットの番号（seq）", Minimum: intPtr(1)},
					"reason": {Type: "string", Description: "確認待ちを立てる理由（8.1の条件キー）",
						Enum: []string{"scope_change", "irreversible_external", "charter_change", "sensitive_area", "hearing"}},
					"question_md": {Type: "string", Description: "PM への問い（Markdown）"},
					"options":     {Type: "array", Description: "選択肢と推奨（任意）。規約の「止まるときは選択肢と推奨を出す」と同じ形"},
				},
				Required: []string{"seq", "reason", "question_md"},
			},
			call: callRaiseConfirmation,
		},
		{
			Name: "pb_update_handoff",
			Description: "自律実行（Delegated）の main が、引き継ぎノートを更新する" +
				"（Delegation.md 9.3・11章）。**呼び出し元がその委任の main でなければ拒まれる。** " +
				"ノートは追記のみで、最新の1件が現在の内容になる。11.1 の7項目" +
				"（目的と現在の計画の版、決めたこと、未決事項、進行中の作業、次の一手、予算の消費、直近の評価）を " +
				"body に自由な形で入れる。trigger は11.2の更新の区切り（計画の版・評価・完了レポート・" +
				"確認待ちを立てる前・セッションを終える前）のいずれか。" +
				"応答の next_move は、PB が役割と段階から判定した推奨であり、main 自身の判断を縛らない。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":  {Type: "integer", Description: "委任の根となるチケットの番号（seq）", Minimum: intPtr(1)},
					"body": {Type: "object", Description: "引き継ぎノートの中身（11.1の7項目）。形は固定されていない"},
					"trigger": {Type: "string", Description: "更新の区切り（11.2）",
						Enum: []string{"plan_version", "evaluation", "report", "before_confirmation", "session_end"}},
				},
				Required: []string{"seq", "body", "trigger"},
			},
			call: callUpdateHandoff,
		},
		{
			Name: "pb_record_metric",
			Description: "自律実行（Delegated）の main が、指標の値を1件入れる（Delegation.md 4.2・8.3）。" +
				"**呼び出し元がその委任の main でなければ拒まれる**（人は画面から入れる）。" +
				"指標の定義（key・名前・目標）はパックの「6. 自律実行」の制約にある。値は追記のみで、" +
				"入れた人として記録され、周期の要約に「エージェントが入れた値」と出る。" +
				"自分に都合のよい値を入れないこと——評価エージェントと PM が見る。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq":     {Type: "integer", Description: "委任の根となるチケットの番号（seq）", Minimum: intPtr(1)},
					"metric":  {Type: "string", Description: "指標の key（制約の metrics[].key）"},
					"value":   {Type: "number", Description: "測った値"},
					"note_md": {Type: "string", Description: "どう測ったか（任意。出典や測った日など）"},
				},
				Required: []string{"seq", "metric", "value"},
			},
			call: callRecordMetric,
		},
		{
			Name: "pb_create_doc",
			Description: "プロジェクト文書を新しく作る。doc.edit が必要。slug は ^[a-z0-9][a-z0-9-]{0,63}$（小文字・数字・ハイフン）で、.md は付けない。" +
				"同じ親の下に同じ slug があれば 409 already_exists。応答は要点（path / version / updated_at）だけ。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"slug":        {Type: "string", Description: "文書名。^[a-z0-9][a-z0-9-]{0,63}$。大文字や .md は使えない"},
					"title":       {Type: "string", Description: "表示名。1〜200文字"},
					"parent_path": {Type: "string", Description: "親文書のパス。省略すると最上位"},
					"body_md":     {Type: "string", Description: "初期本文（Markdown）。省略時は空文字"},
					"sort_order":  {Type: "integer", Description: "同じ親の中の並び順。省略時は末尾"},
					"pack_mode": {Type: "string", Description: "コンテキストパック（pb_get_context）への載せ方。full=全文 / outline=目次だけ / none=載せない。省略時は outline",
						Enum: []string{"full", "outline", "none"}},
				},
				Required: []string{"slug", "title"},
			},
			call: callCreateDoc,
		},
		{
			Name: "pb_put_doc",
			Description: "プロジェクト文書（憲章）を書き換える。**本文（body_md）は全置換である**——" +
				"pb_get_doc で全文を読み、直した全文を渡すこと。章だけを差し替える口は無い。" +
				"表題・slug・親・並び・パックへの載せ方も変えられる。**送った項目だけを変え**、本文を省けば本文はそのまま。" +
				"slug や parent_path を変えるとパスが変わる（応答の path が新しいパス）。" +
				"**憲章は全参加者を縛るので、権限を持つ人が明示的に指示したときにだけ呼ぶこと。**" +
				"自分の判断で書き換えてはならない。" +
				"応答は要点（path / version / updated_at）だけで、本文は含まない。本文が要るなら pb_get_doc で読む。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"path":        {Type: "string", Description: "文書のパス。pb_list_docs が返す path をそのまま渡す（例: rules、rules/naming）"},
					"body_md":     {Type: "string", Description: "**文書全体**の Markdown。渡した内容で本文がまるごと置き換わる。省略すると今のまま（空文字は不可）"},
					"title":       {Type: "string", Description: "表示名。1〜200文字"},
					"slug":        {Type: "string", Description: "文書名。^[a-z0-9][a-z0-9-]{0,63}$。変えるとパスが変わる"},
					"parent_path": {Type: "string", Description: "移す先の親文書のパス。空文字で最上位へ移す"},
					"sort_order":  {Type: "integer", Description: "同じ親の中の並び順"},
					"pack_mode": {Type: "string", Description: "コンテキストパック（pb_get_context）への載せ方。full=全文 / outline=目次だけ / none=載せない",
						Enum: []string{"full", "outline", "none"}},
					"change_reason": {Type: "string", Description: "何をなぜ変えたかを200文字以内で。履歴に残り、" +
						"あとから版を選ぶときの手がかりになる"},
				},
				Required: []string{"path"},
			},
			call: callPutDoc,
		},
	}
}

// createTicketArgs は pb_create_ticket の引数（Design.md 8.5.1）。
//
// **9.3 のフィールド名に揃えてある。** Requirements.md 10.3.2 は body / parent /
// assignee と書いていたが、名前が ApiDesign.md と一致していれば、エージェントは
// 迷ったときに設計文書を引ける（8.5）。
//
// **tag_ids / 見積 / 日付も開ける。** 見積と日付は数値と日付であって ULID ではない。
// タグは pb_list_tags で列挙できるので ULID を渡せる。
//
// **sprint_id と actual_hours は開けない。** 前者は 0028 以降どの経路からも
// 書けず（9.5.2 の use_sprint_endpoint）、後者は pb_submit_result の
// cost.wall_clock_min と二重になる。増やすときは 8.5.1 の表を先に直すこと。
type createTicketArgs struct {
	Type          string   `json:"type"`
	Title         string   `json:"title"`
	BodyMD        string   `json:"body_md"`
	Priority      string   `json:"priority"`
	ParentSeq     flexInt  `json:"parent_seq"`
	AssigneeID    string   `json:"assignee_id"`
	TagIDs        []string `json:"tag_ids"`
	EstimatePoint *float64 `json:"estimate_point"`
	EstimateHours *float64 `json:"estimate_hours"`
	StartDate     string   `json:"start_date"`
	DueDate       string   `json:"due_date"`
	StartAt       string   `json:"start_at"`
	DueAt         string   `json:"due_at"`
	// 時間重複チェックとアンカー（ApiDesign.md 9.3。pb-375）。作った後に変えるのは
	// ticket.plan.edit を持つときだけ（pb_update_ticket。9.5.2。pb-384）。
	NoOverlap   *bool `json:"no_overlap"`
	StartPinned *bool `json:"start_pinned"`
	DuePinned   *bool `json:"due_pinned"`
}

func callCreateTicket(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in createTicketArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if strings.TrimSpace(in.Type) == "" {
		return toolResult{}, newError(codeInvalidParams, "type は必須である（epic / story / task）")
	}
	if strings.TrimSpace(in.Title) == "" {
		return toolResult{}, newError(codeInvalidParams, "title は必須である")
	}

	// **本文は「送られた項目だけ」を組み立てる。** 空文字を載せると、9.3 が
	// 任意と定める欄に空を明示したことになり、既定の解釈が変わりうる。
	body := map[string]any{"type": in.Type, "title": in.Title}
	if in.BodyMD != "" {
		body["body_md"] = in.BodyMD
	}
	if in.Priority != "" {
		body["priority"] = in.Priority
	}
	if in.ParentSeq.set {
		body["parent_seq"] = in.ParentSeq.value
	}
	// **me は所有者を指す**（8.5 の assignee と同じ写し方）。エージェントは
	// アクターの ULID を知らないため、me が無いと担当を付ける経路が実質無い。
	if a := resolveAssignee(in.AssigneeID, auth.PrincipalFromContext(r.Context())); a != "" {
		body["assignee_id"] = a
	}
	// タグ・見積・日付の5つ。**空は載せない**（上と同じ理由——9.3 が任意と定める
	// 欄に空を明示すると、既定の解釈が変わりうる）。
	if len(in.TagIDs) > 0 {
		body["tag_ids"] = in.TagIDs
	}
	if in.EstimatePoint != nil {
		body["estimate_point"] = *in.EstimatePoint
	}
	if in.EstimateHours != nil {
		body["estimate_hours"] = *in.EstimateHours
	}
	// 予定（8.5.1。pb-217）。日付は基準タイムゾーンでエポックへ直す。空は載せない。
	nonEmpty := func(v string) *string {
		if v == "" {
			return nil
		}
		return &v
	}
	if rpcErr := h.applySchedule(r, key, scheduleArgs{
		StartDate: nonEmpty(in.StartDate), DueDate: nonEmpty(in.DueDate),
		StartAt: nonEmpty(in.StartAt), DueAt: nonEmpty(in.DueAt),
	}, body); rpcErr != nil {
		return toolResult{}, rpcErr
	}

	for k, v := range map[string]*bool{"no_overlap": in.NoOverlap, "start_pinned": in.StartPinned, "due_pinned": in.DuePinned} {
		if v != nil {
			body[k] = *v
		}
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, projectPath(key)+"/tickets", nil, raw, nil)
	return passThroughFields(r, res, err, createTicketResultFields...)
}

// ── pb_update_ticket（Design.md 8.5.1）─────────

// updateTicketArgs は pb_update_ticket の引数。
//
// **すべてポインタ／optional である。** 9.5.2 は「送られた項目だけを更新する」
// ので、**送っていないことと空を送ったことを区別できなければならない**。
// 素の string だと、省略が空文字として届いて欄を消してしまう。
//
// **type は開けていない**。種別の切り替えは
// 盤面の見え方を変える——タスクをエピックへ変えると、その行はバックログから
// 消えてフィルタの選択肢になる（GuiDesign.md 5.4）。**塞いでいるのは REST 側
// である**（ticket.self_edit が type を受けない）ので、ここで落としているのは
// 引数の定義だけで、8.1 の「MCP に独自の規則を置かない」は保たれている。
type updateTicketArgs struct {
	Seq                flexInt   `json:"seq"`
	Title              *string   `json:"title"`
	BodyMD             *string   `json:"body_md"`
	Priority           *string   `json:"priority"`
	ParentSeq          flexInt   `json:"parent_seq"`
	AssigneeID         *string   `json:"assignee_id"`
	TagIDs             *[]string `json:"tag_ids"`
	EstimatePoint      *float64  `json:"estimate_point"`
	EstimateHours      *float64  `json:"estimate_hours"`
	ActualPoint        *float64  `json:"actual_point"`
	ActualPointVersion *string   `json:"actual_point_version"`
	StartDate          *string   `json:"start_date"`
	DueDate            *string   `json:"due_date"`
	StartAt            *string   `json:"start_at"`
	DueAt              *string   `json:"due_at"`
	NoOverlap          *bool     `json:"no_overlap"`
	StartPinned        *bool     `json:"start_pinned"`
	DuePinned          *bool     `json:"due_pinned"`
}

// callUpdateTicket は 9.5.2 の PATCH を叩く。
//
// **If-Match は MCP 層が内部で取る**（pb_put_doc と同じ形。8.5.1）。
// pb_get_task は version を返すのでエージェントに渡させることもできるが、
// **読んでから書くまでの間に人が直したときに競合を検出できる**ようにしたい。
func callUpdateTicket(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in updateTicketArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}

	body := map[string]any{}
	if in.Title != nil {
		body["title"] = *in.Title
	}
	if in.BodyMD != nil {
		body["body_md"] = *in.BodyMD
	}
	if in.Priority != nil {
		body["priority"] = *in.Priority
	}
	if in.ParentSeq.set {
		body["parent_seq"] = in.ParentSeq.value
	}
	// **me は所有者を指す**（pb_create_ticket と同じ写し方）。
	if in.AssigneeID != nil {
		body["assignee_id"] = resolveAssignee(*in.AssigneeID, auth.PrincipalFromContext(r.Context()))
	}
	if in.TagIDs != nil {
		body["tag_ids"] = *in.TagIDs
	}
	if in.EstimatePoint != nil {
		body["estimate_point"] = *in.EstimatePoint
	}
	if in.EstimateHours != nil {
		body["estimate_hours"] = *in.EstimateHours
	}
	if in.ActualPoint != nil {
		body["actual_point"] = *in.ActualPoint
	}
	if in.ActualPointVersion != nil {
		body["actual_point_version"] = *in.ActualPointVersion
	}
	// 予定（8.5.1。pb-217）。空文字は「外す」。
	if rpcErr := h.applySchedule(r, key, scheduleArgs{
		StartDate: in.StartDate, DueDate: in.DueDate, StartAt: in.StartAt, DueAt: in.DueAt,
	}, body); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	for k, v := range map[string]*bool{"no_overlap": in.NoOverlap, "start_pinned": in.StartPinned, "due_pinned": in.DuePinned} {
		if v != nil {
			body[k] = *v
		}
	}
	// **空の更新は断る。** 9.5.2 は受けても何もしないが、version だけが +1 する
	// ので、呼んだ側は「直した」と誤解する。
	if len(body) == 0 {
		return toolResult{}, newError(codeInvalidParams,
			"直す項目を1つ以上渡すこと（seq だけでは何も変わらない）")
	}

	seqPath := ticketPath(key, seq)

	// ① いまの version を読む。**403 / 404 はここで出る**ので、書く前に返せる。
	version, failedRes, rpcErr := h.readVersion(r, seqPath, "チケット")
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if failedRes != nil {
		return *failedRes, nil
	}

	// ② 書き戻す。
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}

	res, err := h.callREST(r, http.MethodPatch, seqPath, nil, raw, ifMatch(version))
	if err != nil {
		return toolResult{}, newError(codeInternalError, err.Error())
	}
	if res.status == http.StatusConflict {
		// **409 は isError のツール結果**（8.4。pb_put_doc と同じ扱い）。
		return errorResult("このチケットは、読んでから書くまでのあいだに他の人が更新した。" +
			"pb_get_task で読み直してから、もう一度直すこと。"), nil
	}
	return passThroughFields(r, res, nil, updateTicketResultFields...)
}

// ── pb_put_dod（Design.md 8.5.1）───────────────────────

// putDoDArgs は pb_put_dod の引数。
//
// **いまある一覧に対する差分である**（全置換ではない）。全置換だと送る側が
// 全項目の ULID を持つ必要があり、**読んでから書くまでの間に他の人が足した
// 項目を黙って消す。**
//
// **is_satisfied は無い。** REST 側も ticket.self_edit では受け付けない
// （9.9）——pb_submit_result が「盤面を動かさない」と決めた判断と正面から
// ぶつかるためで、完了の判定は人が行う。
type putDoDArgs struct {
	Seq flexInt `json:"seq"`
	Add []struct {
		Body      string   `json:"body"`
		SortOrder *float64 `json:"sort_order"`
	} `json:"add"`
	Update []struct {
		ID        string   `json:"id"`
		Body      *string  `json:"body"`
		SortOrder *float64 `json:"sort_order"`
	} `json:"update"`
	Delete []string `json:"delete"`
}

// callPutDoD は 9.9 の POST / PATCH / DELETE を順に叩く。
//
// **順序は「消す → 直す → 足す」である。** 消してから足すことで、
// 入れ替えを1回で表せる。逆順だと、足したものを消してしまう指定を書けてしまう。
//
// **途中で失敗したら、そこで止めて失敗を返す。** REST は1件ずつの
// エンドポイントなので、**まとめてのロールバックはできない**——できない以上、
// 「どこまで進んだか」を呼んだ側が読めるようにするほうが正直である。
// 最後に一覧を読み直して返すので、**実際にどうなったかは応答で分かる。**
func callPutDoD(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in putDoDArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if len(in.Add) == 0 && len(in.Update) == 0 && len(in.Delete) == 0 {
		return toolResult{}, newError(codeInvalidParams,
			"add / update / delete のいずれかを渡すこと（seq だけでは何も変わらない）")
	}

	base := ticketPath(key, seq) + "/dod"

	// ① 消す
	for _, id := range in.Delete {
		res, err := h.callREST(r, http.MethodDelete, base+"/"+url.PathEscape(id), nil, nil, nil)
		if err != nil {
			return toolResult{}, newError(codeInternalError, err.Error())
		}
		if !res.ok() {
			return failed(r, res), nil
		}
	}

	// ② 直す
	for _, item := range in.Update {
		if strings.TrimSpace(item.ID) == "" {
			return toolResult{}, newError(codeInvalidParams, "update[].id は必須である")
		}
		body := map[string]any{}
		if item.Body != nil {
			body["body"] = *item.Body
		}
		if item.SortOrder != nil {
			body["sort_order"] = *item.SortOrder
		}
		if len(body) == 0 {
			return toolResult{}, newError(codeInvalidParams,
				"update[] には body か sort_order のどちらかが要る（id だけでは何も変わらない）")
		}
		raw, err := json.Marshal(body)
		if err != nil {
			return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
		}
		res, err := h.callREST(r, http.MethodPatch, base+"/"+url.PathEscape(item.ID), nil, raw, nil)
		if err != nil {
			return toolResult{}, newError(codeInternalError, err.Error())
		}
		if !res.ok() {
			return failed(r, res), nil
		}
	}

	// ③ 足す
	for _, item := range in.Add {
		if strings.TrimSpace(item.Body) == "" {
			return toolResult{}, newError(codeInvalidParams, "add[].body は必須である")
		}
		body := map[string]any{"body": item.Body}
		if item.SortOrder != nil {
			body["sort_order"] = *item.SortOrder
		}
		raw, err := json.Marshal(body)
		if err != nil {
			return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
		}
		res, err := h.callREST(r, http.MethodPost, base, nil, raw, nil)
		if err != nil {
			return toolResult{}, newError(codeInternalError, err.Error())
		}
		if !res.ok() {
			return failed(r, res), nil
		}
	}

	// ④ **結果の一覧を読み直して返す。** 何件足して何件消したかを MCP 層で
	// 組み立てない（8.1）——9.9 の一覧がそのまま答えである。
	res, err := h.getREST(r, base, nil)
	return passThrough(r, res, err)
}

// postNoteArgs は pb_post_note の引数（Design.md 8.5.1）。
//
// **in_reply_to は開けていない。** 同じチケットのコメントの ULID を指す欄だが
// （9.8）、エージェントがその ULID を得る経路が無い。
type postNoteArgs struct {
	Seq       flexInt `json:"seq"`
	BodyMD    string  `json:"body_md"`
	Kind      string  `json:"kind"`
	InReplyTo string  `json:"in_reply_to"`
}

func callPostNote(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in postNoteArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if strings.TrimSpace(in.BodyMD) == "" {
		return toolResult{}, newError(codeInvalidParams, "body_md は必須である")
	}

	body := map[string]any{"body_md": in.BodyMD}
	if in.Kind != "" {
		body["kind"] = in.Kind
	}
	// 返信先（pb-375）。参照先が同じチケットの生きたコメントかは REST が見る（ApiDesign.md 9.8）。
	if id := strings.TrimSpace(in.InReplyTo); id != "" {
		body["in_reply_to"] = id
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/comments", nil, raw, nil)
	return passThroughFields(r, res, err, postNoteResultFields...)
}

// updateNoteResultFields は pb_update_note の応答に残す要点。
var updateNoteResultFields = []string{"id", "kind", "updated_at"}

// callUpdateNote は自分のコメントを直す（ApiDesign.md 9.8 の PATCH。pb-375）。
//
// **「自分が書いたものか」は REST が判定する**（comments.go。Design.md 6.4.4 の
// 「行を読まないと決まらない判定」）。MCP 層は送られた項目だけを載せる。
func callUpdateNote(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in struct {
		Seq    flexInt `json:"seq"`
		ID     string  `json:"id"`
		BodyMD *string `json:"body_md"`
		Kind   string  `json:"kind"`
	}
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		return toolResult{}, newError(codeInvalidParams, "id は必須である")
	}
	body := map[string]any{}
	if in.BodyMD != nil {
		// **空の本文は弾く。** 全置換なので、空で送るとコメントを消したのと同じになる。
		if strings.TrimSpace(*in.BodyMD) == "" {
			return toolResult{}, newError(codeInvalidParams, "body_md を空にはできない。消すのではなく直す口である")
		}
		body["body_md"] = *in.BodyMD
	}
	if in.Kind != "" {
		body["kind"] = in.Kind
	}
	// 空の PATCH は何も変えないので、呼んだ側が「直した」と誤解する（pb_update_ticket と同じ）。
	if len(body) == 0 {
		return toolResult{}, newError(codeInvalidParams, "body_md か kind を1つ以上渡すこと")
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPatch,
		ticketPath(key, seq)+"/comments/"+url.PathEscape(id), nil, raw, nil)
	return passThroughFields(r, res, err, updateNoteResultFields...)
}

// addReferenceArgs は pb_add_reference の引数（Design.md 8.5.1）。
//
// **sort_order は開けていない。** 9.10.2 が省略時に末尾（現在の最大値 + 10）へ
// 置き、DbDesign.md 6.12 が「並びは sort_order ではなく created_at が実質の軸」と
// 述べている。**積む順がそのまま並びになるので、エージェントが決める値が無い。**
type addReferenceArgs struct {
	Seq        flexInt `json:"seq"`
	Repository string  `json:"repository"`
	Branch     string  `json:"branch"`
	CommitSHA  string  `json:"commit_sha"`
	URL        string  `json:"url"`
	Label      string  `json:"label"`
	Note       string  `json:"note"`
	Kind       string  `json:"kind"`
}

// callAddReference は ticket_reference を1行足す（ApiDesign.md 9.10.2）。
//
// **必要権限は ticket.reference.edit**（0027）。エージェントの既定スコープに
// 入っているが、**既に発行済みのトークンには入っていない**——scopes は発行時に固定
// されるので、古いトークンでは 403 になる（ApiDesign.md 4.5.3）。
//
// **kind の既定は code である。** 呼ぶ動機がほぼ code だからで、doc も渡せる
// ——塞ぐと 8.1 の「MCP 層に独自の規則を置かない」に反する。**既定を置くことは
// Design.md 8.5.1 に書いてある限り隠れた規則にならない。**
//
// **条件付き必須（code なら repository、doc なら url）をスキーマで組まない。**
// 判定が REST と MCP の2か所に分かれるためで、9.10.2 の検証をそのまま返す。
func callAddReference(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in addReferenceArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}

	// **本文は「送られた項目だけ」を組み立てる**（callCreateTicket と同じ）。
	// 空文字を載せると、9.10.2 が任意と定める欄に空を明示したことになる。
	kind := strings.TrimSpace(in.Kind)
	if kind == "" {
		kind = "code"
	}
	body := map[string]any{"kind": kind}
	for k, v := range map[string]string{
		"repository": in.Repository,
		"branch":     in.Branch,
		"commit_sha": in.CommitSHA,
		"url":        in.URL,
		"label":      in.Label,
		"note":       in.Note,
	} {
		if v != "" {
			body[k] = v
		}
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/references", nil, raw, nil)
	return passThrough(r, res, err)
}

// updateReferenceArgs は pb_update_reference の引数（Design.md 8.5.1。pb-361）。
//
// **欄はポインタで受ける。** 「渡さなかった」と「空文字を渡した（空にする）」を
// 分けるためで、9.10.2 の PATCH が空文字を null と同じに扱う。
type updateReferenceArgs struct {
	Seq        flexInt `json:"seq"`
	ID         string  `json:"id"`
	Repository *string `json:"repository"`
	Branch     *string `json:"branch"`
	CommitSHA  *string `json:"commit_sha"`
}

// callUpdateReference は ticket_reference の1行を直す（ApiDesign.md 9.10.2 の PATCH）。
//
// **開けるのは repository / branch / commit_sha だけである**（Design.md 8.5.1）。
// 9.10.2 が変更履歴（activity）に残す要約は「repository : branch : commit_sha」で、
// url / label / note だけを変えた更新は履歴に残らない。**エージェントの修正が
// 必ず後から辿れる**ように、要約に載る3欄に絞る。
//
// **削除の口は作らない。** 誤って積まれた行を人が始末する形（GuiDesign.md 5.5）を保つ。
// 必要権限は pb_add_reference と同じ ticket.reference.edit で、kind=doc の行に
// 送ったときの扱いも含めて、判定は REST に任せる（8.1）。
func callUpdateReference(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in updateReferenceArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		return toolResult{}, newError(codeInvalidParams, "id は必須である（pb_get_task の references[].id）")
	}

	body := map[string]any{}
	for k, v := range map[string]*string{
		"repository": in.Repository,
		"branch":     in.Branch,
		"commit_sha": in.CommitSHA,
	} {
		if v != nil {
			body[k] = *v
		}
	}
	if len(body) == 0 {
		return toolResult{}, newError(codeInvalidParams,
			"repository / branch / commit_sha のどれかを渡すこと")
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPatch,
		ticketPath(key, seq)+"/references/"+url.PathEscape(id), nil, raw, nil)
	return passThrough(r, res, err)
}

// submitPlanArgs は pb_submit_plan の引数（Delegation.md 6章。pb-247）。
//
// **skeleton / scope は json.RawMessage で受ける。** 形を固定していない
// jsonb であり、MCP 層が型を解釈する必要が無い——REST へそのまま渡す。
type submitPlanArgs struct {
	Seq           flexInt         `json:"seq"`
	Skeleton      json.RawMessage `json:"skeleton"`
	Scope         json.RawMessage `json:"scope"`
	BodyMd        string          `json:"body_md"`
	ReasonMd      string          `json:"reason_md"`
	DeclaredClass string          `json:"declared_class"`
}

func callSubmitPlan(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in submitPlanArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if len(in.Skeleton) == 0 {
		return toolResult{}, newError(codeInvalidParams, "skeleton は必須である")
	}
	if strings.TrimSpace(in.BodyMd) == "" {
		return toolResult{}, newError(codeInvalidParams, "body_md は必須である")
	}
	if strings.TrimSpace(in.ReasonMd) == "" {
		return toolResult{}, newError(codeInvalidParams, "reason_md は必須である")
	}

	body := map[string]any{
		"skeleton": json.RawMessage(in.Skeleton),
		"body_md":  in.BodyMd, "reason_md": in.ReasonMd,
	}
	if len(in.Scope) > 0 {
		body["scope"] = json.RawMessage(in.Scope)
	}
	if in.DeclaredClass != "" {
		body["declared_class"] = in.DeclaredClass
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/plan", nil, raw, nil)
	return passThrough(r, res, err)
}

// submitEvaluationArgs は pb_submit_evaluation の引数（Delegation.md 7章。pb-248）。
//
// **findings は json.RawMessage で受ける。** 検証（観点の値域・不合格の指摘）は
// REST 層が行う——MCP 層に同じ規則を重ねない（Design.md 8.1）。
type submitEvaluationArgs struct {
	Seq         flexInt `json:"seq"`
	TargetKind  string  `json:"target_kind"`
	PlanVersion *int    `json:"plan_version"`
	// AgentReportID は deliverable で評価した完了レポートの ID（pb-305）。
	AgentReportID string          `json:"agent_report_id"`
	Verdict       string          `json:"verdict"`
	Findings      json.RawMessage `json:"findings"`
	ClassCheck    string          `json:"class_check"`
	TokensUsed    *int64          `json:"tokens_used"`
}

func callSubmitEvaluation(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in submitEvaluationArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if strings.TrimSpace(in.TargetKind) == "" {
		return toolResult{}, newError(codeInvalidParams, "target_kind は必須である")
	}
	if strings.TrimSpace(in.Verdict) == "" {
		return toolResult{}, newError(codeInvalidParams, "verdict は必須である")
	}
	if len(in.Findings) == 0 {
		return toolResult{}, newError(codeInvalidParams, "findings は必須である")
	}

	body := map[string]any{
		"target_kind": in.TargetKind,
		"verdict":     in.Verdict,
		"findings":    json.RawMessage(in.Findings),
	}
	if in.PlanVersion != nil {
		body["plan_version"] = *in.PlanVersion
	}
	if id := strings.TrimSpace(in.AgentReportID); id != "" {
		body["agent_report_id"] = id
	}
	if in.ClassCheck != "" {
		body["class_check"] = in.ClassCheck
	}
	if in.TokensUsed != nil {
		body["tokens_used"] = *in.TokensUsed
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/evaluation", nil, raw, nil)
	return passThrough(r, res, err)
}

// raiseConfirmationArgs は pb_raise_confirmation の引数（Delegation.md 8章。pb-249）。
type raiseConfirmationArgs struct {
	Seq        flexInt         `json:"seq"`
	Reason     string          `json:"reason"`
	QuestionMd string          `json:"question_md"`
	Options    json.RawMessage `json:"options"`
}

func callRaiseConfirmation(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in raiseConfirmationArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if strings.TrimSpace(in.Reason) == "" {
		return toolResult{}, newError(codeInvalidParams, "reason は必須である")
	}
	if strings.TrimSpace(in.QuestionMd) == "" {
		return toolResult{}, newError(codeInvalidParams, "question_md は必須である")
	}

	body := map[string]any{
		"reason": in.Reason, "question_md": in.QuestionMd,
	}
	if len(in.Options) > 0 {
		body["options"] = json.RawMessage(in.Options)
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/confirmation", nil, raw, nil)
	return passThrough(r, res, err)
}

// updateHandoffArgs は pb_update_handoff の引数（Delegation.md 9.3・11章。pb-250）。
type updateHandoffArgs struct {
	Seq     flexInt         `json:"seq"`
	Body    json.RawMessage `json:"body"`
	Trigger string          `json:"trigger"`
}

func callUpdateHandoff(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in updateHandoffArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if len(in.Body) == 0 {
		return toolResult{}, newError(codeInvalidParams, "body は必須である")
	}
	if strings.TrimSpace(in.Trigger) == "" {
		return toolResult{}, newError(codeInvalidParams, "trigger は必須である")
	}

	raw, err := json.Marshal(map[string]any{
		"body": json.RawMessage(in.Body), "trigger": in.Trigger,
	})
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/handoff", nil, raw, nil)
	return passThrough(r, res, err)
}

// recordMetricArgs は pb_record_metric の引数（Delegation.md 4.2・8.3。pb-277）。
type recordMetricArgs struct {
	Seq    flexInt  `json:"seq"`
	Metric string   `json:"metric"`
	Value  *float64 `json:"value"`
	NoteMD string   `json:"note_md"`
}

func callRecordMetric(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in recordMetricArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if strings.TrimSpace(in.Metric) == "" {
		return toolResult{}, newError(codeInvalidParams, "metric は必須である")
	}
	if in.Value == nil {
		return toolResult{}, newError(codeInvalidParams, "value は必須である")
	}
	raw, err := json.Marshal(map[string]any{"value": *in.Value, "note_md": in.NoteMD})
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost,
		ticketPath(key, seq)+"/metrics/"+url.PathEscape(in.Metric)+"/values", nil, raw, nil)
	return passThrough(r, res, err)
}

type createDocArgs struct {
	Slug       string  `json:"slug"`
	Title      string  `json:"title"`
	ParentPath *string `json:"parent_path"`
	BodyMD     *string `json:"body_md"`
	SortOrder  *int    `json:"sort_order"`
	PackMode   string  `json:"pack_mode"`
}

func callCreateDoc(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in createDocArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if in.Slug == "" || strings.TrimSpace(in.Title) == "" {
		return toolResult{}, newError(codeInvalidParams, "slug と title は必須である")
	}
	body := map[string]any{"slug": in.Slug, "title": in.Title}
	if in.ParentPath != nil {
		body["parent_path"] = *in.ParentPath
	}
	if in.BodyMD != nil {
		body["body_md"] = *in.BodyMD
	}
	if in.SortOrder != nil {
		body["sort_order"] = *in.SortOrder
	}
	if in.PackMode != "" {
		body["pack_mode"] = in.PackMode
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, projectPath(key)+"/docs", nil, raw, nil)
	return passThroughFields(r, res, err, putDocResultFields...)
}

// putDocArgs は pb_put_doc の引数（Design.md 8.5.1）。
type putDocArgs struct {
	Path         string  `json:"path"`
	BodyMD       *string `json:"body_md"`
	ChangeReason string  `json:"change_reason"`
	// 本文以外の5つ（ApiDesign.md 10.4 の PATCH が受ける項目。pb-375）。送ったものだけを変える。
	Title      *string `json:"title"`
	Slug       *string `json:"slug"`
	ParentPath *string `json:"parent_path"`
	SortOrder  *int    `json:"sort_order"`
	PackMode   *string `json:"pack_mode"`
}

// callPutDoc は文書の本文を全置換する。
//
// **内部で2往復する。** 10.4 が PATCH に If-Match を必須とする一方、pb_get_doc は
// 本文の Markdown しか返さないので（8.5）**エージェントは version を持てない**。
// GET で読んで If-Match に載せる。**これは MCP が独自のルールを持つことにはならない**
// ——楽観ロックの判定は REST 側のままで、ここがしているのは「エージェントが
// 渡せない値を、同じ REST から取ってくる」ことだけである（8.1 / 8.5.1）。
func callPutDoc(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in putDocArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	path := strings.Trim(in.Path, "/")
	if path == "" {
		return toolResult{}, newError(codeInvalidParams, "path は必須である")
	}
	// **本文の空文字は弾く。** 10.4 の PATCH は body_md を任意とするので、空のまま
	// 送ると「本文を空にする更新」として通ってしまう。全置換の欄で
	// 空を送った呼び出しが憲章を消すのは、事故として重い。**省略（nil）は今のまま**で、
	// 表題や pack_mode だけを変える呼び出しを通す（pb-375）。
	if in.BodyMD != nil && strings.TrimSpace(*in.BodyMD) == "" {
		return toolResult{}, newError(codeInvalidParams,
			"body_md を空にはできない（本文を全置換する欄なので、空で送ると憲章が消える）。本文を変えないなら省くこと")
	}
	body := map[string]any{}
	if in.BodyMD != nil {
		body["body_md"] = *in.BodyMD
	}
	for k, v := range map[string]*string{"title": in.Title, "slug": in.Slug, "parent_path": in.ParentPath, "pack_mode": in.PackMode} {
		if v != nil {
			body[k] = *v
		}
	}
	if in.SortOrder != nil {
		body["sort_order"] = *in.SortOrder
	}
	// 何も変えない PATCH は、呼んだ側が「直した」と誤解する（pb_update_ticket と同じ）。
	if len(body) == 0 {
		return toolResult{}, newError(codeInvalidParams,
			"変える項目を1つ以上渡すこと（body_md / title / slug / parent_path / sort_order / pack_mode）")
	}
	if in.ChangeReason != "" {
		body["change_reason"] = in.ChangeReason
	}

	docPath := projectPath(key) + "/docs/" + escapePath(path)

	// ① いまの version を読む。**403 / 404 はここで出る**ので、書く前に返せる。
	version, failedRes, rpcErr := h.readVersion(r, docPath, "文書")
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if failedRes != nil {
		return *failedRes, nil
	}

	// ② 書き戻す。
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPatch, docPath, nil, raw, ifMatch(version))
	if err != nil {
		return toolResult{}, newError(codeInternalError, err.Error())
	}
	if res.status == http.StatusConflict {
		// **409 は isError のツール結果**（8.4）。読み直してやり直すのは
		// モデルが判断できることで、プロトコルの誤りではない。
		return errorResult("この文書は、読んでから書くまでのあいだに他の人が更新した。" +
			"pb_get_doc で読み直し、その内容に自分の変更を重ねてから、もう一度 pb_put_doc を呼ぶこと。\n" +
			string(res.body)), nil
	}
	return passThroughFields(r, res, nil, putDocResultFields...)
}

// ── 遷移系（手順26b。Design.md 8.5.3）──────────────────────

// transitionTools は手順26b で実装する2件を返す。
//
// **叩く REST は 9.6 / 9.7 である。** 設計原則7 が「エージェントから
// 見える面は MCP のみ」と定めているのに、状態遷移だけが REST に在って MCP に
// 無かった——Requirements.md 10.3.2 が pb_claim_task の説明に「着手宣言。
// ステータスを『実装中』へ」と書いていたため、**状態を動かす機能がリースの中に
// 埋まって見えなくなっていた**（Design.md 8.2）。
//
// **リース（pb_claim_task / pb_release_task）は持たない（構想）**
// （Requirements.md 10.3.3）。排他が実際に要るのは自律取得（pb_next_task）からで、
// いまは人がチケット番号を指定して走らせる。
//
// **並び順は「見てから動かす」。** 先に pb_list_transitions を置くのは、進める先と
// 進めない理由を1往復で知ってから pb_transition_task を呼ぶ流れにするためである。
//
// **ただし着手（未着手→進行中）では先に呼ばなくてよい**（Design.md 8.5.3）。
// 答えが毎回同じで、進められないときは pb_transition_task の失敗の応答に同じ理由が返る。
func transitionTools() []tool {
	return []tool{
		{
			Name: "pb_list_transitions",
			Description: "このチケットがいまどの状態へ進めるかを、進めない先の理由つきで返す。" +
				"状態を変える前にこれを呼ぶこと。" +
				"**ただし着手（未着手→進行中）では呼ばなくてよい**——進められなければ、pb_transition_task の応答に同じ理由が返る。" +
				"進めない理由には「担当が自分の所有者でない」「人しか通せない順路である」などがあり、" +
				"そのまま利用者に伝えれば次に何をすればよいかが分かる。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
				},
				Required: []string{"seq"},
			},
			call: callListTransitions,
		},
		{
			Name: "pb_transition_task",
			Description: "チケットの状態を1つ進める。着手するときは、まずこれで進行中にすること" +
				"（同時に「自分が処理している」という記録がチケットに残る）。" +
				"**進められるのは、自分の所有者が担当になっているチケットだけである。**" +
				"担当が付いていなければ、進めずに利用者へ伝えること。" +
				"**チケットを完了にすることはできない**——完了は人が確認して行う。" +
				"応答は状態の要点（seq / status / version / working_agent / updated_at / closed_at）だけで、" +
				"チケットの本文は含まない。本文が要るなら pb_get_task を呼ぶ。" +
				"**着手（未着手→進行中）では、先に pb_list_transitions を呼ばなくてよい。** " +
				"進められなければ応答に理由が返るので、そのまま利用者に伝える。それ以外の遷移では先に pb_list_transitions で進める先を確かめる。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"seq": {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"to": {Type: "string", Description: "遷移先のステータスキー（例: in_progress、review）。" +
						"表示名（「進行中」）ではない。pb_list_transitions が返す key をそのまま渡す。" +
						"着手ではテンプレートのキー in_progress を渡してよく、違えば 422（unknown_status）が返る"},
					"comment": {Type: "string", Description: "この遷移に添えるコメント（Markdown）。" +
						"なぜこの状態にしたかを1〜2行で書くと、次に見た人が経緯を辿れる。" +
						"チケットのコメント欄に残る"},
				},
				Required: []string{"seq", "to"},
			},
			call: callTransitionTask,
		},
	}
}

// transitionArgs は pb_transition_task の引数（Design.md 8.5.3）。
type transitionArgs struct {
	Seq     flexInt `json:"seq"`
	To      string  `json:"to"`
	Comment string  `json:"comment"`
}

func callListTransitions(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in taskArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	res, err := h.getREST(r, ticketPath(key, seq)+"/transitions", nil)
	return passThrough(r, res, err)
}

// callTransitionTask は状態を1つ進める。
//
// **comment を開けているのは、9.6 が同じトランザクションでコメントを作るためである**
// （Design.md 8.5.3）。pb_post_note を別に呼ばせると2往復になり、途中で落ちると
// 遷移だけが残って経緯が残らない。
//
// **working_agent_id は MCP 層では触らない。** REST 側の副作用であり
// （ApiDesign.md 9.6）、人が画面から遷移したときと同じ経路を通る。ここで書くと
// 同じ規則が2か所に生まれる（8.1）。
//
// **応答は状態の要点だけにする**（Design.md 8.5.3）。エージェントは着手前に
// pb_get_task で本文を読んでいるので、9.5.1 をそのまま返すと遷移のたびに同じ本文を
// もう一度運ぶ。
func callTransitionTask(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	var in transitionArgs
	if rpcErr := decodeArgs(args, &in); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	seq, rpcErr := requireSeq(in.Seq)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	if strings.TrimSpace(in.To) == "" {
		return toolResult{}, newError(codeInvalidParams,
			"to は必須である（ステータスキー。pb_list_transitions が返す key を渡すこと）")
	}

	body := map[string]any{"to": strings.TrimSpace(in.To)}
	if in.Comment != "" {
		body["comment"] = in.Comment
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/transition", nil, raw, nil)
	result, rpc := passThroughFields(r, res, err, transitionResultFields...)
	if rpc == nil && res.ok() {
		var fields map[string]any
		if len(result.Content) > 0 && json.Unmarshal([]byte(result.Content[0].Text), &fields) == nil {
			fields["work_instructions"] = "進行中への着手時はpb_get_contextで作業実績の案内を確認し、pb_get_doc(path=\"project-management-note\", section=\"実績\")で算出契約を読む。実作業開始にpb_start_workを呼び、終了時にpb_record_work(action=finish)の保存結果を確認してレポートへwork_session_idを指定する。"
			encoded, _ := json.Marshal(fields)
			result = textResult(string(encoded))
		}
	}
	return result, rpc
}

// transitionResultFields は pb_transition_task の応答に残す項目（Design.md 8.5.3）。
//
// 遷移の結果を確かめるのに要るものだけである——どこへ進んだか（status）、自分が
// 記録されたか（working_agent）、続けて書くときの If-Match（version）。
var transitionResultFields = []string{"seq", "status", "version", "working_agent", "updated_at", "closed_at"}

// ── 完了レポート系（手順26c。Design.md 8.5.4）───────────────

// reportTools は手順26c で実装する1件を返す。
//
// **並び順は最後である。** /pb-implement の流れが「読む → 起票・記録 → 状態を
// 進める → 報告する」だからで（Requirements.md 10.8.6）、tools/list はこの順で出る。
func reportTools() []tool {
	return []tool{
		{
			Name: "pb_submit_result",
			Description: "作業の結果を構造化した完了レポートとして提出する。" +
				"成果物・完了条件ごとの判定と証跡・判明したこと・**試して駄目だったこと**・" +
				"分割の提案・コストを渡すと、チケットのコメントとして人が読める形で残る。" +
				"**状態は進まず、チケットも完了にならない**——完了は人が確認して行うので、" +
				"状態を進めたいときは pb_transition_task を別に呼ぶこと。" +
				"応答の unsatisfied_dod に項目が残っていたら、直して出し直すこと。",
			InputSchema: schema{
				Type: "object",
				Properties: map[string]property{
					"work_session_id":    {Type: "string", Description: "終了済み共通作業記録ID。保存結果を確認して指定。再提出でも実績を加算しない"},
					"effort_unavailable": {Type: "object", Description: "計測不能の場合の対象と理由。推測値や0で補わない", Properties: map[string]property{"target": {Type: "string", Enum: []string{"time", "point", "both"}}, "reason": {Type: "string"}}, Required: []string{"target", "reason"}},
					"seq":                {Type: "integer", Description: "チケット番号（seq）", Minimum: intPtr(1)},
					"status": {Type: "string", Enum: []string{"completed", "blocked", "partial"},
						Description: "作業の結果。completed=やり切った / blocked=進められない / partial=一部だけ終わった"},
					"artifacts": objectItems(
						"作った成果物。プルリクエスト・変更したファイルなど。"+
							"**コミット ID はここに入れず、pb_add_reference で積むこと**（リポジトリ・ブランチ・コミットを別々の欄に持つ）",
						map[string]property{
							"type": {Type: "string", Description: "種別（例: pull_request、file）"},
							"url":  {Type: "string", Description: "URL（プルリクエスト等）"},
							"path": {Type: "string", Description: "リポジトリ内のパス（ファイル）"},
						}, "type"),
					"dod_results": objectItems(
						"完了条件ごとの自己検証の結果。**pb_get_task が返した完了条件の id をそのまま使うこと。**"+
							"ここで passed: true にしなかった条件は、応答の unsatisfied_dod に残る",
						map[string]property{
							"id":       {Type: "string", Description: "完了条件の id（pb_get_task の dod[].id）"},
							"passed":   {Type: "boolean", Description: "満たしたかどうか"},
							"evidence": {Type: "string", Description: "証跡。実行したコマンドと結果など"},
							"note":     {Type: "string", Description: "満たせなかった理由や補足"},
						}, "id", "passed"),
					"findings": objectItems(
						"判明したこと。次に同じ領域を触る人が知っておくべきこと",
						map[string]property{
							"kind": {Type: "string",
								Enum:        []string{"decision", "discussion", "artifact", "caveat", "reference"},
								Description: "情報の種類。decision=決めたこと / caveat=注意すべきこと"},
							"body": {Type: "string", Description: "本文"},
						}, "kind", "body"),
					"failures": objectItems(
						"**試して駄目だったこと。** 同じ失敗を繰り返さないために必ず書くこと",
						map[string]property{
							"approach": {Type: "string", Description: "試したやり方"},
							"reason":   {Type: "string", Description: "うまくいかなかった理由"},
						}, "approach"),
					"proposed_subtasks": objectItems(
						"分割の提案。**チケットにはならない**——人が読んで判断する",
						map[string]property{
							"title":     {Type: "string", Description: "提案するチケットの表題"},
							"rationale": {Type: "string", Description: "なぜ要ると考えたか"},
						}, "title"),
					"knowledge_impact": {Type: "string", Enum: []string{"none", "minor", "major"},
						Description: "この作業で得た知見が、プロジェクトの規約や設計にどれだけ効くか。" +
							"major なら憲章への反映を利用者に提案すること"},
					"cost": {Type: "object", Description: "この作業に掛かったもの",
						Properties: map[string]property{
							"tokens":         {Type: "integer", Description: "使ったトークン数", Minimum: intPtr(0)},
							"turns":          {Type: "integer", Description: "やり取りの回数", Minimum: intPtr(0)},
							"wall_clock_min": {Type: "integer", Description: "掛かった時間（分）", Minimum: intPtr(0)},
						}},
				},
				Required: []string{"seq", "status"},
			},
			call: callSubmitResult,
		},
	}
}

// callSubmitResult は完了レポートを提出する。
//
// **seq を URL へ写し、残りの引数をそのまま本体にする。** レポートの中身を
// 構造体で受け直すと、9.15 が「知らないキーも拒まず保存する」と定めているのに
// **MCP 層で落ちる**ことになり、同じ規則が2か所で食い違う（Design.md 8.1）。
// 検証は REST 層の仕事である。
//
// **状態は進めない**（Design.md 8.5.4）。26b で遷移が pb_transition_task として
// 独立したので、完了レポートの提出と状態遷移を1つのツールに混ぜない。
func callSubmitResult(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	fields := map[string]json.RawMessage{}
	if rpcErr := decodeArgs(args, &fields); rpcErr != nil {
		return toolResult{}, rpcErr
	}

	rawSeq, ok := fields["seq"]
	if !ok {
		return toolResult{}, newError(codeInvalidParams, "seq は必須である")
	}
	var parsed flexInt
	if err := parsed.UnmarshalJSON(rawSeq); err != nil {
		return toolResult{}, newError(codeInvalidParams, "seq は 1 以上の整数である")
	}
	seq, rpcErr := requireSeq(parsed)
	if rpcErr != nil {
		return toolResult{}, rpcErr
	}
	delete(fields, "seq")

	body, err := json.Marshal(fields)
	if err != nil {
		return toolResult{}, newError(codeInternalError, "本文の組み立てに失敗した: "+err.Error())
	}
	res, err := h.callREST(r, http.MethodPost, ticketPath(key, seq)+"/reports", nil, body, nil)
	return passThrough(r, res, err)
}

// ── pb_list_tags（Design.md 8.5.1）─────────────────────

// callListTags は 9.11 の一覧をそのまま返す。
//
// **引数を取らない。** 9.11 はページャも絞り込みも持たず、プロジェクトの
// タグを全件返す。
//
// **pb_list_sprints は作っていない。** スプリントは 0028 以降どの経路からも
// 設定できないので（9.5.2 の use_sprint_endpoint）、**列挙する用途が無い**
// ——読むだけなら pb_get_task の応答が sprint: {id, name} を返している。
func callListTags(h *Handler, r *http.Request, key string, args json.RawMessage) (toolResult, *rpcError) {
	// **引数を取らない他の2件（pb_get_project / pb_list_docs）と形を揃える。**
	// ここだけ素通しにすると、オブジェクトでない arguments の扱いが1件だけ違う。
	if rpcErr := requireObjectArgs(args); rpcErr != nil {
		return toolResult{}, rpcErr
	}
	res, err := h.getREST(r, projectPath(key)+"/tags", nil)
	return passThrough(r, res, err)
}
