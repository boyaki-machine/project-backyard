package v1

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/store"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
	"github.com/boyaki-machine/project-backyard/server/internal/ulidgen"
)

// TestRoleTableIntegration はロール × 情報の種類の表（Design.md 6.4.7、ApiDesign.md 5.9、
// DbDesign.md 6.38）を実 DB とルート定義ごと確かめる。
func TestRoleTableIntegration(t *testing.T) {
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
	// 書けて見られないロール（表の外＝カスタムロールで作れる組）と、表の編集だけを持つロール
	writeOnlyRole := "test_writeonly_" + uniq
	tableOnlyRole := "test_tableonly_" + uniq
	seedRole := func(key string, perms ...string) {
		t.Helper()
		if _, err := pool.Exec(ctx,
			`INSERT INTO role (key, scope, display_name, description, is_builtin, sort_order)
			 VALUES ($1, 'project', $1, '結合テスト用', false, 999)`, key); err != nil {
			t.Fatalf("ロールを作れない: %v", err)
		}
		for _, p := range perms {
			if _, err := pool.Exec(ctx,
				`INSERT INTO role_permission (role_key, permission_key) VALUES ($1, $2)`, key, p); err != nil {
				t.Fatalf("role_permission を入れられない: %v", err)
			}
		}
	}
	seedRole(writeOnlyRole, "project.view", "ticket.create", "ticket.plan.edit", "doc.edit")
	seedRole(tableOnlyRole, "project.view", "role.manage")

	seed := func(label string) (string, string) {
		id := ulidgen.New()
		email := "rtable-" + label + "-" + uniq + "@example.com"
		seedUserWithRole(t, ctx, pool, q, id, email, auth.SystemRoleNone)
		return id, loginAs(t, r, email)
	}
	adminID := ulidgen.New()
	adminEmail := "rtable-admin-" + uniq + "@example.com"
	seedUserWithRole(t, ctx, pool, q, adminID, adminEmail, auth.SystemRoleAdministrator)
	admin := loginAs(t, r, adminEmail)
	ownerID, owner := seed("owner")
	pmID, pm := seed("pm")
	memberID, member := seed("member")
	viewerID, viewer := seed("viewer")
	writeOnlyID, writeOnly := seed("writeonly")
	tableOnlyID, tableOnly := seed("tableonly")

	newProject := func(t *testing.T, suffix string) (string, string) {
		t.Helper()
		key := "rt" + suffix + "-" + uniq[:5]
		if rec := postWithCookie(r, "/api/v1/projects", admin,
			fmt.Sprintf(`{"key":%q,"name":"ロールの表","workflow_template":"simple"}`, key)); rec.Code != http.StatusCreated {
			t.Fatalf("プロジェクトを作れない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var id string
		if err := pool.QueryRow(ctx, `SELECT id FROM project WHERE key = $1`, key).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return key, id
	}
	key, projectID := newProject(t, "a")
	otherKey, _ := newProject(t, "b")
	t.Cleanup(func() {
		bg := context.Background()
		for _, k := range []string{key, otherKey} {
			if _, err := pool.Exec(bg, `DELETE FROM audit_log WHERE detail->>'project_key' = $1`, k); err != nil {
				t.Errorf("監査ログの後始末に失敗した: %v", err)
			}
			if _, err := pool.Exec(bg, `DELETE FROM project WHERE key = $1`, k); err != nil {
				t.Errorf("プロジェクトの後始末に失敗した: %v", err)
			}
		}
		for _, role := range []string{writeOnlyRole, tableOnlyRole} {
			if _, err := pool.Exec(bg, `DELETE FROM role WHERE key = $1`, role); err != nil {
				t.Errorf("ロール %s の後始末に失敗した: %v", role, err)
			}
		}
	})
	base := "/api/v1/projects/" + key
	for _, k := range []string{key, otherKey} {
		for id, role := range map[string]string{
			ownerID: "project_owner", pmID: "project_manager", memberID: "project_member",
			viewerID: "project_viewer", writeOnlyID: writeOnlyRole, tableOnlyID: tableOnlyRole,
		} {
			if rec := putWithCookie(r, "/api/v1/admin/users/"+id+"/memberships/"+k, admin,
				`{"roles":["`+role+`"]}`); rec.Code != http.StatusOK {
				t.Fatalf("所属を付けられない status = %d（body=%s）", rec.Code, rec.Body.String())
			}
		}
	}
	seq, _ := createIntegrationTicket(t, r, admin, base, "表で絞るチケット")

	type tableRow struct {
		RoleKey  string            `json:"role_key"`
		Editable bool              `json:"editable"`
		Cells    map[string]string `json:"cells"`
		Defaults map[string]string `json:"defaults"`
	}
	type table struct {
		Columns []struct {
			Key string `json:"key"`
		} `json:"columns"`
		Rows []tableRow `json:"rows"`
	}
	readTable := func(t *testing.T, rec *httptest.ResponseRecorder) table {
		t.Helper()
		if rec.Code != http.StatusOK {
			t.Fatalf("表 status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var v table
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	row := func(v table, role string) tableRow {
		for _, rw := range v.Rows {
			if rw.RoleKey == role {
				return rw
			}
		}
		t.Fatalf("行 %s が無い", role)
		return tableRow{}
	}
	put := func(session, role, cells string) *httptest.ResponseRecorder {
		return putWithCookie(r, base+"/role-table/"+role, session, `{"cells":`+cells+`}`)
	}
	reset := func(t *testing.T, role string) {
		t.Helper()
		if rec := put(owner, role, `{}`); rec.Code != http.StatusOK {
			t.Fatalf("既定に戻せない status = %d（body=%s）", rec.Code, rec.Body.String())
		}
	}
	myPerms := func(t *testing.T, session, path string) []string {
		t.Helper()
		rec := getWithCookie(r, path, session)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s status = %d（body=%s）", path, rec.Code, rec.Body.String())
		}
		var v struct {
			MyPermissions []string `json:"my_permissions"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
		return v.MyPermissions
	}
	has := func(perms []string, p string) bool {
		for _, x := range perms {
			if x == p {
				return true
			}
		}
		return false
	}

	// ── 既定（行なし）─────────────────────────────────────────

	t.Run("既定は組み込みロールのままで、評価者は行に無い", func(t *testing.T) {
		v := readTable(t, getWithCookie(r, base+"/role-table", owner))
		if len(v.Columns) != len(roleTableColumns) || len(v.Rows) != 4 {
			t.Fatalf("列 %d・行 %d, want %d・4", len(v.Columns), len(v.Rows), len(roleTableColumns))
		}
		for _, rw := range v.Rows {
			if rw.RoleKey == "project_evaluator" {
				t.Error("評価者が行に出ている")
			}
			for col, lv := range rw.Cells {
				if rw.Defaults[col] != lv {
					t.Errorf("%s の %s が既定と違う（%s / %s）", rw.RoleKey, col, lv, rw.Defaults[col])
				}
			}
		}
		if got := row(v, "project_viewer").Cells; got["agent"] != "off" || got["ticket"] != "view" {
			t.Errorf("閲覧者の既定 = %v, want agent=off ticket=view", got)
		}
		if got := row(v, "project_member").Cells; got["ticket"] != "edit" || got["doc"] != "edit" || got["plan"] != "view" {
			t.Errorf("メンバーの既定 = %v", got)
		}
	})

	// ── 完了条件 30・80：オーナーと PM が編集でき、他は編集できない（role.manage）──

	t.Run("表の編集は role.manage で判定される", func(t *testing.T) {
		for name, s := range map[string]string{"member": member, "viewer": viewer} {
			if rec := getWithCookie(r, base+"/role-table", s); rec.Code != http.StatusForbidden {
				t.Errorf("%s の GET status = %d, want 403", name, rec.Code)
			}
			if rec := put(s, "project_viewer", `{"agent":"on"}`); rec.Code != http.StatusForbidden {
				t.Errorf("%s の PUT status = %d, want 403", name, rec.Code)
			}
		}
		// role.manage だけを持つロールは読める（オーナーや PM という名前で判定していない）
		readTable(t, getWithCookie(r, base+"/role-table", tableOnly))
		readTable(t, getWithCookie(r, base+"/role-table", pm))
	})

	// ── 完了条件 70：閲覧者のエージェントは既定で不可、プロジェクトごとに許可できる ──

	t.Run("閲覧者に「エージェントを使う」を許すと agent.run が効き、別プロジェクトには効かない", func(t *testing.T) {
		if has(myPerms(t, viewer, base), "agent.run") {
			t.Fatal("既定で閲覧者が agent.run を持っている")
		}
		v := readTable(t, put(owner, "project_viewer", `{"agent":"on"}`))
		if row(v, "project_viewer").Cells["agent"] != "on" {
			t.Fatalf("保存後の段階 = %v", row(v, "project_viewer").Cells)
		}
		if !has(myPerms(t, viewer, base), "agent.run") {
			t.Error("許したのに閲覧者が agent.run を持たない（GET /projects/:key）")
		}
		if has(myPerms(t, viewer, "/api/v1/projects/"+otherKey), "agent.run") {
			t.Error("別のプロジェクトにまで効いている")
		}
		// 実際の口（agent.run を要求する）でも効く：既定では 403、許した後は 403 でない
		// 人が呼ぶと権限を通った後は 204（フックの口なので何もしない。work_hold.go）
		if rec := postWithCookie(r, base+"/work-hold", viewer, `{}`); rec.Code != http.StatusNoContent {
			t.Errorf("許した後の work-hold status = %d, want 204（body=%s）", rec.Code, rec.Body.String())
		}
		reset(t, "project_viewer")
		if rec := postWithCookie(r, base+"/work-hold", viewer, `{}`); rec.Code != http.StatusForbidden {
			t.Errorf("既定に戻した後の work-hold status = %d, want 403", rec.Code)
		}
	})

	// ── 完了条件 20・60：表で外した閲覧・編集が拒否される ───────────────────

	t.Run("メンバーの起票・文書の編集・進捗分析を切り替えられ、外すと拒否される", func(t *testing.T) {
		if rec := put(owner, "project_member", `{"ticket_create":"off","doc":"view","analytics":"none"}`); rec.Code != http.StatusOK {
			t.Fatalf("status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		t.Cleanup(func() { reset(t, "project_member") })
		if rec := postWithCookie(r, base+"/tickets", member, `{"type":"task","title":"起票できないはず"}`); rec.Code != http.StatusForbidden {
			t.Errorf("起票 status = %d, want 403", rec.Code)
		}
		if rec := postWithCookie(r, base+"/docs", member, `{"path":"memo","title":"メモ","body_md":"x"}`); rec.Code != http.StatusForbidden {
			t.Errorf("文書の作成 status = %d, want 403", rec.Code)
		}
		if rec := getWithCookie(r, base+"/stats", member); rec.Code != http.StatusForbidden {
			t.Errorf("集計 status = %d, want 403", rec.Code)
		}
		// 外していないものは今までどおり
		if rec := getWithCookie(r, base+"/docs", member); rec.Code != http.StatusOK {
			t.Errorf("文書の閲覧 status = %d, want 200", rec.Code)
		}
		// 別のプロジェクトでは起票できる
		if rec := postWithCookie(r, "/api/v1/projects/"+otherKey+"/tickets", member, `{"type":"task","title":"別PJ"}`); rec.Code != http.StatusCreated {
			t.Errorf("別のプロジェクトの起票 status = %d, want 201（body=%s）", rec.Code, rec.Body.String())
		}
	})

	t.Run("閲覧者の予定・計画を「なし」にするとガントと依存が拒否される", func(t *testing.T) {
		if rec := put(owner, "project_viewer", `{"plan":"none"}`); rec.Code != http.StatusOK {
			t.Fatalf("status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		t.Cleanup(func() { reset(t, "project_viewer") })
		for _, path := range []string{base + "/tickets?view=gantt", fmt.Sprintf("%s/tickets/%d/links", base, seq)} {
			if rec := getWithCookie(r, path, viewer); rec.Code != http.StatusForbidden {
				t.Errorf("%s status = %d, want 403", path, rec.Code)
			}
		}
	})

	// ── 完了条件 40：付与の上限 ────────────────────────────────────

	t.Run("PM はオーナーの行を変えられない", func(t *testing.T) {
		v := readTable(t, getWithCookie(r, base+"/role-table", pm))
		if row(v, "project_owner").Editable {
			t.Error("PM から見てオーナーの行が editable")
		}
		if !row(v, "project_member").Editable {
			t.Error("PM から見てメンバーの行が editable でない")
		}
		if rec := put(pm, "project_owner", `{"doc":"view"}`); rec.Code != http.StatusForbidden {
			t.Errorf("status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
		}
		// 通る側：PM はメンバーの行を変えられる
		if rec := put(pm, "project_member", `{"analytics":"none"}`); rec.Code != http.StatusOK {
			t.Errorf("PM のメンバーの行 status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		reset(t, "project_member")
	})

	t.Run("PM は自分が持たない権限を付与も剥奪もできない", func(t *testing.T) {
		// オーナーが PM から文書の編集を外す
		if rec := put(owner, "project_manager", `{"doc":"view"}`); rec.Code != http.StatusOK {
			t.Fatalf("status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		t.Cleanup(func() { reset(t, "project_manager") })
		// 剥奪：メンバーの文書の編集（doc.edit）を外せない
		rec := put(pm, "project_member", `{"doc":"view"}`)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "文書") {
			t.Errorf("剥奪 status = %d, want 403 で列名「文書」（body=%s）", rec.Code, rec.Body.String())
		}
		// 付与：閲覧者に文書の編集を渡せない
		if rec := put(pm, "project_viewer", `{"doc":"edit"}`); rec.Code != http.StatusForbidden {
			t.Errorf("付与 status = %d, want 403", rec.Code)
		}
		// 持っている権限の列は変えられる
		if rec := put(pm, "project_viewer", `{"agent":"on"}`); rec.Code != http.StatusOK {
			t.Errorf("持つ権限の列 status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		reset(t, "project_viewer")
	})

	t.Run("所属の付与の上限も、表を反映したロールの権限で数える", func(t *testing.T) {
		// 閲覧者に文書の編集を許したプロジェクトでは、doc.edit を持たない人は閲覧者を付けられない
		if rec := put(owner, "project_viewer", `{"doc":"edit"}`); rec.Code != http.StatusOK {
			t.Fatalf("status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		if rec := put(owner, "project_manager", `{"doc":"view"}`); rec.Code != http.StatusOK {
			t.Fatalf("status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		t.Cleanup(func() { reset(t, "project_viewer"); reset(t, "project_manager") })
		rec := putWithCookie(r, base+"/members/"+tableOnlyID, pm, `{"roles":["project_viewer"]}`)
		if rec.Code != http.StatusForbidden {
			t.Errorf("status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
		}
	})

	// ── 組み合わせの検査と、書き込みの口の閲覧権限（Design.md 6.4.6・6.4.7）────────

	t.Run("チケットが「なし」の行に起票・予定・活動履歴・エージェントは許せない", func(t *testing.T) {
		rec := put(owner, "project_viewer", `{"ticket":"none","agent":"on"}`)
		if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "requires_ticket_view") {
			t.Errorf("status = %d, want 422 requires_ticket_view（body=%s）", rec.Code, rec.Body.String())
		}
		// 既定で予定・活動履歴を「見る」の閲覧者は、チケットだけ「なし」にもできない
		if rec := put(owner, "project_viewer", `{"ticket":"none"}`); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("status = %d, want 422", rec.Code)
		}
		// 通る側：関わる列をそろって下げれば保存できる。進捗分析と文書は独立
		if rec := put(owner, "project_viewer",
			`{"ticket":"none","plan":"none","activity":"none","analytics":"view","doc":"view"}`); rec.Code != http.StatusOK {
			t.Errorf("status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		reset(t, "project_viewer")
	})

	t.Run("書けて見られないロールは、書き込みの口からも拒否される", func(t *testing.T) {
		for _, c := range []struct{ method, path, body string }{
			{http.MethodPost, base + "/tickets", `{"type":"task","title":"漏れるはずの応答"}`},
			{http.MethodPost, fmt.Sprintf("%s/tickets/%d/reschedule", base, seq), `{}`},
			{http.MethodPost, base + "/docs", `{"path":"leak","title":"x","body_md":"x"}`},
		} {
			rec := bodyWithCookie(r, c.method, c.path, writeOnly, c.body, "")
			if rec.Code != http.StatusForbidden {
				t.Errorf("%s %s status = %d, want 403（body=%s）", c.method, c.path, rec.Code, rec.Body.String())
			}
		}
	})

	// ── 完了条件 50：監査ログ ──────────────────────────────────────

	t.Run("変更が監査ログに前後の段階つきで残り、変わらない保存は残らない", func(t *testing.T) {
		count := func() int {
			var n int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log
				WHERE action = 'project.role_table.update' AND target_id = $1 AND detail->>'role_key' = 'project_member'`,
				projectID).Scan(&n); err != nil {
				t.Fatal(err)
			}
			return n
		}
		before := count()
		if rec := put(owner, "project_member", `{"analytics":"none"}`); rec.Code != http.StatusOK {
			t.Fatalf("status = %d", rec.Code)
		}
		if got := count(); got != before+1 {
			t.Fatalf("監査ログ %d件, want %d", got, before+1)
		}
		var b, a string
		if err := pool.QueryRow(ctx, `SELECT detail->'before'->>'analytics', detail->'after'->>'analytics' FROM audit_log
			WHERE action = 'project.role_table.update' AND target_id = $1 ORDER BY occurred_at DESC LIMIT 1`,
			projectID).Scan(&b, &a); err != nil {
			t.Fatal(err)
		}
		if b != "view" || a != "none" {
			t.Errorf("前後 = %s → %s, want view → none", b, a)
		}
		if rec := put(owner, "project_member", `{"analytics":"none"}`); rec.Code != http.StatusOK {
			t.Fatalf("status = %d", rec.Code)
		}
		if got := count(); got != before+1 {
			t.Errorf("変わらない保存で監査ログが増えた（%d件）", got)
		}
		reset(t, "project_member")
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM project_role_override WHERE project_id = $1`, projectID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Errorf("既定に戻した後も差分が %d件残っている", n)
		}
	})
}
