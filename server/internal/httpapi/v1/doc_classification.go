package v1

// 文書の区分（Design.md 6.4.8、ApiDesign.md 10章、DbDesign.md 6.39）。
//
// **文書は区分を1つ持ち、区分ごとの閲覧・編集をロールの権限で決める。** 一般の区分は
// doc.view / doc.edit を兼ねる——文書の口の入口（ルートの宣言）でもあるためで、
// 内部・限定を読むにも doc.view が要る。
//
// **判定はここに集める。** 読む口はすべて loadDocTree を通り、見えない文書（と、その
// 配下）は木から外れる。見えない文書は 404 で返し、目次とパックからは黙って消える。

import (
	"context"
	"fmt"
	"slices"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// docClass は区分の1つ。View / Edit はその区分の閲覧・編集の権限キー。
type docClass struct {
	Key   string
	Label string
	View  string
	Edit  string
}

const docClassGeneral = "general"

// docClasses は Design.md 6.4.8 の表である。**区分を足すときは DDL の CHECK・設計文書・
// 表の列（role_table.go）も直す。**
var docClasses = []docClass{
	{Key: docClassGeneral, Label: "一般", View: "doc.view", Edit: "doc.edit"},
	{Key: "internal", Label: "内部", View: "doc.internal.view", Edit: "doc.internal.edit"},
	{Key: "restricted", Label: "限定", View: "doc.restricted.view", Edit: "doc.restricted.edit"},
}

func docClassOf(key string) (docClass, bool) {
	i := slices.IndexFunc(docClasses, func(c docClass) bool { return c.Key == key })
	if i < 0 {
		return docClass{}, false
	}
	return docClasses[i], true
}

// canViewDocClass は区分の文書を読めるか。**知らない区分は読めない**（閉じる側に倒す）。
// 一般の閲覧（doc.view）は文書の口の入口なので、どの区分にも要る。
func canViewDocClass(perms []string, key string) bool {
	c, ok := docClassOf(key)
	return ok && auth.HasPermission(perms, "doc.view") && auth.HasPermission(perms, c.View)
}

// canEditDocClass は区分の文書を書けるか。読めることと、一般の編集（口の入口）を含む。
func canEditDocClass(perms []string, key string) bool {
	c, ok := docClassOf(key)
	return ok && canViewDocClass(perms, key) &&
		auth.HasPermission(perms, "doc.edit") && auth.HasPermission(perms, c.Edit)
}

func docClassLabel(key string) string {
	if c, ok := docClassOf(key); ok {
		return c.Label
	}
	return key
}

// visibleDocTree は全文書の木から、読める文書だけの木を作る（Design.md 6.4.8）。
//
// **親が見えない文書は子も見えない。** パス（rules/naming）から親の slug が漏れない
// ようにするためである。並びは元の行の順のまま絞るので、buildDocTree の
// 「届いた順をそのまま使う」が保たれる。
func visibleDocTree(rows []gen.ListDocumentTreeRow, perms []string) *docTree {
	full := buildDocTree(rows)
	keep := make(map[string]bool, len(rows))
	var walk func(n *docNode)
	walk = func(n *docNode) {
		if !canViewDocClass(perms, n.row.Classification) {
			return
		}
		keep[n.row.ID] = true
		for _, c := range n.children {
			walk(c)
		}
	}
	for _, n := range full.roots {
		walk(n)
	}
	visible := make([]gen.ListDocumentTreeRow, 0, len(keep))
	for _, row := range rows {
		if keep[row.ID] {
			visible = append(visible, row)
		}
	}
	t := buildDocTree(visible)
	t.full = full
	return t
}

// subtreeEditable は文書と、見えないものを含むすべての子孫を書けるか。削除が使う
// （部分木ごと消えるので、見えない子孫を巻き込んで消さない）。
func (t *docTree) subtreeEditable(id string, perms []string) bool {
	n := t.full.byID[id]
	if n == nil {
		return false
	}
	var ok func(n *docNode) bool
	ok = func(n *docNode) bool {
		if !canEditDocClass(perms, n.row.Classification) {
			return false
		}
		for _, c := range n.children {
			if !ok(c) {
				return false
			}
		}
		return true
	}
	return ok(n)
}

// docClassificationView は目次の応答の classifications[]（ApiDesign.md 10.2）。
type docClassificationView struct {
	Key        string            `json:"key"`
	Label      string            `json:"label"`
	HiddenFrom []docRoleNameView `json:"hidden_from"`
	// Editable は呼び出し元がこの区分の文書を編集できるか。画面が選べない区分を無効にする
	// （表示だけ。判定の正本は POST / PATCH）。
	Editable bool `json:"editable"`
}

type docRoleNameView struct {
	RoleKey     string `json:"role_key"`
	DisplayName string `json:"display_name"`
}

// buildDocClassifications は区分ごとに、このプロジェクトでその区分を見られないロールを
// 挙げる（表の行。表を反映した後）。画面が区分の選択肢と、憲章を隠すときの警告に使う。
func buildDocClassifications(
	ctx context.Context, q gen.Querier, projectID string, callerPerms []string,
) ([]docClassificationView, error) {
	roles, err := q.ListRoles(ctx, "project")
	if err != nil {
		return nil, fmt.Errorf("ロールの一覧を読めない: %w", err)
	}
	names := map[string]string{}
	for _, r := range roles {
		names[r.Key] = r.DisplayName
	}
	perms := map[string][]string{}
	for _, role := range roleTableRows {
		p, err := q.ListProjectRolePermissions(ctx, gen.ListProjectRolePermissionsParams{
			ProjectID: projectID, RoleKey: role,
		})
		if err != nil {
			return nil, fmt.Errorf("ロール %q のプロジェクトでの権限を読めない: %w", role, err)
		}
		perms[role] = p
	}
	out := make([]docClassificationView, 0, len(docClasses))
	for _, c := range docClasses {
		v := docClassificationView{Key: c.Key, Label: c.Label, HiddenFrom: []docRoleNameView{},
			Editable: canEditDocClass(callerPerms, c.Key)}
		for _, role := range roleTableRows {
			if !canViewDocClass(perms[role], c.Key) {
				v.HiddenFrom = append(v.HiddenFrom, docRoleNameView{RoleKey: role, DisplayName: names[role]})
			}
		}
		out = append(out, v)
	}
	return out, nil
}
