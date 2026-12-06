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
	"github.com/boyaki-machine/project-backyard/server/internal/notify"
	"github.com/boyaki-machine/project-backyard/server/internal/store"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
	"github.com/boyaki-machine/project-backyard/server/internal/ulidgen"
)

// TestDataViewPermissionsIntegration はデータの種類ごとの閲覧（Design.md 6.4.6、DbDesign.md 6.37）を
// 実 DB とルート定義ごと確かめる。
//
// 組み込みのロールはどれも種類の権限を全部持つ（挙動を変えない）ので、**種類を欠いたロールを
// テストの中で作る**（プロジェクトごとの表は後続のチケット）。
//
//   - noplan：project.view と ticket.view と agent.run だけ。予定・計画・統計・活動履歴・文書を持たない
//   - noticket：project.view と activity.view だけ。チケットを持たない
func TestDataViewPermissionsIntegration(t *testing.T) {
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
	noPlanRole := "test_noplan_" + uniq
	noTicketRole := "test_noticket_" + uniq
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
	seedRole(noPlanRole, "project.view", "ticket.view", "agent.run")
	seedRole(noTicketRole, "project.view", "activity.view")

	seed := func(label string) (string, string) {
		id := ulidgen.New()
		email := "dview-" + label + "-" + uniq + "@example.com"
		seedUserWithRole(t, ctx, pool, q, id, email, auth.SystemRoleNone)
		return id, email
	}
	adminID := ulidgen.New()
	adminEmail := "dview-admin-" + uniq + "@example.com"
	seedUserWithRole(t, ctx, pool, q, adminID, adminEmail, auth.SystemRoleAdministrator)
	noPlanID, noPlanEmail := seed("noplan")
	noTicketID, noTicketEmail := seed("noticket")
	builtin := map[string]string{} // ロール → セッション
	builtinIDs := map[string]string{}
	for _, role := range []string{"project_owner", "project_manager", "project_member", "project_viewer"} {
		id, email := seed(strings.TrimPrefix(role, "project_"))
		builtinIDs[role] = id
		builtin[role] = email
	}

	adminSession := loginAs(t, r, adminEmail)
	noPlanSession := loginAs(t, r, noPlanEmail)
	noTicketSession := loginAs(t, r, noTicketEmail)
	for role, email := range builtin {
		builtin[role] = loginAs(t, r, email)
	}

	key := "dview-" + uniq[:6]
	if rec := postWithCookie(r, "/api/v1/projects", adminSession,
		fmt.Sprintf(`{"key":%q,"name":"データの種類ごとの閲覧","workflow_template":"simple"}`, key)); rec.Code != http.StatusCreated {
		t.Fatalf("プロジェクトを作れない status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	var createdAgents []string
	t.Cleanup(func() {
		bg := context.Background()
		// **プロジェクトを先に消す**（pb-287）。所属・通知・エージェントの参照が先に消える。
		if _, err := pool.Exec(bg, `DELETE FROM audit_log WHERE detail->>'project_key' = $1`, key); err != nil {
			t.Errorf("監査ログの後始末に失敗した: %v", err)
		}
		if _, err := pool.Exec(bg, `DELETE FROM project WHERE key = $1`, key); err != nil {
			t.Errorf("プロジェクトの後始末に失敗した: %v", err)
		}
		for _, id := range createdAgents {
			if _, err := pool.Exec(bg, `DELETE FROM audit_log WHERE actor_id = $1`, id); err != nil {
				t.Errorf("エージェントの監査ログの後始末に失敗した: %v", err)
			}
			if _, err := pool.Exec(bg, `DELETE FROM actor WHERE id = $1`, id); err != nil {
				t.Errorf("エージェントの後始末に失敗した: %v", err)
			}
		}
		for _, role := range []string{noPlanRole, noTicketRole} {
			if _, err := pool.Exec(bg, `DELETE FROM role WHERE key = $1`, role); err != nil {
				t.Errorf("ロール %s の後始末に失敗した: %v", role, err)
			}
		}
	})
	base := "/api/v1/projects/" + key

	assign := func(t *testing.T, id string, roles ...string) {
		t.Helper()
		body := `{"roles":["` + strings.Join(roles, `","`) + `"]}`
		if rec := putWithCookie(r, "/api/v1/admin/users/"+id+"/memberships/"+key, adminSession, body); rec.Code != http.StatusOK {
			t.Fatalf("所属を付けられない %s status = %d（body=%s）", body, rec.Code, rec.Body.String())
		}
	}
	assign(t, noPlanID, noPlanRole)
	assign(t, noTicketID, noTicketRole)
	for role, id := range builtinIDs {
		assign(t, id, role)
	}

	// ── 材料：チケット2件と依存・コメント（活動履歴）・当初計画の版 ─────────
	mainSeq, _ := createIntegrationTicket(t, r, adminSession, base, "依存元のチケット")
	targetSeq, _ := createIntegrationTicket(t, r, adminSession, base, "依存先のチケット")
	if rec := postWithCookie(r, fmt.Sprintf("%s/tickets/%d/links", base, mainSeq), adminSession,
		fmt.Sprintf(`{"target_seq":%d,"link_type":"FS"}`, targetSeq)); rec.Code != http.StatusCreated {
		t.Fatalf("依存を作れない status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	if rec := postWithCookie(r, fmt.Sprintf("%s/tickets/%d/comments", base, mainSeq), adminSession,
		`{"body_md":"秘密のコメント本文","kind":"discussion"}`); rec.Code != http.StatusCreated {
		t.Fatalf("コメントを書けない status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	rec := postWithCookie(r, base+"/schedule-baselines", adminSession, `{"label":"当初"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("当初計画の版を作れない status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	var baseline struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &baseline); err != nil {
		t.Fatal(err)
	}
	detail := fmt.Sprintf("%s/tickets/%d", base, mainSeq)

	// exits は種類ごとの出口（REST。MCP はこの REST を内部で叩く。Design.md 8.1）。
	// kind は守る種類、path は GET する口。
	exits := []struct {
		kind, path string
	}{
		{"plan.view", base + "/tickets?view=gantt"},
		{"plan.view", base + "/tickets?view=timeline"},
		{"plan.view", fmt.Sprintf("%s/tickets/%d/links", base, mainSeq)},
		{"plan.view", base + "/schedule-baselines"},
		{"plan.view", base + "/schedule-baselines/" + baseline.ID},
		{"analytics.view", base + "/stats"},
		{"analytics.view", base + "/ticket-trends?period=7d"},
		{"analytics.view", base + "/agent-usage"},
		{"analytics.view", base + "/agent-usage/runs"},
		{"activity.view", base + "/activity"},
		{"activity.view", fmt.Sprintf("%s/activity?entity=ticket:%d", base, mainSeq)},
		{"doc.view", base + "/docs"},
		{"doc.view", base + "/docs?outline=1"},
	}

	linksOf := func(t *testing.T, rec *httptest.ResponseRecorder) []any {
		t.Helper()
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s status = %d（body=%s）", detail, rec.Code, rec.Body.String())
		}
		links, ok := viewOf(t, rec)["links"].([]any)
		if !ok {
			t.Fatalf("links が配列でない（body=%s）", rec.Body.String())
		}
		return links
	}

	// ── 完了条件 20：全出口で判定される（人のセッション）─────────────────

	t.Run("種類の権限が無いと、その種類の出口はすべて 403", func(t *testing.T) {
		for _, e := range exits {
			if rec := getWithCookie(r, e.path, noPlanSession); rec.Code != http.StatusForbidden {
				t.Errorf("%s（%s）status = %d, want 403（body=%s）", e.path, e.kind, rec.Code, rec.Body.String())
			}
		}
	})

	t.Run("チケットそのものと検索は ticket.view で読める", func(t *testing.T) {
		for _, path := range []string{
			base + "/tickets",
			base + "/tickets?q=" + "依存元",
			detail,
		} {
			if rec := getWithCookie(r, path, noPlanSession); rec.Code != http.StatusOK {
				t.Errorf("%s status = %d, want 200（body=%s）", path, rec.Code, rec.Body.String())
			}
		}
	})

	t.Run("チケット詳細の依存は plan.view が無ければ空配列", func(t *testing.T) {
		if got := linksOf(t, getWithCookie(r, detail, adminSession)); len(got) != 1 {
			t.Fatalf("管理者の links = %d件, want 1（通る側）", len(got))
		}
		if got := linksOf(t, getWithCookie(r, detail, noPlanSession)); len(got) != 0 {
			t.Errorf("plan.view なしの links = %v, want 空", got)
		}
	})

	// ── 完了条件 30：活動履歴から変更前後の値が漏れない ─────────────────

	t.Run("活動履歴は行の種類の権限も要る（ticket.view が無ければ 403）", func(t *testing.T) {
		for _, path := range []string{
			base + "/activity",
			fmt.Sprintf("%s/activity?entity=ticket:%d", base, mainSeq),
		} {
			rec := getWithCookie(r, path, noTicketSession)
			if rec.Code != http.StatusForbidden {
				t.Errorf("%s status = %d, want 403（body=%s）", path, rec.Code, rec.Body.String())
			}
			if strings.Contains(rec.Body.String(), "秘密のコメント本文") {
				t.Errorf("%s の拒否の応答にコメント本文が出た", path)
			}
		}
		// 通る側：同じ口でメンバーにはコメント本文が見えている（漏れを測る値が実在する）
		rec := getWithCookie(r, base+"/activity", builtin["project_member"])
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "秘密のコメント本文") {
			t.Fatalf("メンバーの活動履歴 status = %d、本文を含むか=%v（body=%s）",
				rec.Code, strings.Contains(rec.Body.String(), "秘密のコメント本文"), rec.Body.String())
		}
		// 検索（チケットの一覧）からも届かない
		if rec := getWithCookie(r, base+"/tickets?q="+"秘密", noTicketSession); rec.Code != http.StatusForbidden {
			t.Errorf("ticket.view なしの検索 status = %d, want 403", rec.Code)
		}
	})

	// ── 通知：読むときに ticket.view を見る ─────────────────────────

	t.Run("通知は ticket.view が無いプロジェクトのものを除く", func(t *testing.T) {
		var projectID string
		if err := pool.QueryRow(ctx, `SELECT id FROM project WHERE key = $1`, key).Scan(&projectID); err != nil {
			t.Fatal(err)
		}
		mk := func(recipient, title string, withProject bool) string {
			t.Helper()
			n := notify.Notification{
				RecipientID: recipient, Kind: "test.event", Title: title,
				Link: "/projects", LinkLabel: "プロジェクト一覧", SourceName: "結合テスト",
			}
			if withProject {
				n.ProjectID = projectID
			}
			if err := notify.Create(ctx, q, n); err != nil {
				t.Fatalf("通知を作れない: %v", err)
			}
			var id string
			if err := pool.QueryRow(ctx, `SELECT id FROM notification WHERE recipient_id = $1 AND title = $2`,
				recipient, title).Scan(&id); err != nil {
				t.Fatal(err)
			}
			return id
		}
		hidden := mk(noTicketID, "隠れる通知", true)
		mk(noTicketID, "プロジェクトの無い通知", false)
		mk(builtinIDs["project_viewer"], "閲覧者の通知", true)
		t.Cleanup(func() {
			for _, id := range []string{noTicketID, builtinIDs["project_viewer"]} {
				if _, err := pool.Exec(context.Background(), `DELETE FROM notification WHERE recipient_id = $1`, id); err != nil {
					t.Errorf("通知の後始末に失敗した: %v", err)
				}
			}
		})

		titles := func(session string) []string {
			rec := getWithCookie(r, "/api/v1/me/notifications", session)
			if rec.Code != http.StatusOK {
				t.Fatalf("一覧 status = %d（body=%s）", rec.Code, rec.Body.String())
			}
			var v struct {
				Items []struct {
					Title string `json:"title"`
				} `json:"items"`
				Total int `json:"total"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
				t.Fatal(err)
			}
			if v.Total != len(v.Items) {
				t.Errorf("total = %d と items = %d件が合わない", v.Total, len(v.Items))
			}
			var out []string
			for _, it := range v.Items {
				out = append(out, it.Title)
			}
			return out
		}
		got := titles(noTicketSession)
		if len(got) != 1 || got[0] != "プロジェクトの無い通知" {
			t.Errorf("ticket.view なしの一覧 = %v, want [プロジェクトの無い通知]", got)
		}
		rec := getWithCookie(r, "/api/v1/me/notifications/unread-count", noTicketSession)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"count":1`) {
			t.Errorf("未読の数 status = %d（body=%s）, want count 1", rec.Code, rec.Body.String())
		}
		if rec := bodyWithCookie(r, http.MethodPatch, "/api/v1/me/notifications/"+hidden, noTicketSession, `{"read":true}`, ""); rec.Code != http.StatusNotFound {
			t.Errorf("隠れた通知の既読 status = %d, want 404（body=%s）", rec.Code, rec.Body.String())
		}
		if rec := deleteWithCookie(r, "/api/v1/me/notifications/"+hidden, noTicketSession); rec.Code != http.StatusNotFound {
			t.Errorf("隠れた通知の削除 status = %d, want 404（body=%s）", rec.Code, rec.Body.String())
		}
		// 通る側：閲覧者（ticket.view あり）には同じプロジェクトの通知が見える
		if got := titles(builtin["project_viewer"]); len(got) != 1 || got[0] != "閲覧者の通知" {
			t.Errorf("閲覧者の一覧 = %v, want [閲覧者の通知]", got)
		}
	})

	// ── 完了条件 40：エージェントのトークンでも所有者と同じ制限 ─────────────

	issue := func(t *testing.T, session, name string) string {
		t.Helper()
		rec := postWithCookie(r, "/api/v1/me/agents", session,
			fmt.Sprintf(`{"display_name":%q,"project_key":%q,"client_kind":"claude_code"}`, name, key))
		if rec.Code != http.StatusCreated {
			t.Fatalf("エージェント登録の status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		var a agentJSON
		decodeJSONBody(t, rec, &a)
		createdAgents = append(createdAgents, a.ID)
		var tok issuedAgentTokenJSON
		decodeJSONBody(t, postWithCookie(r, "/api/v1/me/agents/"+a.ID+"/tokens", session, `{"expires_in_days":30}`), &tok)
		if tok.Token == "" {
			t.Fatal("トークンを発行できない")
		}
		return tok.Token
	}

	t.Run("エージェントは既定スコープに種類の権限を持ち、所有者の制限がそのまま効く", func(t *testing.T) {
		noPlanToken := issue(t, noPlanSession, "noplan-agent")
		for _, e := range exits {
			if rec := bearerGet(r, e.path, noPlanToken); rec.Code != http.StatusForbidden {
				t.Errorf("エージェント %s（%s）status = %d, want 403（body=%s）", e.path, e.kind, rec.Code, rec.Body.String())
			}
		}
		if got := linksOf(t, bearerGet(r, detail, noPlanToken)); len(got) != 0 {
			t.Errorf("エージェントの links = %v, want 空", got)
		}
		// 通る側：メンバーのエージェントは同じ口をすべて読める（既定スコープに3つが入っている）
		memberToken := issue(t, builtin["project_member"], "member-agent")
		for _, e := range exits {
			if rec := bearerGet(r, e.path, memberToken); rec.Code != http.StatusOK {
				t.Errorf("メンバーのエージェント %s status = %d, want 200（body=%s）", e.path, rec.Code, rec.Body.String())
			}
		}
		if got := linksOf(t, bearerGet(r, detail, memberToken)); len(got) != 1 {
			t.Errorf("メンバーのエージェントの links = %d件, want 1", len(got))
		}
	})

	// ── 完了条件 50：既存のロールの見え方が変わらない ───────────────────

	t.Run("組み込みのロールはすべての出口を今までどおり読める", func(t *testing.T) {
		for role, session := range builtin {
			for _, e := range exits {
				if rec := getWithCookie(r, e.path, session); rec.Code != http.StatusOK {
					t.Errorf("%s %s status = %d, want 200（body=%s）", role, e.path, rec.Code, rec.Body.String())
				}
			}
			if got := linksOf(t, getWithCookie(r, detail, session)); len(got) != 1 {
				t.Errorf("%s の links = %d件, want 1", role, len(got))
			}
		}
	})

	t.Run("role_permission：project.view を持つロールにだけ配られている", func(t *testing.T) {
		rows, err := pool.Query(ctx, `
			SELECT r.key,
			       EXISTS (SELECT 1 FROM role_permission WHERE role_key = r.key AND permission_key = 'project.view'),
			       (SELECT count(*) FROM role_permission
			         WHERE role_key = r.key AND permission_key IN ('plan.view', 'analytics.view', 'activity.view'))
			  FROM role r WHERE r.is_builtin`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		seen := 0
		for rows.Next() {
			var role string
			var hasView bool
			var n int
			if err := rows.Scan(&role, &hasView, &n); err != nil {
				t.Fatal(err)
			}
			seen++
			want := 0
			if hasView {
				want = 3
			}
			if n != want {
				t.Errorf("%s：種類の権限 %d件, want %d（project.view=%v）", role, n, want, hasView)
			}
		}
		if seen < 7 {
			t.Errorf("組み込みのロールが %d件しか無い（want 7 以上）", seen)
		}
	})
}
