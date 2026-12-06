package v1

// ロール × 情報の種類の表（Design.md 6.4.7、ApiDesign.md 5.9、DbDesign.md 6.38）。
//
// 表は組み込みロール（role_permission）からの差分（project_role_override）として持つ。
// **列と段階の定義はここに持ち、GET の応答で画面へ渡す**——画面に写しを持たせない。

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/boyaki-machine/project-backyard/server/internal/audit"
	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// roleTableLevel は列の1段階。permissions はその段階が持つ権限キーの全部である。
type roleTableLevel struct {
	Key         string   `json:"key"`
	Label       string   `json:"label"`
	Permissions []string `json:"permissions"`
}

// roleTableColumn は表の1列（情報の種類）。levels は低い順。
type roleTableColumn struct {
	Key    string           `json:"key"`
	Label  string           `json:"label"`
	Levels []roleTableLevel `json:"levels"`
	// RequiresTicketView は、チケットが「見る」以上でないと最低の段階より上にできない列か
	// （Design.md 6.4.7 の組み合わせの検査）。画面はこれを読んで選択肢を絞る。
	RequiresTicketView bool `json:"requires_ticket_view"`
	// CappedBy は、段階がその列の段階を超えられない列のキー（文書の区分。Design.md 6.4.7）。
	// 文書の口は doc.view / doc.edit を宣言しているので、一般より上の段階は届かない。
	CappedBy string `json:"capped_by,omitempty"`
	// PackDocuments は文書の列だけに付く。その区分でコンテキストパックに載る文書の件数で、
	// 画面が憲章を隠すときの警告に使う（Design.md 6.4.8）。応答のたびに数える。
	PackDocuments *int `json:"pack_documents,omitempty"`
	// docClass は文書の列が表す区分（doc_classification.go）。
	docClass string
}

// roleTableColumnDoc は「文書（一般）」の列のキー。内部・限定の列の上限になる。
const roleTableColumnDoc = "doc"

// docLevels は文書の区分の列の段階。
func docLevels(c docClass) []roleTableLevel {
	return []roleTableLevel{
		{Key: "none", Label: "なし", Permissions: []string{}},
		{Key: "view", Label: "見る", Permissions: []string{c.View}},
		{Key: "edit", Label: "編集", Permissions: []string{c.View, c.Edit}},
	}
}

// roleTableColumnTicket は「チケット」の列のキー。組み合わせの検査（Design.md 6.4.7）が使う。
const roleTableColumnTicket = "ticket"

var ticketEditPermissions = []string{
	"ticket.view", "ticket.edit", "ticket.transition", "ticket.self_edit",
	"ticket.reference.edit", "comment.create", "comment.edit_own",
}

// roleTableColumns は Design.md 6.4.7 の表である。**列を足すときは設計文書の表も直す。**
var roleTableColumns = []roleTableColumn{
	{Key: roleTableColumnTicket, Label: "チケット", Levels: []roleTableLevel{
		{Key: "none", Label: "なし", Permissions: []string{}},
		{Key: "view", Label: "見る", Permissions: []string{"ticket.view"}},
		{Key: "edit", Label: "編集", Permissions: ticketEditPermissions},
	}},
	{Key: "ticket_create", Label: "起票", RequiresTicketView: true, Levels: []roleTableLevel{
		{Key: "off", Label: "不可", Permissions: []string{}},
		{Key: "on", Label: "可", Permissions: []string{"ticket.create"}},
	}},
	{Key: "plan", Label: "予定・計画", RequiresTicketView: true, Levels: []roleTableLevel{
		{Key: "none", Label: "なし", Permissions: []string{}},
		{Key: "view", Label: "見る", Permissions: []string{"plan.view"}},
		{Key: "edit", Label: "編集", Permissions: []string{"plan.view", "ticket.plan.edit", "schedule_baseline.create"}},
	}},
	{Key: "analytics", Label: "進捗分析", Levels: []roleTableLevel{
		{Key: "none", Label: "なし", Permissions: []string{}},
		{Key: "view", Label: "見る", Permissions: []string{"analytics.view"}},
	}},
	{Key: "activity", Label: "活動履歴", RequiresTicketView: true, Levels: []roleTableLevel{
		{Key: "none", Label: "なし", Permissions: []string{}},
		{Key: "view", Label: "見る", Permissions: []string{"activity.view"}},
	}},
	{Key: roleTableColumnDoc, Label: "文書（一般）", Levels: docLevels(docClasses[0]), docClass: docClasses[0].Key},
	{Key: "doc_internal", Label: "文書（内部）", Levels: docLevels(docClasses[1]),
		CappedBy: roleTableColumnDoc, docClass: docClasses[1].Key},
	{Key: "doc_restricted", Label: "文書（限定）", Levels: docLevels(docClasses[2]),
		CappedBy: roleTableColumnDoc, docClass: docClasses[2].Key},
	{Key: "agent", Label: "エージェントを使う", RequiresTicketView: true, Levels: []roleTableLevel{
		{Key: "off", Label: "不可", Permissions: []string{}},
		{Key: "on", Label: "可", Permissions: []string{"agent.run"}},
	}},
}

