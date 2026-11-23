package v1

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// validToken は認証を通るトークン1件を fake に仕込み、平文を返す。
func validToken(q *fakeQuerier, scopes string) string {
	const plaintext = "pb_sess_dummy-session-token"
	q.tokenRow = gen.FindAccessTokenByHashRow{
		TokenID:     "01K2F8QW3H7YRJ4M5N6P7Q8R9T",
		TokenType:   auth.TokenTypeSession,
		Scopes:      []byte(scopes),
		ExpiresAt:   tsp(time.Now().Add(SessionMaxAge)),
		ActorID:     testActorID,
		ActorKind:   auth.ActorKindUser,
		DisplayName: "田中",
		IsActive:    true,
		SystemRole:  txt(auth.SystemRoleAdministrator),
		Email:       txt(testEmail),
	}
	q.profileRow = gen.GetActorProfileRow{
		ActorID:     testActorID,
		Kind:        auth.ActorKindUser,
		DisplayName: "田中",
		Email:       txt(testEmail),
		SystemRole:  txt(auth.SystemRoleAdministrator),
		Locale:      txt("ja"),
		Timezone:    txt("Asia/Tokyo"),
		MustChange:  pgBool(false),
	}
	return plaintext
}

// authed は Cookie 認証で1リクエスト投げる。CSRF トークンも付ける。
func authed(q gen.Querier, method, path, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	addCSRF(req)
	rec := httptest.NewRecorder()
	router(q).ServeHTTP(rec, req)
	return rec
}

// GET /me は 3.1 と同一構造を返す（ApiDesign.md 4.1）。
func TestMeReturnsSessionView(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)

	rec := authed(q, http.MethodGet, "/api/v1/me", token)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
	}

	view := viewOf(t, rec)
	actor := view["actor"].(map[string]any)
	if actor["id"] != testActorID || actor["email"] != testEmail {
		t.Errorf("actor = %v", actor)
	}
	if actor["locale"] != "ja" || actor["timezone"] != "Asia/Tokyo" {
		t.Errorf("locale/timezone = %v / %v", actor["locale"], actor["timezone"])
	}
	if view["expires_at"] == nil {
		t.Error("expires_at が null（セッションには期限がある）")
	}
	perms := view["permissions"].([]any)
	if want := len(newFake(t).permissions[auth.SystemRoleAdministrator]); len(perms) != want {
		t.Errorf("permissions = %v, want %d件", perms, want)
	}
}

// ログイン応答と GET /me のキー構成が一致する（ApiDesign.md 4.1「3.1 と同一構造」）。
func TestMeAndLoginShareShape(t *testing.T) {
	loginQ := newFake(t)
	loginView := viewOf(t, postLogin(loginQ,
		`{"email":"tanaka@example.com","password":"`+testPassword+`"}`))

	meQ := newFake(t)
	token := validToken(meQ, `[]`)
	meView := viewOf(t, authed(meQ, http.MethodGet, "/api/v1/me", token))

	for key := range loginView {
		if _, ok := meView[key]; !ok {
			t.Errorf("GET /me に %q が無い", key)
		}
	}
	for key := range meView {
		if _, ok := loginView[key]; !ok {
			t.Errorf("ログイン応答に %q が無い", key)
		}
	}

	loginActor := loginView["actor"].(map[string]any)
	meActor := meView["actor"].(map[string]any)
	for key := range loginActor {
		if _, ok := meActor[key]; !ok {
			t.Errorf("GET /me の actor に %q が無い", key)
		}
	}
}

// projects[] は所属プロジェクトごとに畳まれ、実効権限が付く（Design.md 6.4.1）。
func TestMeFoldsProjectMemberships(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)
	q.memberships = []gen.ListProjectMembershipsByActorRow{
		{ProjectID: "01P1", ProjectKey: "my-app", ProjectName: "社内タスク", Status: "active",
			RoleKey: "project_owner", PermissionKey: txt("ticket.close")},
		{ProjectID: "01P1", ProjectKey: "my-app", ProjectName: "社内タスク", Status: "active",
			RoleKey: "project_owner", PermissionKey: txt("ticket.view")},
		{ProjectID: "01P2", ProjectKey: "other", ProjectName: "別件", Status: "archived",
			RoleKey: "project_viewer", PermissionKey: txt("project.view")},
	}

	view := viewOf(t, authed(q, http.MethodGet, "/api/v1/me", token))
	projects := view["projects"].([]any)
	if len(projects) != 2 {
		t.Fatalf("projects = %d件, want 2（プロジェクトごとに畳めていない）", len(projects))
	}

	first := projects[0].(map[string]any)
	if roles, _ := first["roles"].([]any); first["key"] != "my-app" || len(roles) != 1 || roles[0] != "project_owner" {
		t.Errorf("projects[0] = %v", first)
	}
	// システムロールの権限にプロジェクトロールの ticket.close が合流する。
	perms := first["permissions"].([]any)
	if want := len(newFake(t).permissions[auth.SystemRoleAdministrator]) + 1; len(perms) != want {
		t.Errorf("projects[0].permissions = %v, want %d件（システム ∪ プロジェクト1）", perms, want)
	}
}

