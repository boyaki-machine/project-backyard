package v1

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/store"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
	"github.com/boyaki-machine/project-backyard/server/internal/ulidgen"
)

// TestDocClassificationIntegration は文書の区分（Design.md 6.4.8、ApiDesign.md 10章、
// DbDesign.md 6.39）を実 DB とルート定義ごと確かめる。
func TestDocClassificationIntegration(t *testing.T) {
	url := os.Getenv("PB_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("PB_TEST_DATABASE_URL が未設定")
	}
	ctx := context.Background()
	pool, err := store.NewPool(ctx, url)
	if err != nil {
		t.Fatalf("DBに接続できない: %v", err)
	}
	t.Cleanup(pool.Close)
	q := gen.New(pool)
	r := routerWithDeps(Deps{Queries: q, Tx: store.NewTxRunner(pool)})

	uniq := strings.ToLower(ulidgen.New()[18:])
	adminEmail := "dclass-admin-" + uniq + "@example.com"
	seedUserWithRole(t, ctx, pool, q, ulidgen.New(), adminEmail, auth.SystemRoleAdministrator)
	admin := loginAs(t, r, adminEmail)
	seed := func(label string) (string, string) {
		id := ulidgen.New()
		email := "dclass-" + label + "-" + uniq + "@example.com"
		seedUserWithRole(t, ctx, pool, q, id, email, auth.SystemRoleNone)
		return id, loginAs(t, r, email)
	}
	ownerID, owner := seed("owner")
	memberID, member := seed("member")
	viewerID, viewer := seed("viewer")

	key := "dc-" + uniq[:6]
	if rec := postWithCookie(r, "/api/v1/projects", admin,
		fmt.Sprintf(`{"key":%q,"name":"文書の区分","workflow_template":"simple"}`, key)); rec.Code != http.StatusCreated {
		t.Fatalf("プロジェクトを作れない status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	t.Cleanup(func() {
		bg := context.Background()
		if _, err := pool.Exec(bg, `DELETE FROM audit_log WHERE detail->>'project_key' = $1`, key); err != nil {
			t.Errorf("監査ログの後始末に失敗した: %v", err)
		}
		if _, err := pool.Exec(bg, `DELETE FROM project WHERE key = $1`, key); err != nil {
			t.Errorf("プロジェクトの後始末に失敗した: %v", err)
		}
	})
	for id, role := range map[string]string{
		ownerID: "project_owner", memberID: "project_member", viewerID: "project_viewer",
	} {
		if rec := putWithCookie(r, "/api/v1/admin/users/"+id+"/memberships/"+key, admin,
			`{"roles":["`+role+`"]}`); rec.Code != http.StatusOK {
			t.Fatalf("所属を付けられない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
	}
	base := "/api/v1/projects/" + key
	docs := base + "/docs"

	create := func(t *testing.T, session, body string) string {
		t.Helper()
		rec := postWithCookie(r, docs, session, body)
		if rec.Code != http.StatusCreated {
			t.Fatalf("文書を作れない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var v struct {
			Classification string `json:"classification"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
		return v.Classification
	}
	// 一般の親の下に限定の子、内部の親の下に一般の子（親が見えなければ子も見えない）。
	create(t, owner, `{"slug":"pub","title":"一般の規約","pack_mode":"full","classification":"general"}`)
	create(t, owner, `{"slug":"kid","title":"一般の下の限定","parent_path":"pub","classification":"restricted"}`)
	create(t, owner, `{"slug":"inner","title":"内部のノウハウ","pack_mode":"full","classification":"internal"}`)
	create(t, owner, `{"slug":"kid","title":"内部の下の一般","parent_path":"inner","classification":"general"}`)
	create(t, owner, `{"slug":"secret","title":"限定のノウハウ","pack_mode":"full","classification":"restricted"}`)

	type listed struct {
		Classifications []struct {
			Key        string `json:"key"`
			HiddenFrom []struct {
				RoleKey string `json:"role_key"`
			} `json:"hidden_from"`
		} `json:"classifications"`
		DefaultClassification string `json:"default_classification"`
		Items                 []struct {
			Path           string `json:"path"`
			Classification string `json:"classification"`
			Children       []struct {
				Path string `json:"path"`
			} `json:"children"`
		} `json:"items"`
	}
	list := func(t *testing.T, session string) (listed, []string) {
		t.Helper()
		rec := getWithCookie(r, docs+"?outline=1", session)
		if rec.Code != http.StatusOK {
			t.Fatalf("目次 status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var v listed
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
		var paths []string
		for _, it := range v.Items {
			paths = append(paths, it.Path)
			for _, c := range it.Children {
				paths = append(paths, c.Path)
			}
		}
		return v, paths
	}
	hasAll := func(t *testing.T, who string, got []string, want ...string) {
		t.Helper()
		for _, p := range want {
			if !slices.Contains(got, p) {
				t.Errorf("%s の目次に %s が無い: %v", who, p, got)
			}
		}
	}
	hasNone := func(t *testing.T, who string, got []string, hidden ...string) {
		t.Helper()
		for _, p := range hidden {
			if slices.Contains(got, p) {
				t.Errorf("%s の目次に見えないはずの %s がある: %v", who, p, got)
			}
		}
	}

	t.Run("区分で閲覧を外したロールは、目次・本文・章・履歴のどれでも見られない", func(t *testing.T) {
		_, ownerPaths := list(t, owner)
		hasAll(t, "オーナー", ownerPaths, "pub", "pub/kid", "inner", "inner/kid", "secret")

		_, memberPaths := list(t, member)
		hasAll(t, "メンバー", memberPaths, "pub", "inner", "inner/kid")
		hasNone(t, "メンバー", memberPaths, "pub/kid", "secret")

		_, viewerPaths := list(t, viewer)
		hasAll(t, "閲覧者", viewerPaths, "pub")
		// inner/kid は一般だが、親（内部）が見えないので見えない
		hasNone(t, "閲覧者", viewerPaths, "pub/kid", "inner", "inner/kid", "secret")

		for _, c := range []struct {
			session, who, path string
		}{
			{viewer, "閲覧者", "/inner"}, {viewer, "閲覧者", "/inner/kid"}, {viewer, "閲覧者", "/inner/_revisions"},
			{viewer, "閲覧者", "/secret?section=" + "x"}, {member, "メンバー", "/secret"},
			{member, "メンバー", "/pub/kid"}, {member, "メンバー", "/secret/_revisions/1"},
		} {
			rec := getWithCookie(r, docs+c.path, c.session)
			if rec.Code != http.StatusNotFound {
				t.Errorf("%s が %s を読めた status = %d, want 404（body=%s）", c.who, c.path, rec.Code, rec.Body.String())
			}
		}
		// 通る側：見える文書は読める
		if rec := getWithCookie(r, docs+"/inner/kid", member); rec.Code != http.StatusOK {
			t.Errorf("メンバーが inner/kid を読めない status = %d", rec.Code)
		}
		if rec := getWithCookie(r, docs+"/secret", owner); rec.Code != http.StatusOK {
			t.Errorf("オーナーが secret を読めない status = %d", rec.Code)
		}
	})

	t.Run("目次の区分の一覧に、見られないロールが出る", func(t *testing.T) {
		v, _ := list(t, member)
		if v.DefaultClassification != "general" {
			t.Errorf("default_classification = %q, want general", v.DefaultClassification)
		}
		hidden := map[string][]string{}
		for _, c := range v.Classifications {
			for _, h := range c.HiddenFrom {
				hidden[c.Key] = append(hidden[c.Key], h.RoleKey)
			}
		}
		want := map[string][]string{
			"internal":   {"project_viewer"},
			"restricted": {"project_member", "project_viewer"},
		}
		for k, roles := range want {
			if !slices.Equal(hidden[k], roles) {
				t.Errorf("%s の hidden_from = %v, want %v", k, hidden[k], roles)
			}
		}
		if len(hidden["general"]) != 0 {
			t.Errorf("一般の hidden_from = %v, want []", hidden["general"])
		}
	})

	t.Run("区分を変えるには元と先の両方の編集権限が要り、変更は監査ログに残る", func(t *testing.T) {
		// メンバーは限定の編集権限を持たないので、限定へは移せない
		rec := patchProjectWithCookie(r, docs+"/inner", member, `"1"`, `{"classification":"restricted"}`)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("メンバーが限定へ移せた status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
		}
		// 閲覧者は一般の文書も書けない（区分の編集権限が無い。ルートの doc.edit で止まる）
		if rec := patchProjectWithCookie(r, docs+"/pub", viewer, `"1"`, `{"classification":"internal"}`); rec.Code != http.StatusForbidden {
			t.Errorf("閲覧者が区分を変えられた status = %d", rec.Code)
		}
		// 通る側：メンバーが一般→内部へ移す
		rec = patchProjectWithCookie(r, docs+"/pub", member, `"1"`, `{"classification":"internal"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("メンバーが内部へ移せない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var before, after string
		if err := pool.QueryRow(ctx,
			`SELECT detail->>'before', detail->>'after' FROM audit_log
			  WHERE action = 'doc.classification.update' AND detail->>'project_key' = $1 AND detail->>'path' = 'pub'`,
			key).Scan(&before, &after); err != nil {
			t.Fatalf("監査ログに doc.classification.update が無い: %v", err)
		}
		if before != "general" || after != "internal" {
			t.Errorf("監査ログの前後 = %s → %s, want general → internal", before, after)
		}
		// 閲覧者から見えなくなる
		if _, paths := list(t, viewer); slices.Contains(paths, "pub") {
			t.Errorf("内部へ移した pub が閲覧者の目次に残る: %v", paths)
		}
		// 変わらない保存では記録しない
		if rec := patchProjectWithCookie(r, docs+"/pub", member, `"2"`, `{"classification":"internal"}`); rec.Code != http.StatusOK {
			t.Fatalf("同じ区分の保存 status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log
			 WHERE action = 'doc.classification.update' AND detail->>'project_key' = $1`, key).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Errorf("監査ログ = %d 行, want 1（変わらない保存では増えない）", n)
		}
	})

	t.Run("配下に書けない文書があると削除できない", func(t *testing.T) {
		// pub の下には限定の kid がある。メンバーには見えない
		rec := deleteWithCookie(r, docs+"/pub", member)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("見えない子を巻き込んで消せた status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
		}
		if rec := getWithCookie(r, docs+"/pub/kid", owner); rec.Code != http.StatusOK {
			t.Errorf("限定の子が消えている status = %d", rec.Code)
		}
	})

	t.Run("新しい文書にはプロジェクトの既定の区分が付き、書けない区分では作れない", func(t *testing.T) {
		var version int
		if err := pool.QueryRow(ctx, `SELECT version FROM project WHERE key = $1`, key).Scan(&version); err != nil {
			t.Fatal(err)
		}
		rec := patchProjectWithCookie(r, base, owner, fmt.Sprintf(`"%d"`, version),
			`{"default_doc_classification":"restricted"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("既定の区分を変えられない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), `"default_doc_classification":"restricted"`) {
			t.Errorf("応答に既定の区分が無い: %s", rec.Body.String())
		}
		if got := create(t, owner, `{"slug":"new-owner","title":"既定で作る"}`); got != "restricted" {
			t.Errorf("既定の区分 = %q, want restricted", got)
		}
		// メンバーは限定を書けないので、既定のままでは作れない
		rec = postWithCookie(r, docs, member, `{"slug":"new-member","title":"メンバーが作る"}`)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "区分を選んでください") {
			t.Errorf("メンバーが既定（限定）で作れた／文言が違う status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		if got := create(t, member, `{"slug":"new-member","title":"メンバーが作る","classification":"internal"}`); got != "internal" {
			t.Errorf("区分を選んで作った文書 = %q, want internal", got)
		}
		// 知らない値は 422
		if rec := patchProjectWithCookie(r, base, owner, fmt.Sprintf(`"%d"`, version+1),
			`{"default_doc_classification":"secret"}`); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("知らない既定の区分 status = %d, want 422", rec.Code)
		}
	})

	t.Run("表で区分の列を変えると、すぐ見え方が変わる", func(t *testing.T) {
		// 一般より高い段階は 422
		rec := putWithCookie(r, base+"/role-table/project_member", owner,
			`{"cells":{"doc":"view","doc_internal":"edit"}}`)
		if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "exceeds_capped_by") {
			t.Fatalf("一般を超える段階が通った status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		// 送らなかった内部・限定は、一般の段階まで下がる（ApiDesign.md 5.9.2）
		rec = putWithCookie(r, base+"/role-table/project_member", owner, `{"cells":{"doc":"view"}}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("一般だけを下げられない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var capped struct {
			Rows []struct {
				RoleKey string            `json:"role_key"`
				Cells   map[string]string `json:"cells"`
			} `json:"rows"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &capped); err != nil {
			t.Fatal(err)
		}
		for _, row := range capped.Rows {
			if row.RoleKey == "project_member" && (row.Cells["doc_internal"] != "view" || row.Cells["doc_restricted"] != "none") {
				t.Errorf("メンバーの内部・限定 = %s・%s, want view・none", row.Cells["doc_internal"], row.Cells["doc_restricted"])
			}
		}
		if rec := putWithCookie(r, base+"/role-table/project_member", owner, `{"cells":{}}`); rec.Code != http.StatusOK {
			t.Fatalf("既定に戻せない status = %d", rec.Code)
		}

		// 憲章の件数が列に載る（限定で掲載方法が「載せない」以外）。期待値は DB から数える
		var wantPack int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM document d JOIN project p ON p.id = d.project_id
			 WHERE p.key = $1 AND d.classification = 'restricted' AND d.pack_mode <> 'none'`, key).Scan(&wantPack); err != nil {
			t.Fatal(err)
		}
		if wantPack < 1 {
			t.Fatalf("試験の前提：限定の憲章が無い")
		}
		rec = getWithCookie(r, base+"/role-table", owner)
		var tbl struct {
			Columns []struct {
				Key           string `json:"key"`
				CappedBy      string `json:"capped_by"`
				PackDocuments *int   `json:"pack_documents"`
			} `json:"columns"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &tbl); err != nil {
			t.Fatal(err)
		}
		for _, c := range tbl.Columns {
			switch c.Key {
			case "doc_restricted":
				if c.PackDocuments == nil || *c.PackDocuments != wantPack || c.CappedBy != "doc" {
					t.Errorf("doc_restricted = %+v（pack_documents %v）, want %d, capped_by doc", c, c.PackDocuments, wantPack)
				}
			case "ticket":
				if c.PackDocuments != nil {
					t.Errorf("文書でない列に pack_documents がある: %+v", c)
				}
			}
		}
		// メンバーに限定の閲覧を許すと見える。既定に戻すと見えない
		if rec := putWithCookie(r, base+"/role-table/project_member", owner,
			`{"cells":{"doc_restricted":"view"}}`); rec.Code != http.StatusOK {
			t.Fatalf("限定の閲覧を許せない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		if _, paths := list(t, member); !slices.Contains(paths, "secret") {
			t.Errorf("限定の閲覧を許したのに secret が見えない: %v", paths)
		}
		if rec := putWithCookie(r, base+"/role-table/project_member", owner, `{"cells":{}}`); rec.Code != http.StatusOK {
			t.Fatalf("既定に戻せない status = %d", rec.Code)
		}
		if _, paths := list(t, member); slices.Contains(paths, "secret") {
			t.Errorf("既定に戻したのに secret が見える: %v", paths)
		}
	})
}