// roleTableRows は表の行（Design.md 6.4.7）。評価者は載せない。
var roleTableRows = []string{roleProjectOwner, "project_manager", "project_member", "project_viewer"}

// roleTableOwnerRowPermission はオーナーの行を変えるのに要る権限。**役割の名前で判定しない**
// （Design.md 6.4.5）。持つのはオーナーと pb_administrator で、PM は持たない。
const roleTableOwnerRowPermission = "project.edit"

func (c roleTableColumn) keys() []string {
	var out []string
	for _, l := range c.Levels {
		for _, p := range l.Permissions {
			if !slices.Contains(out, p) {
				out = append(out, p)
			}
		}
	}
	return out
}

// levelIndex は段階の高さ（低い順の位置）。知らない段階は -1。
func (c roleTableColumn) levelIndex(key string) int {
	return slices.IndexFunc(c.Levels, func(l roleTableLevel) bool { return l.Key == key })
}

func roleTableColumnOf(key string) (roleTableColumn, bool) {
	i := slices.IndexFunc(roleTableColumns, func(c roleTableColumn) bool { return c.Key == key })
	if i < 0 {
		return roleTableColumn{}, false
	}
	return roleTableColumns[i], true
}

func (c roleTableColumn) level(key string) (roleTableLevel, bool) {
	for _, l := range c.Levels {
		if l.Key == key {
			return l, true
		}
	}
	return roleTableLevel{}, false
}

// levelOf は権限の集合が満たす最も高い段階を返す（Design.md 6.4.7）。
func (c roleTableColumn) levelOf(perms []string) string {
	best := c.Levels[0].Key
	for _, l := range c.Levels {
		ok := true
		for _, p := range l.Permissions {
			if !slices.Contains(perms, p) {
				ok = false
				break
			}
		}
		if ok {
			best = l.Key
		}
	}
	return best
}

func cellsOf(perms []string) map[string]string {
	out := make(map[string]string, len(roleTableColumns))
	for _, c := range roleTableColumns {
		out[c.Key] = c.levelOf(perms)
	}
	return out
}

type roleTableRow struct {
	RoleKey     string            `json:"role_key"`
	DisplayName string            `json:"display_name"`
	Editable    bool              `json:"editable"`
	Cells       map[string]string `json:"cells"`
	Defaults    map[string]string `json:"defaults"`
}

type roleTableView struct {
	Columns []roleTableColumn `json:"columns"`
	Rows    []roleTableRow    `json:"rows"`
}

// roleRowEditable は呼び出し元がその行を変えられるか（Design.md 6.4.7）。
func roleRowEditable(caller *auth.ProjectAuthz, role string) bool {
	if role == roleProjectOwner {
		return auth.HasPermission(caller.Permissions, roleTableOwnerRowPermission)
	}
	return true
}

func buildRoleTable(ctx context.Context, q gen.Querier, caller *auth.ProjectAuthz) (roleTableView, error) {
	roles, err := q.ListRoles(ctx, "project")
	if err != nil {
		return roleTableView{}, fmt.Errorf("ロールの一覧を読めない: %w", err)
	}
	names := map[string]string{}
	for _, r := range roles {
		names[r.Key] = r.DisplayName
	}
	counts, err := q.CountPackDocumentsByClassification(ctx, pgtype.Text{String: caller.ProjectID, Valid: true})
	if err != nil {
		return roleTableView{}, fmt.Errorf("区分ごとの憲章の件数を読めない: %w", err)
	}
	view := roleTableView{Columns: make([]roleTableColumn, len(roleTableColumns))}
	copy(view.Columns, roleTableColumns)
	for i, c := range view.Columns {
		if c.docClass == "" {
			continue
		}
		n := 0
		for _, row := range counts {
			if row.Classification == c.docClass {
				n = int(row.N)
			}
		}
		view.Columns[i].PackDocuments = &n
	}
	for _, role := range roleTableRows {
		builtin, err := q.ListRolePermissions(ctx, role)
		if err != nil {
			return roleTableView{}, fmt.Errorf("ロール %q の権限を読めない: %w", role, err)
		}
		effective, err := q.ListProjectRolePermissions(ctx, gen.ListProjectRolePermissionsParams{
			ProjectID: caller.ProjectID, RoleKey: role,
		})
		if err != nil {
			return roleTableView{}, fmt.Errorf("ロール %q のプロジェクトでの権限を読めない: %w", role, err)
		}
		view.Rows = append(view.Rows, roleTableRow{
			RoleKey: role, DisplayName: names[role], Editable: roleRowEditable(caller, role),
			Cells: cellsOf(effective), Defaults: cellsOf(builtin),
		})
	}
	return view, nil
}