// プロジェクト専用トークンでは所有者の他プロジェクトを返さない（4.1）。
func TestMeFiltersProjectsForScopedToken(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `["project.view","ticket.view"]`)
	q.tokenRow.TokenType = auth.TokenTypeAgent
	q.tokenRow.ActorKind = auth.ActorKindAgent
	q.tokenRow.OwnerActorID = txt("01OWNER0000000000000000000")
	q.tokenRow.ProjectID = txt("01P1")
	q.memberships = []gen.ListProjectMembershipsByActorRow{
		{ProjectID: "01P1", ProjectKey: "allowed", ProjectName: "対象", RoleKey: "project_member"},
		{ProjectID: "01P2", ProjectKey: "hidden", ProjectName: "別件", RoleKey: "project_owner"},
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	router(q).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	projects := viewOf(t, rec)["projects"].([]any)
	if len(projects) != 1 || projects[0].(map[string]any)["key"] != "allowed" {
		t.Errorf("projects = %v, want 対象だけ", projects)
	}
}

// トークンスコープは実効権限を縮小する（Design.md 6.4.1）。
func TestMeAppliesTokenScopes(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `["ticket.view"]`)

	view := viewOf(t, authed(q, http.MethodGet, "/api/v1/me", token))
	perms := view["permissions"].([]any)
	if len(perms) != 1 || perms[0] != "ticket.view" {
		t.Errorf("permissions = %v, want [ticket.view]", perms)
	}
}

// 資格情報が無ければ 401（認証必須グループにある）。
func TestMeRequiresAuthentication(t *testing.T) {
	q := newFake(t)
	q.tokenErr = notFoundErr

	rec := call(router(q), http.MethodGet, "/api/v1/me", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}

// 期限のないトークン（APIトークン）では expires_at が null になる。
func TestMeNullExpiresAtForTokenWithoutExpiry(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)
	q.tokenRow.ExpiresAt = nil

	view := viewOf(t, authed(q, http.MethodGet, "/api/v1/me", token))
	if view["expires_at"] != nil {
		t.Errorf("expires_at = %v, want null", view["expires_at"])
	}
}

// app_user を持たないアクターでは email / system_role が null になる
// （ApiDesign.md 6.1「意味を持たないフィールドは null」）。
func TestMeNullFieldsForNonUserActor(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)
	q.tokenRow.ActorKind = auth.ActorKindAgent
	q.tokenRow.TokenType = auth.TokenTypeAgent
	q.tokenRow.SystemRole = pgNull()
	q.tokenRow.Email = pgNull()
	q.profileRow = gen.GetActorProfileRow{
		ActorID: testActorID, Kind: auth.ActorKindAgent, DisplayName: "claude-code",
	}

	view := viewOf(t, authed(q, http.MethodGet, "/api/v1/me", token))
	actor := view["actor"].(map[string]any)
	for _, key := range []string{"email", "system_role", "locale", "timezone"} {
		if v, ok := actor[key]; !ok {
			t.Errorf("actor に %q が無い（省略してはならない）", key)
		} else if v != nil {
			t.Errorf("actor[%q] = %v, want null", key, v)
		}
	}
	if len(view["permissions"].([]any)) != 0 {
		t.Errorf("permissions = %v, want []（システムロールが無い）", view["permissions"])
	}
}

// GET /me の expires_at が Time 型（apitime.go）を通っていることを確かめる。
// 書式そのものの検証は apitime_test.go にある。
//
// 期限は「未来」から組み立てる。expires_at は表示値であると同時に
// access_token.expires_at そのものなので、固定日を書くとその日を過ぎた時点で
// 認証が失効し（middleware/auth.go）、401 の本文を読んで expires_at が
// null に見える。実際に 2026-08-25 を書いていて時限式に落ちた。
func TestExpiresAtFormat(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)

	// 秒未満を落としてから既知の端数を足す。端数の有無を毎回同じ条件で測るため。
	jst := time.FixedZone("JST", 9*3600)
	exp := time.Now().In(jst).Add(SessionMaxAge).Truncate(time.Second).Add(123456 * time.Microsecond)
	q.tokenRow.ExpiresAt = tsp(exp)

	rec := authed(q, http.MethodGet, "/api/v1/me", token)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
	}

	// **ミリ秒まで残り、それより下は落ちる**（ApiDesign.md 2.2、pb-224）。
	// 端数 123.456ms は 123ms になる。
	got, _ := viewOf(t, rec)["expires_at"].(float64)
	if want := float64(exp.Truncate(time.Second).UnixMilli() + 123); got != want {
		t.Errorf("expires_at = %v, want %v", got, want)
	}
}
