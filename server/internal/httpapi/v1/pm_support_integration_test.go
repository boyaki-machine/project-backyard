package v1

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
	"github.com/boyaki-machine/project-backyard/server/internal/ulidgen"
)

// TestPMSupportAgentIntegration は PM を支援するエージェントの権限を実 DB で通す（pb-384）。
//
//   - tag.edit / sprint.manage / schedule_baseline.create で、タグ・スプリント・当初計画の版を作れる。
//     削除は project.edit のままで、エージェントには通らない
//   - ticket.plan.edit の move で段と親（ルートにする）を変えられる。段へ上げると進行中の
//     スプリントに入る。基準は移動先の段で見る
//   - self_edit と plan.edit を両方持つと、時間重複チェックとアンカーを PATCH できる
//   - 所有者が持たない追加の権限は、エージェントに足せない（ApiDesign.md 4.5.3）
func TestPMSupportAgentIntegration(t *testing.T) {
	f := newGanttFixture(t, "PM support regression")
	ctx := context.Background()

	register := func(session, name string) string {
		t.Helper()
		rec := postWithCookie(f.r, "/api/v1/me/agents", session, fmt.Sprintf(`{"display_name":%q,"project_key":%q,"client_kind":"other"}`, name, f.key))
		if rec.Code != http.StatusCreated {
			t.Fatalf("エージェントの登録 %d %s", rec.Code, rec.Body.String())
		}
		var agent agentJSON
		decodeJSONBody(t, rec, &agent)
		// 後始末は project → 監査 → actor の順（planning_integration_test.go と同じ）。
		t.Cleanup(func() {
			bg := context.Background()
			f.pool.Exec(bg, `DELETE FROM project WHERE key=$1`, f.key)
			f.pool.Exec(bg, `DELETE FROM audit_log WHERE actor_id=$1`, agent.ID)
			if _, e := f.pool.Exec(bg, `DELETE FROM actor WHERE id=$1`, agent.ID); e != nil {
				t.Error(e)
			}
		})
		return agent.ID
	}
	issue := func(session, agentID string, extra ...string) *httptest.ResponseRecorder {
		t.Helper()
		scopes := append(append([]string{}, agentDefaultScopes...), extra...)
		return postWithCookie(f.r, "/api/v1/me/agents/"+agentID+"/tokens", session,
			fmt.Sprintf(`{"expires_in_days":30,"scopes":["%s"]}`, strings.Join(scopes, `","`)))
	}
	token := func(rec *httptest.ResponseRecorder) string {
		t.Helper()
		if rec.Code != http.StatusCreated {
			t.Fatalf("トークンの発行 %d %s", rec.Code, rec.Body.String())
		}
		var tok issuedAgentTokenJSON
		decodeJSONBody(t, rec, &tok)
		return tok.Token
	}
	call := func(method, path, body, tok string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		if method == http.MethodPatch && strings.Contains(path, "/tickets/") {
			var v struct{ Version int }
			decodeJSONBody(t, bearerGet(f.r, path, tok), &v)
			req.Header.Set("If-Match", fmt.Sprintf("%d", v.Version))
		}
		res := httptest.NewRecorder()
		f.r.ServeHTTP(res, req)
		return res
	}
	expect := func(res *httptest.ResponseRecorder, status int, what string) {
		t.Helper()
		if res.Code != status {
			t.Fatalf("%s: status %d want %d body %s", what, res.Code, status, res.Body.String())
		}
	}
	idOf := func(res *httptest.ResponseRecorder) string {
		t.Helper()
		var v struct{ ID string }
		decodeJSONBody(t, res, &v)
		if v.ID == "" {
			t.Fatalf("id が無い: %s", res.Body.String())
		}
		return v.ID
	}
	ticket := func(seq int) string { return fmt.Sprintf("%s/tickets/%d", f.base, seq) }

	agentID := register(f.session, "pm-support")
	pm := token(issue(f.session, agentID, "ticket.plan.edit", "tag.edit", "sprint.manage", "schedule_baseline.create"))

	// ── タグ ──
	rec := call("POST", f.base+"/tags", `{"name":"agent-tag"}`, pm)
	expect(rec, http.StatusCreated, "タグの作成")
	tagID := idOf(rec)
	expect(call("PATCH", f.base+"/tags/"+tagID, `{"name":"agent-tag-2"}`, pm), http.StatusOK, "タグの変更")
	expect(call("DELETE", f.base+"/tags/"+tagID, "", pm), http.StatusForbidden, "タグの削除")

	// ── スプリントの定義 ──
	rec = call("POST", f.base+"/sprints", `{"name":"planned"}`, pm)
	expect(rec, http.StatusCreated, "スプリントの作成")
	plannedID := idOf(rec)
	expect(call("PATCH", f.base+"/sprints/"+plannedID, `{"goal":"g"}`, pm), http.StatusOK, "スプリントの変更")
	expect(call("DELETE", f.base+"/sprints/"+plannedID, "", pm), http.StatusForbidden, "スプリントの削除")

	// ── 開始 → 段へ上げたものが入る ──
	rec = call("POST", f.base+"/sprints/start", `{"name":"S1"}`, pm)
	expect(rec, http.StatusCreated, "スプリントの開始")
	activeID := idOf(rec)

	x := f.create(t, "x", 0)
	y := f.create(t, "y", 0)
	w := f.create(t, "w", 0)
	expect(call("POST", ticket(x)+"/move", `{"staged":true,"position":"first"}`, pm), http.StatusOK, "段へ上げる")
	sprintOf := func(seq int) string {
		var id *string
		if e := f.pool.QueryRow(ctx, `SELECT t.sprint_id FROM ticket t JOIN project p ON p.id=t.project_id WHERE p.key=$1 AND t.seq=$2`, f.key, seq).Scan(&id); e != nil {
			t.Fatal(e)
		}
		if id == nil {
			return ""
		}
		return *id
	}
	if got := sprintOf(x); got != activeID {
		t.Fatalf("段へ上げた #%d のスプリント = %q, want %q", x, got, activeID)
	}
	// 基準は移動先の段で見る。オンステージの x は基準になり、バックログの w はならない。
	expect(call("POST", ticket(y)+"/move", fmt.Sprintf(`{"staged":true,"before_seq":%d}`, x), pm), http.StatusOK, "段の基準")
	expect(call("POST", ticket(w)+"/move", fmt.Sprintf(`{"staged":true,"before_seq":%d}`, f.create(t, "v", 0)), pm), http.StatusUnprocessableEntity, "別の段の基準")
	if got := sprintOf(w); got != "" {
		t.Fatalf("拒んだ #%d がスプリントに入った: %q", w, got)
	}

	// ── 親を外す（委任の外）──
	p := f.create(t, "p", 0)
	c := f.create(t, "c", p)
	expect(call("POST", ticket(c)+"/move", `{"parent_seq":null,"position":"last"}`, pm), http.StatusOK, "親を外す")
	if got := scalarInt(t, f.pool, `SELECT count(*) FROM ticket t JOIN project pr ON pr.id=t.project_id WHERE pr.key=$1 AND t.seq=$2 AND t.parent_id IS NULL`, f.key, c); got != 1 {
		t.Fatalf("#%d の親が外れていない", c)
	}

	// ── 時間重複チェックとアンカー（self_edit ＋ plan.edit）──
	expect(call("PATCH", ticket(c), `{"no_overlap":true,"due_pinned":true}`, pm), http.StatusOK, "アンカー（plan.edit）")
	selfOnly := token(issue(f.session, agentID))
	rec = call("PATCH", ticket(c), `{"start_pinned":true}`, selfOnly)
	expect(rec, http.StatusForbidden, "アンカー（self_edit のみ）")
	if !strings.Contains(rec.Body.String(), "start_pinned") {
		t.Fatalf("アンカーの項目で拒んでいない: %s", rec.Body.String())
	}
	// 再発行で pm のトークンは失効したので、以降は発行し直す。
	pm = token(issue(f.session, agentID, "ticket.plan.edit", "tag.edit", "sprint.manage", "schedule_baseline.create"))

	// ── 終了・当初計画の版 ──
	expect(call("POST", f.base+"/sprints/"+activeID+"/finish", "", pm), http.StatusOK, "スプリントの終了")
	rec = call("POST", f.base+"/schedule-baselines", `{"label":"agent"}`, pm)
	expect(rec, http.StatusCreated, "当初計画の保存")
	expect(call("DELETE", f.base+"/schedule-baselines/"+idOf(rec), "", pm), http.StatusForbidden, "当初計画の削除")

	// ── 計画の権限だけでは PM の操作に届かない ──
	planOnly := token(issue(f.session, agentID, "ticket.plan.edit"))
	expect(call("POST", f.base+"/tags", `{"name":"plan-only"}`, planOnly), http.StatusForbidden, "plan.edit でタグ")
	expect(call("POST", f.base+"/sprints/start", `{"name":"S2"}`, planOnly), http.StatusForbidden, "plan.edit で開始")
	expect(call("POST", f.base+"/schedule-baselines", `{}`, planOnly), http.StatusForbidden, "plan.edit で保存")

	// ── 一般メンバー配下のエージェントには割り当てられない ──
	memberID := ulidgen.New()
	memberEmail := "pm-support-member-" + memberID + "@example.com"
	seedUserWithRole(t, ctx, f.pool, gen.New(f.pool), memberID, memberEmail, auth.SystemRoleOperator)
	if _, e := f.pool.Exec(ctx, `INSERT INTO project_member(project_id,actor_id,role_key) SELECT id,$1,'project_member' FROM project WHERE key=$2`, memberID, f.key); e != nil {
		t.Fatal(e)
	}
	memberSession := loginAs(t, f.r, memberEmail)
	memberAgent := register(memberSession, "member-agent")
	for _, grant := range []string{"tag.edit", "sprint.manage", "schedule_baseline.create", "ticket.plan.edit"} {
		rec := issue(memberSession, memberAgent, grant)
		expect(rec, http.StatusUnprocessableEntity, "メンバーが "+grant+" を足す")
		if !strings.Contains(rec.Body.String(), `"not_owned"`) {
			t.Fatalf("not_owned で拒んでいない: %s", rec.Body.String())
		}
	}
	if got := scalarInt(t, f.pool, `SELECT count(*) FROM access_token WHERE actor_id=$1`, memberAgent); got != 0 {
		t.Fatalf("拒んだのにトークンが %d 本ある", got)
	}
	token(issue(memberSession, memberAgent))
}