// getRoleTable は GET /projects/:key/role-table（ApiDesign.md 5.9.1）。
func (h *handler) getRoleTable(w http.ResponseWriter, r *http.Request) {
	caller := auth.ProjectAuthzFromContext(r.Context(), chi.URLParam(r, "key"))
	if caller == nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(errors.New("表の口が認可ミドルウェアを通っていない")))
		return
	}
	view, err := buildRoleTable(r.Context(), h.q, caller)
	if err != nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(err))
		return
	}
	WriteJSON(w, http.StatusOK, view)
}

type roleTableRequest struct {
	Cells map[string]string `json:"cells"`
}

// putRoleTableRow は PUT /projects/:key/role-table/:role_key（ApiDesign.md 5.9.2）。
// **1行を丸ごと置き換える。** 送らない列は組み込みのまま（その列の差分を消す）。
func (h *handler) putRoleTableRow(w http.ResponseWriter, r *http.Request) {
	key := chi.URLParam(r, "key")
	role := chi.URLParam(r, "role_key")
	caller := auth.ProjectAuthzFromContext(r.Context(), key)
	if caller == nil || h.tx == nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(errors.New("表の口が認可ミドルウェアかトランザクションを通っていない")))
		return
	}
	if !slices.Contains(roleTableRows, role) {
		apierr.Write(w, r, apierr.New(apierr.NotFound).WithMessage("表にそのロールの行はありません"))
		return
	}
	var req roleTableRequest
	if e := decodeJSON(r, &req); e != nil {
		apierr.Write(w, r, e)
		return
	}
	if e := validateRoleTableCells(req.Cells); e != nil {
		apierr.Write(w, r, e)
		return
	}
	if !roleRowEditable(caller, role) {
		apierr.Write(w, r, apierr.New(apierr.Forbidden).
			WithMessage("オーナーの行は、プロジェクト設定を変えられる人だけが変更できます"))
		return
	}

	ctx := r.Context()
	rec := audit.FromRequest(r)
	p := auth.PrincipalFromContext(ctx)
	var view roleTableView
	err := h.tx.RunInTx(ctx, func(q gen.Querier) error {
		builtin, err := q.ListRolePermissions(ctx, role)
		if err != nil {
			return fmt.Errorf("ロール %q の権限を読めない: %w", role, err)
		}
		current, err := q.ListProjectRolePermissions(ctx, gen.ListProjectRolePermissionsParams{
			ProjectID: caller.ProjectID, RoleKey: role,
		})
		if err != nil {
			return fmt.Errorf("ロール %q のプロジェクトでの権限を読めない: %w", role, err)
		}
		before := cellsOf(current)

		// 送らない列は組み込みのまま。
		target := cellsOf(builtin)
		for col, lv := range req.Cells {
			target[col] = lv
		}
		capUnsentColumns(target, req.Cells)
		if e := checkRoleTableCombination(target); e != nil {
			return e
		}

		var allKeys []string
		var grants, denies []string
		var denied []string // 付与の上限で変えられない列
		for _, c := range roleTableColumns {
			lv, _ := c.level(target[c.Key])
			for _, k := range c.keys() {
				allKeys = append(allKeys, k)
				want := slices.Contains(lv.Permissions, k)
				inBuiltin := slices.Contains(builtin, k)
				switch {
				case want && !inBuiltin:
					grants = append(grants, k)
				case !want && inBuiltin:
					denies = append(denies, k)
				}
				// **付与の上限**（Design.md 6.4.3・6.4.7）：変えて増える・減るキーを呼び出し元が持つこと。
				if want != slices.Contains(current, k) && !auth.HasPermission(caller.Permissions, k) &&
					!slices.Contains(denied, c.Label) {
					denied = append(denied, c.Label)
				}
			}
		}
		if len(denied) > 0 {
			return apierr.New(apierr.Forbidden).
				WithMessage("あなたが持たない権限を含むため、次の列を変えられません: " + strings.Join(denied, "・"))
		}

		if err := q.DeleteProjectRoleOverrides(ctx, gen.DeleteProjectRoleOverridesParams{
			ProjectID: caller.ProjectID, RoleKey: role, PermissionKeys: allKeys,
		}); err != nil {
			return fmt.Errorf("差分を消せない: %w", err)
		}
		var by pgtype.Text
		if p != nil {
			by = pgtype.Text{String: p.ActorID, Valid: true}
		}
		for _, set := range []struct {
			keys   []string
			effect string
		}{{grants, "grant"}, {denies, "deny"}} {
			for _, k := range set.keys {
				if err := q.InsertProjectRoleOverride(ctx, gen.InsertProjectRoleOverrideParams{
					ProjectID: caller.ProjectID, RoleKey: role, PermissionKey: k,
					Effect: set.effect, UpdatedBy: by,
				}); err != nil {
					return fmt.Errorf("差分を置けない: %w", err)
				}
			}
		}

		if !sameCells(before, target) {
			if err := rec.Record(ctx, q, audit.Entry{
				Action: audit.ProjectRoleTableUpdate, Result: audit.Success,
				TargetType: "project", TargetID: caller.ProjectID,
				Detail: map[string]any{
					"project_key": key, "role_key": role,
					"before": before, "after": target,
				},
			}); err != nil {
				return err
			}
		}

		// 応答の editable と上限の材料は呼び出し元の権限で、同じ要求の中では変わらない。
		view, err = buildRoleTable(ctx, q, caller)
		return err
	})
	if err != nil {
		var apiErr *apierr.Error
		if errors.As(err, &apiErr) {
			apierr.Write(w, r, apiErr)
			return
		}
		apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(err))
		return
	}
	WriteJSON(w, http.StatusOK, view)
}

