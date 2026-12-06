package v1

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/store"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
	"github.com/boyaki-machine/project-backyard/server/internal/ulidgen"
)

// TestProjectRolesIntegration はプロジェクトロールの再編（Design.md 6.4.3、DbDesign.md 6.36）を
// 実 DB とルート定義ごと確かめる。オーナー・PM・メンバー・閲覧者・評価者、1人複数ロール、
// 付与の上限、チケットの項目ごとの判定。
func TestProjectRolesIntegration(t *testing.T) {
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
	seed := func(label string) (string, string) {
		id := ulidgen.New()
		email := "prole-" + label + "-" + uniq + "@example.com"
		seedUserWithRole(t, ctx, pool, q, id, email, auth.SystemRoleNone)
		return id, email
	}
	adminID := ulidgen.New()
	adminEmail := "prole-admin-" + uniq + "@example.com"
	seedUserWithRole(t, ctx, pool, q, adminID, adminEmail, auth.SystemRoleAdministrator)
	ownerID, ownerEmail := seed("owner")
	pmID, pmEmail := seed("pm")
	memberID, memberEmail := seed("member")
	viewerID, viewerEmail := seed("viewer")
	outsiderID, _ := seed("outsider")

	adminSession := loginAs(t, r, adminEmail)
	ownerSession := loginAs(t, r, ownerEmail)
	pmSession := loginAs(t, r, pmEmail)
	memberSession := loginAs(t, r, memberEmail)
	viewerSession := loginAs(t, r, viewerEmail)

	key := "prole-" + uniq[:6]
	if rec := postWithCookie(r, "/api/v1/projects", adminSession,
		fmt.Sprintf(`{"key":%q,"name":"プロジェクトロール","workflow_template":"simple"}`, key)); rec.Code != http.StatusCreated {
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
	base := "/api/v1/projects/" + key

	// 所属は管理者側の口（6.8）で付ける。上限は掛からない。
	assign := func(t *testing.T, id string, roles ...string) {
		t.Helper()
		body := `{"roles":["` + strings.Join(roles, `","`) + `"]}`
		if rec := putWithCookie(r, "/api/v1/admin/users/"+id+"/memberships/"+key, adminSession, body); rec.Code != http.StatusOK {
			t.Fatalf("所属を付けられない %s status = %d（body=%s）", body, rec.Code, rec.Body.String())
		}
	}
	assign(t, ownerID, "project_owner")
	assign(t, pmID, "project_manager")
	assign(t, memberID, "project_member")
	assign(t, viewerID, "project_viewer")

	myPerms := func(t *testing.T, session string) ([]string, []string) {
		t.Helper()
		rec := getWithCookie(r, base, session)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s status = %d（body=%s）", base, rec.Code, rec.Body.String())
		}
		v := viewOf(t, rec)
		toStrings := func(x any) []string {
			var out []string
			for _, e := range x.([]any) {
				out = append(out, e.(string))
			}
			return out
		}
		return toStrings(v["my_roles"]), toStrings(v["my_permissions"])
	}

	// ── 完了条件 20・40：ロールの割り当て ───────────────────────

	t.Run("role_permission が設計の表のとおりに入っている", func(t *testing.T) {
		has := func(role, perm string) bool {
			var ok bool
			if err := pool.QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM role_permission WHERE role_key = $1 AND permission_key = $2)`,
				role, perm).Scan(&ok); err != nil {
				t.Fatalf("role_permission を読めない: %v", err)
			}
			return ok
		}
		var adminRole int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM role WHERE key = 'project_admin'`).Scan(&adminRole); err != nil || adminRole != 0 {
			t.Errorf("project_admin が残っている（%d件、err=%v）", adminRole, err)
		}
		for _, c := range []struct {
			role, perm string
			want       bool
		}{
			{"project_owner", "project.edit", true}, {"project_manager", "project.edit", false},
			{"project_owner", "project.archive", true}, {"project_manager", "project.archive", false},
			{"project_owner", "project.delete", false},
			{"project_manager", "project.membership.manage", true}, {"project_member", "project.membership.manage", false},
			{"project_manager", "project.planning.manage", true}, {"project_member", "project.planning.manage", false},
			{"project_manager", "ticket.execution.edit", true}, {"project_member", "ticket.execution.edit", false},
			{"project_manager", "ticket.assign", true}, {"project_member", "ticket.assign", false},
			{"project_manager", "ticket.close", true}, {"project_member", "ticket.close", false},
			{"project_manager", "ticket.delete", true}, {"project_member", "ticket.delete", false},
			{"project_manager", "agent.manage", true}, {"project_member", "agent.manage", false},
			{"project_member", "doc.edit", true}, {"project_viewer", "doc.edit", false},
			{"project_member", "agent.run", true}, {"project_viewer", "agent.run", false},
			{"project_member", "ticket.create", true}, {"project_viewer", "ticket.create", false},
			{"project_evaluator", "contribution.view", true}, {"project_evaluator", "project.view", false},
			{"project_owner", "contribution.view", false}, {"pb_administrator", "contribution.view", false},
		} {
			if got := has(c.role, c.perm); got != c.want {
				t.Errorf("%s の %s = %v, want %v", c.role, c.perm, got, c.want)
			}
		}
	})

	t.Run("ロールのとおりに許可・拒否される", func(t *testing.T) {
		// プロジェクト設定はオーナーだけ（PM は 403）。
		if rec := bodyWithCookie(r, http.MethodPatch, base, pmSession, `{"description":"PM"}`, `"1"`); rec.Code != http.StatusForbidden {
			t.Errorf("PM のプロジェクト設定 status = %d, want 403", rec.Code)
		}
		// タグの削除は PM ができ、メンバーはできない（project.planning.manage）。
		tag := postWithCookie(r, base+"/tags", ownerSession, `{"name":"消すタグ`+uniq+`"}`)
		if tag.Code != http.StatusCreated {
			t.Fatalf("タグを作れない status = %d（body=%s）", tag.Code, tag.Body.String())
		}
		tagPath := base + "/tags/" + viewOf(t, tag)["id"].(string)
		if rec := deleteWithCookie(r, tagPath, memberSession); rec.Code != http.StatusForbidden {
			t.Errorf("メンバーのタグ削除 status = %d, want 403", rec.Code)
		}
		if rec := deleteWithCookie(r, tagPath, pmSession); rec.Code != http.StatusNoContent {
			t.Errorf("PM のタグ削除 status = %d, want 204（body=%s）", rec.Code, rec.Body.String())
		}
		// 文書の編集はメンバーまで、閲覧者は 403。
		if rec := postWithCookie(r, base+"/docs", memberSession, `{"slug":"m-`+uniq[:4]+`","title":"メンバーの文書","body_md":"x"}`); rec.Code != http.StatusCreated {
			t.Errorf("メンバーの文書作成 status = %d, want 201（body=%s）", rec.Code, rec.Body.String())
		}
		if rec := postWithCookie(r, base+"/docs", viewerSession, `{"slug":"v-`+uniq[:4]+`","title":"閲覧者の文書","body_md":"x"}`); rec.Code != http.StatusForbidden {
			t.Errorf("閲覧者の文書作成 status = %d, want 403", rec.Code)
		}
		// 閲覧者は agent.run を持たない（作業記録の口は agent.run を要する）。
		_, viewerPerms := myPerms(t, viewerSession)
		if slices.Contains(viewerPerms, "agent.run") {
			t.Errorf("閲覧者の実効権限に agent.run がある: %v", viewerPerms)
		}
	})

	// ── 完了条件 50：チケットの項目ごとの判定 ───────────────────

	t.Run("メンバーは実行モード等を変えられず、自分を担当にはできる", func(t *testing.T) {
		ticket := createTicketIT(t, r, memberSession, base, `{"type":"task","title":"メンバーの起票"}`)
		path := fmt.Sprintf("%s/tickets/%d", base, int(ticket["seq"].(float64)))
		version := func() string {
			v := viewOf(t, getWithCookie(r, path, ownerSession))["version"].(float64)
			return strconv.Quote(strconv.Itoa(int(v)))
		}
		for _, body := range []string{`{"execution_mode":"human_only"}`, `{"readiness":"red"}`, `{"scope":{"allow":["a/**"]}}`} {
			if rec := bodyWithCookie(r, http.MethodPatch, path, memberSession, body, version()); rec.Code != http.StatusForbidden {
				t.Errorf("メンバーの %s status = %d, want 403（body=%s）", body, rec.Code, rec.Body.String())
			}
		}
		if rec := bodyWithCookie(r, http.MethodPatch, path, memberSession, `{"assignee_id":"`+memberID+`"}`, version()); rec.Code != http.StatusOK {
			t.Errorf("メンバーが自分を担当にする status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		if rec := bodyWithCookie(r, http.MethodPatch, path, memberSession, `{"assignee_id":"`+pmID+`"}`, version()); rec.Code != http.StatusForbidden {
			t.Errorf("メンバーが他人を担当にする status = %d, want 403", rec.Code)
		}
		if rec := bodyWithCookie(r, http.MethodPatch, path, memberSession, `{"assignee_id":null}`, version()); rec.Code != http.StatusForbidden {
			t.Errorf("メンバーが担当を外す status = %d, want 403", rec.Code)
		}
		// PM は変えられる（対照）。
		if rec := bodyWithCookie(r, http.MethodPatch, path, pmSession, `{"execution_mode":"human_only","assignee_id":"`+pmID+`"}`, version()); rec.Code != http.StatusOK {
			t.Errorf("PM の実行モードと担当 status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
	})

	// ── 完了条件 60・80：付与の上限と評価者の記録 ─────────────────

	member := func(id string) string { return base + "/members/" + id }

	t.Run("PM はオーナーと評価者を付けられず、メンバーなら付けられる", func(t *testing.T) {
		for _, body := range []string{`{"roles":["project_owner"]}`, `{"roles":["project_member","project_evaluator"]}`} {
			if rec := putWithCookie(r, member(outsiderID), pmSession, body); rec.Code != http.StatusForbidden {
				t.Errorf("PM の %s status = %d, want 403（body=%s）", body, rec.Code, rec.Body.String())
			}
		}
		// オーナーを外すこともできない（減るロールにも上限が掛かる）。
		if rec := deleteWithCookie(r, member(ownerID), pmSession); rec.Code != http.StatusForbidden {
			t.Errorf("PM がオーナーを外す status = %d, want 403", rec.Code)
		}
		rec := putWithCookie(r, member(outsiderID), pmSession, `{"roles":["project_member"]}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("PM のメンバー追加 status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		if fmt.Sprint(viewOf(t, rec)["roles"]) != "[project_member]" {
			t.Errorf("応答の roles = %v", viewOf(t, rec)["roles"])
		}
		// メンバーは所属の口に届くが権限が無い。
		if rec := putWithCookie(r, member(outsiderID), memberSession, `{"roles":["project_viewer"]}`); rec.Code != http.StatusForbidden {
			t.Errorf("メンバーの所属の変更 status = %d, want 403", rec.Code)
		}
		// 候補検索：所属済みの人は出ない、q は必須。
		if rec := getWithCookie(r, base+"/member-candidates", pmSession); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("q なしの候補 status = %d, want 422", rec.Code)
		}
		cand := getWithCookie(r, base+"/member-candidates?q=prole-", pmSession)
		if cand.Code != http.StatusOK {
			t.Fatalf("候補 status = %d（body=%s）", cand.Code, cand.Body.String())
		}
		if strings.Contains(cand.Body.String(), memberID) || strings.Contains(cand.Body.String(), outsiderID) {
			t.Errorf("所属済みの人が候補に出ている: %s", cand.Body.String())
		}
	})

	t.Run("オーナーは評価者を付けられ、1人複数ロールが和集合になる", func(t *testing.T) {
		// 完了条件 70：オーナーでも評価者でなければ評価の権限を持たない。
		_, perms := myPerms(t, ownerSession)
		if slices.Contains(perms, "contribution.view") {
			t.Fatalf("評価者でないオーナーが contribution.view を持つ: %v", perms)
		}
		rec := putWithCookie(r, member(ownerID), ownerSession, `{"roles":["project_owner","project_evaluator"]}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("オーナーが自分を評価者にする status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		roles, perms := myPerms(t, ownerSession)
		if fmt.Sprint(roles) != "[project_owner project_evaluator]" {
			t.Errorf("my_roles = %v, want [project_owner project_evaluator]", roles)
		}
		// 完了条件 30：和集合（オーナーの project.edit と評価者の contribution.view の両方）。
		if !slices.Contains(perms, "contribution.view") || !slices.Contains(perms, "project.edit") {
			t.Errorf("my_permissions = %v, want project.edit と contribution.view を両方含む", perms)
		}
		// 完了条件 80：メンバー一覧に出て、監査に残る。
		var shown bool
		for _, m := range viewOf(t, getWithCookie(r, base, memberSession))["members"].([]any) {
			mm := m.(map[string]any)
			if mm["actor_id"] == ownerID && strings.Contains(fmt.Sprint(mm["roles"]), "project_evaluator") {
				shown = true
			}
		}
		if !shown {
			t.Error("メンバーから見た一覧に、オーナーの評価者ロールが出ていない")
		}
		var audited int
		if err := pool.QueryRow(ctx, `
			SELECT count(*) FROM audit_log
			WHERE action = 'role.change' AND target_id = $1
			  AND detail->>'project_key' = $2
			  AND detail->'roles'->'after' ? 'project_evaluator'
			  AND NOT (detail->'roles'->'before' ? 'project_evaluator')`, ownerID, key).Scan(&audited); err != nil {
			t.Fatalf("監査ログを読めない: %v", err)
		}
		if audited != 1 {
			t.Errorf("評価者の付与の監査 = %d件, want 1", audited)
		}
		// 剥奪も残る。
		if rec := putWithCookie(r, member(ownerID), ownerSession, `{"roles":["project_owner"]}`); rec.Code != http.StatusOK {
			t.Fatalf("評価者の剥奪 status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		if err := pool.QueryRow(ctx, `
			SELECT count(*) FROM audit_log
			WHERE action = 'role.change' AND target_id = $1 AND detail->>'project_key' = $2
			  AND detail->'roles'->'before' ? 'project_evaluator'
			  AND NOT (detail->'roles'->'after' ? 'project_evaluator')`, ownerID, key).Scan(&audited); err != nil {
			t.Fatalf("監査ログを読めない: %v", err)
		}
		if audited != 1 {
			t.Errorf("評価者の剥奪の監査 = %d件, want 1", audited)
		}
	})

	t.Run("オーナーはオーナーを付けられ、所属から外せる", func(t *testing.T) {
		if rec := putWithCookie(r, member(outsiderID), ownerSession, `{"roles":["project_owner"]}`); rec.Code != http.StatusOK {
			t.Errorf("オーナーがオーナーを付ける status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		if rec := deleteWithCookie(r, member(outsiderID), ownerSession); rec.Code != http.StatusNoContent {
			t.Errorf("オーナーが外す status = %d, want 204", rec.Code)
		}
		if rec := deleteWithCookie(r, member(outsiderID), ownerSession); rec.Code != http.StatusNoContent {
			t.Errorf("2回目の削除（冪等）status = %d, want 204", rec.Code)
		}
	})
}