// validateRoleTableCells は知らない列・段階を 422 にする。
func validateRoleTableCells(cells map[string]string) *apierr.Error {
	var details []apierr.Detail
	for col, lv := range cells {
		i := slices.IndexFunc(roleTableColumns, func(c roleTableColumn) bool { return c.Key == col })
		if i < 0 {
			details = append(details, apierr.Detail{Field: "cells." + col, Code: "invalid", Message: "知らない列です"})
			continue
		}
		if _, ok := roleTableColumns[i].level(lv); !ok {
			details = append(details, apierr.Detail{Field: "cells." + col, Code: "invalid", Message: "知らない段階です"})
		}
	}
	if len(details) == 0 {
		return nil
	}
	slices.SortFunc(details, func(a, b apierr.Detail) int { return strings.Compare(a.Field, b.Field) })
	return apierr.New(apierr.ValidationFailed).WithDetails(details...)
}

// checkRoleTableCombination は組み合わせの検査（Design.md 6.4.7）。
func checkRoleTableCombination(target map[string]string) *apierr.Error {
	var details []apierr.Detail
	// 文書（内部）・文書（限定）は、文書（一般）より高い段階にできない（Design.md 6.4.7）。
	for _, c := range roleTableColumns {
		if c.CappedBy == "" {
			continue
		}
		capCol, _ := roleTableColumnOf(c.CappedBy)
		if c.levelIndex(target[c.Key]) > capCol.levelIndex(target[c.CappedBy]) {
			details = append(details, apierr.Detail{
				Field: "cells." + c.Key, Code: "exceeds_capped_by",
				Message: c.Label + "は、" + capCol.Label + "より高い段階にできません",
			})
		}
	}
	if target[roleTableColumnTicket] != "none" {
		if len(details) == 0 {
			return nil
		}
		return apierr.New(apierr.ValidationFailed).WithDetails(details...)
	}
	for _, c := range roleTableColumns {
		// 書けて見られない組は応答から漏れを作り、見るだけの組は何も見えない設定になる。
		// 進捗分析と文書は独立（Design.md 6.4.7）。
		if !c.RequiresTicketView {
			continue
		}
		if target[c.Key] != c.Levels[0].Key {
			details = append(details, apierr.Detail{
				Field: "cells." + c.Key, Code: "requires_ticket_view",
				Message: c.Label + "は、チケットを見られるロールにだけ許せます",
			})
		}
	}
	if len(details) == 0 {
		return nil
	}
	return apierr.New(apierr.ValidationFailed).WithDetails(details...)
}

// capUnsentColumns は、送られなかった列が上限の列（capped_by）を超えるとき、上限まで下げる
// （ApiDesign.md 5.9.2）。送らない列は組み込みに戻るので、一般だけを下げた要求が、送って
// いない内部・限定の組み込みの段階で 422 にならないようにする。**送った列は下げない**
// ——明示した組み合わせの誤りは checkRoleTableCombination が 422 で知らせる。
func capUnsentColumns(target, sent map[string]string) {
	for _, c := range roleTableColumns {
		if c.CappedBy == "" {
			continue
		}
		if _, ok := sent[c.Key]; ok {
			continue
		}
		capCol, _ := roleTableColumnOf(c.CappedBy)
		if i := capCol.levelIndex(target[c.CappedBy]); i >= 0 && c.levelIndex(target[c.Key]) > i {
			target[c.Key] = c.Levels[i].Key
		}
	}
}

func sameCells(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}
