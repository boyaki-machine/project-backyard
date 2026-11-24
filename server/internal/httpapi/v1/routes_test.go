package v1

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// ルート定義に CSRF とレート制限が並んでいることを、ハンドラではなく
// ルータ越しに確かめる（Design.md 6.4.4「必要権限はルート定義に宣言する」）。
// ミドルウェア単体の検証は middleware パッケージ側にある。

// **Cookie 認証の POST に X-PB-CSRF が無ければ 403**（ApiDesign.md 2.4）。
func TestLogoutRequiresCSRF(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	// pb_csrf も X-PB-CSRF も付けない。
	rec := httptest.NewRecorder()
	router(q).ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
	}
	if got := errorOf(t, rec).Code; got != "csrf_failed" {
		t.Errorf("code = %q, want csrf_failed", got)
	}
	if len(q.revoked) != 0 {
		t.Error("CSRF に失敗したのにトークンを失効させた")
	}
}

// GET は状態を変えないので CSRF を要求しない。
func TestMeDoesNotRequireCSRF(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	rec := httptest.NewRecorder()
	router(q).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
	}
}

// Bearer 認証には CSRF を要求しない（ApiDesign.md 2.4）。CLI から
// pb_csrf を用意させることになってしまうため。
func TestLogoutWithBearerSkipsCSRF(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	router(q).ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204（body=%s）", rec.Code, rec.Body.String())
	}
}

// 制限付きトークンから本人用の資格情報を作り直せない（ApiDesign.md 4.1）。
// ルート定義からガードを外したときに検知できるよう、ルータ越しに確かめる。
func TestSelfServiceRequiresHumanBrowserSession(t *testing.T) {
	for _, tokenType := range []string{auth.TokenTypeAPI, auth.TokenTypeAgent} {
		t.Run(tokenType, func(t *testing.T) {
			q := newFake(t)
			token := validToken(q, `["project.view","ticket.view"]`)
			q.tokenRow.TokenType = tokenType
			if tokenType == auth.TokenTypeAgent {
				q.tokenRow.ActorKind = auth.ActorKindAgent
				q.tokenRow.OwnerActorID = txt(testActorID)
				q.tokenRow.ProjectID = txt(testProjectID)
			}
			r := router(q)
			for _, endpoint := range []struct{ method, path, body string }{
				{http.MethodPost, "/api/v1/me/tokens", `{"name":"昇格","expires_in_days":30}`},
				{http.MethodPost, "/api/v1/me/agents", `{"display_name":"新規","project_key":"demo","client_kind":"codex"}`},
				{http.MethodPost, "/api/v1/me/passkeys/options", ""},
				{http.MethodPatch, "/api/v1/me", `{"display_name":"変更"}`},
			} {
				req := httptest.NewRequest(endpoint.method, endpoint.path, strings.NewReader(endpoint.body))
				req.Header.Set("Authorization", "Bearer "+token)
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Errorf("%s %s = %d, want 403（body=%s）",
						endpoint.method, endpoint.path, rec.Code, rec.Body.String())
				}
			}
			if len(q.created) != 0 {
				t.Error("制限付きトークンから新しい資格情報を発行した")
			}
		})
	}
}

func TestSelfServiceRejectsSessionBearerAndAPICookie(t *testing.T) {
	for _, c := range []struct {
		name, tokenType string
		cookie          bool
	}{
		{"session_bearer", auth.TokenTypeSession, false},
		{"api_cookie", auth.TokenTypeAPI, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			q := newFake(t)
			token := validToken(q, `[]`)
			q.tokenRow.TokenType = c.tokenType
			req := httptest.NewRequest(http.MethodPost, "/api/v1/me/tokens",
				strings.NewReader(`{"name":"拒否","expires_in_days":30}`))
			if c.cookie {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
				req.AddCookie(&http.Cookie{Name: auth.CSRFCookieName, Value: "csrf"})
				req.Header.Set(auth.CSRFHeaderName, "csrf")
			} else {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			rec := httptest.NewRecorder()
			router(q).ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden || errorOf(t, rec).Code != "forbidden" {
				t.Errorf("status = %d（body=%s）, want 403 forbidden", rec.Code, rec.Body.String())
			}
			if len(q.created) != 0 {
				t.Error("ブラウザの人間セッション以外から資格情報を発行した")
			}
		})
	}
}

// ログインは IP あたり loginRateLimit 回/分（ApiDesign.md 2.9）。
//
// **成否によらず数える。** 本文を壊した 400 を並べているのは、ハンドラの
// 結果と無関係に「送った回数」で制限されることを固定するためである
// （ロックの副作用も入らない）。
func TestLoginIsRateLimitedPerIP(t *testing.T) {
	q := newFake(t)
	r := router(q)

	for i := 1; i <= loginRateLimit; i++ {
		rec := call(r, http.MethodPost, "/api/v1/auth/login", `{"email":`)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%d回目 status = %d, want 400（上限は %d）", i, rec.Code, loginRateLimit)
		}
	}

	over := call(r, http.MethodPost, "/api/v1/auth/login", `{"email":`)
	if over.Code != http.StatusTooManyRequests {
		t.Fatalf("%d回目 status = %d, want 429（body=%s）",
			loginRateLimit+1, over.Code, over.Body.String())
	}

	got := errorOf(t, over)
	if got.Code != "rate_limited" {
		t.Errorf("code = %q, want rate_limited", got.Code)
	}
	if got.RetryAfterSec <= 0 {
		t.Errorf("retry_after_sec = %d, want 1以上", got.RetryAfterSec)
	}
	if h := over.Header().Get("Retry-After"); h == "" {
		t.Error("Retry-After ヘッダが無い（ApiDesign.md 2.9）")
	}
	if h := over.Header().Get("X-RateLimit-Limit"); h != "10" {
		t.Errorf("X-RateLimit-Limit = %q, want 10", h)
	}
}

// ログインの制限は他のエンドポイントを巻き込まない（キーも上限も別）。
func TestLoginRateLimitDoesNotAffectMe(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)
	r := router(q)

	for range loginRateLimit + 1 {
		call(r, http.MethodPost, "/api/v1/auth/login", `{"email":`)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /me の status = %d, want 200（ログインの制限に巻き込まれている）", rec.Code)
	}
}

// 認証済みリクエストには X-RateLimit ヘッダが付く（アクターあたり 600回/分）。
func TestAuthenticatedRequestsCarryRateLimitHeaders(t *testing.T) {
	q := newFake(t)
	token := validToken(q, `[]`)

	rec := authed(q, http.MethodGet, "/api/v1/me", token)
	if got := rec.Header().Get("X-RateLimit-Limit"); got != "600" {
		t.Errorf("X-RateLimit-Limit = %q, want 600", got)
	}
	if got := rec.Header().Get("X-RateLimit-Remaining"); got != "599" {
		t.Errorf("X-RateLimit-Remaining = %q, want 599", got)
	}
}

// ── タグ・スプリントの認可（手順16a。ApiDesign.md 9.11 / 9.12）─────
//
// **読みと書きで必要権限が違う**（一覧は ticket.view、定義の変更は project.edit）。
// ルータ越しに確かめるのは、この振り分けがルート定義に宣言されていること
// （Design.md 6.4.4）そのものが検証の対象だからである。ハンドラを直接呼ぶと
// 宣言を1本消しても気づけない。

// tagRouteFake は「プロジェクト demo のメンバーだが project.edit を持たない」
// 状態を作る。システムロールにも project.edit を入れない。
func tagRouteFake(t *testing.T, projectRole string) *fakeQuerier {
	t.Helper()
	q := newFake(t)
	// システムロール側からは ticket.view を外す。残したままだと、
	// プロジェクトロールを持たない利用者にも権限が渡り、
	// 「メンバーかどうか」ではなく「システムロール」を測ることになる。
	q.permissions[auth.SystemRoleNone] = []string{"project.view"}
	q.permissions["project_member"] = []string{"ticket.view", "ticket.create"}
	q.permissions["project_owner"] = []string{"ticket.view", "project.edit"}
	q.projectIDByKey = map[string]string{"demo": testProjectID}
	q.tagByID = map[string]gen.GetTagByIDRow{}
	q.sprintByID = map[string]gen.GetSprintByIDRow{}
	q.withProjectMember("demo", projectRole)
	return q
}

// callAsMember はシステムロールを持たない利用者として叩く。
//
// **アドミニストレータでは非メンバーの経路を検証できない。** 非メンバーでも、
// 要求する権限をシステムロールの層で持てば届き（middleware/authz.go）、
// アドミニストレータは全権限を持つ。ここで見たいのはプロジェクトロール側の
// 判定なので、システムロールは外す。
func callAsMember(q *fakeQuerier, method, path, body string) *httptest.ResponseRecorder {
	var req *http.Request
	if body == "" {
		req = httptest.NewRequest(method, path, nil)
	} else {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
	}
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tokenAs(q, auth.SystemRoleNone)})
	if method != http.MethodGet {
		addCSRF(req)
	}
	rec := httptest.NewRecorder()
	// **Tx を渡す。** チケットの作成・並べ替え（手順16b）は単一トランザクションで
	// 行うため、Deps.Tx が nil だとハンドラが nil を呼ぶ。タグ・スプリントは
	// 使わないので、渡しても振る舞いは変わらない。
	routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).ServeHTTP(rec, req)
	return rec
}

// ticket.view だけを持つメンバーは、一覧は読めるが定義は変えられない。
func TestTagRoutesSplitReadAndWritePermissions(t *testing.T) {
	cases := []struct {
		name   string
		method string
		path   string
		body   string
		want   int
	}{
		{"タグ一覧は読める", http.MethodGet, "/api/v1/projects/demo/tags", "", http.StatusOK},
		{"スプリント一覧は読める", http.MethodGet, "/api/v1/projects/demo/sprints", "", http.StatusOK},
		{"タグは作れない", http.MethodPost, "/api/v1/projects/demo/tags", `{"name":"設計"}`, http.StatusForbidden},
		{"タグは変えられない", http.MethodPatch, "/api/v1/projects/demo/tags/" + testTagID, `{"name":"x"}`, http.StatusForbidden},
		{"タグは消せない", http.MethodDelete, "/api/v1/projects/demo/tags/" + testTagID, "", http.StatusForbidden},
		{"スプリントは作れない", http.MethodPost, "/api/v1/projects/demo/sprints", `{"name":"S"}`, http.StatusForbidden},
		{"スプリントは変えられない", http.MethodPatch, "/api/v1/projects/demo/sprints/" + testSprintID, `{"name":"S"}`, http.StatusForbidden},
		{"スプリントは消せない", http.MethodDelete, "/api/v1/projects/demo/sprints/" + testSprintID, "", http.StatusForbidden},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			q := tagRouteFake(t, "project_member")
			rec := callAsMember(q, c.method, c.path, c.body)
			if rec.Code != c.want {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, c.want, rec.Body.String())
			}
		})
	}
}

// project.edit を持つプロジェクト管理者は定義を変えられる。
func TestTagRoutesAllowProjectAdmin(t *testing.T) {
	q := tagRouteFake(t, "project_owner")
	rec := callAsMember(q, http.MethodPost, "/api/v1/projects/demo/tags", `{"name":"設計"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (%s)", rec.Code, rec.Body.String())
	}

	q2 := tagRouteFake(t, "project_owner")
	rec2 := callAsMember(q2, http.MethodPost, "/api/v1/projects/demo/sprints", `{"name":"Sprint 4"}`)
	if rec2.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (%s)", rec2.Code, rec2.Body.String())
	}
}

// **非メンバーには 404**（Design.md 6.4.5「存在を隠す」）。403 ではない。
func TestTagRoutesHideProjectFromNonMember(t *testing.T) {
	q := tagRouteFake(t, "") // プロジェクトは在るが非メンバー
	for _, path := range []string{
		"/api/v1/projects/demo/tags",
		"/api/v1/projects/demo/sprints",
	} {
		rec := callAsMember(q, http.MethodGet, path, "")
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404 (%s)", path, rec.Code, rec.Body.String())
		}
	}
}

// 状態変更系は CSRF を要求する（2.4）。
func TestTagWriteRequiresCSRF(t *testing.T) {
	q := tagRouteFake(t, "project_owner")
	req := httptest.NewRequest(http.MethodPost, "/api/v1/projects/demo/tags",
		strings.NewReader(`{"name":"設計"}`))
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tokenAs(q, auth.SystemRoleNone)})
	// CSRF を付けない。
	rec := httptest.NewRecorder()
	router(q).ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 (%s)", rec.Code, rec.Body.String())
	}
	if got := errorOf(t, rec).Code; got != "csrf_failed" {
		t.Errorf("code = %q, want csrf_failed", got)
	}
	if len(q.createdTags) != 0 {
		t.Error("CSRF に失敗したのにタグを作った")
	}
}

// ── チケットの認可（手順16b。ApiDesign.md 9.2 / 9.3 / 9.4）─────────
//
// **3本とも必要権限が違う**（読み ticket.view / 作成 ticket.create /
// 並べ替え ticket.edit）。タグ・スプリントと同じく、ルータ越しに確かめるのは
// 振り分けがルート定義に宣言されていること（Design.md 6.4.4）そのものが
// 検証の対象だからである。

// ticketRouteFake は tagRouteFake と同じ土台に、チケットの読み書きに要る
// 最小限の状態を足す。**project_viewer は ticket.view だけ**を持つ。
func ticketRouteFake(t *testing.T, projectRole string, perms ...string) *fakeQuerier {
	t.Helper()
	q := tagRouteFake(t, projectRole)
	// **権限を差し替えたら withProjectMember を呼び直す。** あの補助は呼んだ時点の
	// q.permissions を読んで projectAuthzRows を組み立てるので、後から書き換えても
	// 反映されない（そのまま進めると「非メンバー」の 404 になる）。
	if len(perms) > 0 && projectRole != "" {
		q.permissions[projectRole] = perms
		q.withProjectMember("demo", projectRole)
	}
	q.ticket.bySeq = map[int32]gen.GetTicketBySeqRow{}
	q.ticket.briefByID = map[string]gen.GetTicketBriefRow{}
	q.ticket.idBySeq = map[int32]string{}
	q.ticket.sortRowBySeq = map[int32]gen.GetTicketSortRowRow{
		31: {ID: testTicketID, SortKey: txt("0|n:"), Version: 1},
		44: {ID: testTicketID2, SortKey: txt("0|u:"), Version: 1},
	}
	q.ticket.initialStatusKey = "todo"
	q.ticket.nextSeq = 31
	return q
}

// ticket.view しか持たない閲覧者は、一覧は読めるが作成も並べ替えもできない。
func TestTicketRoutesSplitPermissions(t *testing.T) {
	cases := []struct {
		name   string
		method string
		path   string
		body   string
		want   int
	}{
		{"一覧は読める", http.MethodGet, "/api/v1/projects/demo/tickets", "", http.StatusOK},
		{"作れない", http.MethodPost, "/api/v1/projects/demo/tickets",
			`{"type":"task","title":"x"}`, http.StatusForbidden},
		{"並べ替えられない", http.MethodPost, "/api/v1/projects/demo/tickets/31/move",
			`{"position":"last"}`, http.StatusForbidden},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			q := ticketRouteFake(t, "project_viewer", "ticket.view")
			rec := callAsMember(q, c.method, c.path, c.body)
			if rec.Code != c.want {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, c.want, rec.Body.String())
			}
		})
	}
}

// ticket.create を持つメンバーは作れる。並べ替えは ticket.edit が要る。
func TestTicketRoutesAllowCreateForMember(t *testing.T) {
	q := ticketRouteFake(t, "project_member", "ticket.view", "ticket.create")
	rec := callAsMember(q, http.MethodPost, "/api/v1/projects/demo/tickets",
		`{"type":"task","title":"作れる"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (%s)", rec.Code, rec.Body.String())
	}

	// ticket.edit を持たないので並べ替えは 403
	q2 := ticketRouteFake(t, "project_member", "ticket.view", "ticket.create")
	rec2 := callAsMember(q2, http.MethodPost, "/api/v1/projects/demo/tickets/31/move",
		`{"position":"last"}`)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 (%s)", rec2.Code, rec2.Body.String())
	}
}

func TestTicketRoutesAllowMoveWithTicketEdit(t *testing.T) {
	q := ticketRouteFake(t, "project_owner", "ticket.view", "ticket.create", "ticket.edit")
	rec := callAsMember(q, http.MethodPost, "/api/v1/projects/demo/tickets/31/move",
		`{"position":"last"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
}

// **非メンバーには 404**（Design.md 6.4.5「存在を隠す」）。403 ではない。
func TestTicketRoutesHideProjectFromNonMember(t *testing.T) {
	q := ticketRouteFake(t, "") // プロジェクトは在るが非メンバー
	rec := callAsMember(q, http.MethodGet, "/api/v1/projects/demo/tickets", "")
	if rec.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404 (%s)", rec.Code, rec.Body.String())
	}
}

// 状態変更系は CSRF を要求する（2.4）。
func TestTicketWriteRequiresCSRF(t *testing.T) {
	q := ticketRouteFake(t, "project_member", "ticket.view", "ticket.create")
	req := httptest.NewRequest(http.MethodPost, "/api/v1/projects/demo/tickets",
		strings.NewReader(`{"type":"task","title":"x"}`))
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tokenAs(q, auth.SystemRoleNone)})
	// CSRF を付けない。
	rec := httptest.NewRecorder()
	router(q).ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 (%s)", rec.Code, rec.Body.String())
	}
	if got := errorOf(t, rec).Code; got != "csrf_failed" {
		t.Errorf("error.code = %q, want csrf_failed", got)
	}
}

// ── チケット1件のルート（手順17a。ApiDesign.md 9.5 / 9.6 / 9.7）──────
//
// **ここで見るのはルート定義の宣言だけ**である（Design.md 6.4.4）。中身の
// 検証は tickets_detail_test.go にある。

// detailRouteFake は seq=31 が読める状態にした routes 用のフェイク。
func detailRouteFake(t *testing.T, projectRole string, perms ...string) *fakeQuerier {
	t.Helper()
	q := ticketRouteFake(t, projectRole, perms...)
	q.ticket.bySeq[31] = ticketDetailRow()
	q.ticket.idBySeq[31] = testTicketID
	q.ticket.typeByID = map[string]string{}
	q.ticket.updateRows = 1
	q.ticket.deleteRows = 1
	withReviewWorkflow(q)
	return q
}

// ticket.view しか持たない閲覧者は、詳細は読めるが編集・削除・遷移はできない。
func TestTicketDetailRoutesSplitPermissions(t *testing.T) {
	const path = "/api/v1/projects/demo/tickets/31"
	cases := []struct {
		name   string
		method string
		path   string
		body   string
		want   int
	}{
		{"詳細は読める", http.MethodGet, path, "", http.StatusOK},
		{"遷移先も読める", http.MethodGet, path + "/transitions", "", http.StatusOK},
		{"編集できない", http.MethodPatch, path, `{"title":"x"}`, http.StatusForbidden},
		{"削除できない", http.MethodDelete, path, "", http.StatusForbidden},
		{"遷移できない", http.MethodPost, path + "/transition",
			`{"to":"review"}`, http.StatusForbidden},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			q := detailRouteFake(t, "project_viewer", "ticket.view")
			req := detailRouteReq(q, c.method, c.path, c.body)
			rec := httptest.NewRecorder()
			routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).ServeHTTP(rec, req)
			if rec.Code != c.want {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, c.want, rec.Body.String())
			}
		})
	}
}

// **ticket.delete だけは「持たない人」が実在する**——operator は
// 持たず、administrator と project_owner だけが持つ（migration 0010）。
// ここでは編集・遷移が通ることと、削除だけが 403 になることを並べて見る。
func TestTicketDeleteNeedsItsOwnPermission(t *testing.T) {
	const path = "/api/v1/projects/demo/tickets/31"
	perms := []string{"ticket.view", "ticket.edit", "ticket.transition", "ticket.assign"}

	// **まず「編集と遷移は通る」ことを確かめる。** これを測らないと、
	// 下の 403 は「何をやっても 403」の実装でも緑になる。
	q := detailRouteFake(t, "project_member", perms...)
	rec := httptest.NewRecorder()
	routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).
		ServeHTTP(rec, detailRouteReq(q, http.MethodPatch, path, `{"title":"編集できる"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}

	q2 := detailRouteFake(t, "project_member", perms...)
	rec2 := httptest.NewRecorder()
	routerWithDeps(Deps{Queries: q2, Tx: &fakeTxRunner{q: q2}}).
		ServeHTTP(rec2, detailRouteReq(q2, http.MethodPost, path+"/transition", `{"to":"review"}`))
	if rec2.Code != http.StatusOK {
		t.Fatalf("transition status = %d, want 200 (%s)", rec2.Code, rec2.Body.String())
	}

	// ticket.delete を持たないので削除だけ 403。
	q3 := detailRouteFake(t, "project_member", perms...)
	rec3 := httptest.NewRecorder()
	routerWithDeps(Deps{Queries: q3, Tx: &fakeTxRunner{q: q3}}).
		ServeHTTP(rec3, detailRouteReq(q3, http.MethodDelete, path, ""))
	if rec3.Code != http.StatusForbidden {
		t.Fatalf("DELETE status = %d, want 403 (%s)", rec3.Code, rec3.Body.String())
	}

	// 持たせれば通る。
	q4 := detailRouteFake(t, "project_member", append(perms, "ticket.delete")...)
	rec4 := httptest.NewRecorder()
	routerWithDeps(Deps{Queries: q4, Tx: &fakeTxRunner{q: q4}}).
		ServeHTTP(rec4, detailRouteReq(q4, http.MethodDelete, path, ""))
	if rec4.Code != http.StatusNoContent {
		t.Fatalf("DELETE status = %d, want 204 (%s)", rec4.Code, rec4.Body.String())
	}
}

// **/tickets/{seq} と /tickets/{seq}/move が衝突していないこと**（routes.go）。
// chi は静的なセグメントをパラメータより先に照合するが、宣言の順序を変えた
// ときに気づけるよう明示で測る。
func TestTicketSeqAndSubroutesDoNotCollide(t *testing.T) {
	q := detailRouteFake(t, "project_owner",
		"ticket.view", "plan.view", "ticket.edit", "ticket.transition", "ticket.delete")
	q.ticket.sortRowBySeq[31] = gen.GetTicketSortRowRow{
		ID: testTicketID, Type: "task", SortKey: txt("0|n:"), Version: 1,
	}

	cases := []struct {
		name   string
		method string
		path   string
		body   string
		want   int
	}{
		{"詳細", http.MethodGet, "/api/v1/projects/demo/tickets/31", "", http.StatusOK},
		{"move", http.MethodPost, "/api/v1/projects/demo/tickets/31/move",
			`{"position":"last"}`, http.StatusOK},
		{"transitions", http.MethodGet, "/api/v1/projects/demo/tickets/31/transitions",
			"", http.StatusOK},
		// 手順18a で足した3つの子資源（9.8 / 9.9 / 9.10.1）。
		{"comments", http.MethodGet, "/api/v1/projects/demo/tickets/31/comments",
			"", http.StatusOK},
		{"dod", http.MethodGet, "/api/v1/projects/demo/tickets/31/dod",
			"", http.StatusOK},
		{"links", http.MethodGet, "/api/v1/projects/demo/tickets/31/links",
			"", http.StatusOK},
		// 手順26c で足した完了レポート（9.15）。**/tickets/{seq} と衝突しない
		// ことに加え、必要権限が ticket.transition であることも通っている。**
		{"reports", http.MethodPost, "/api/v1/projects/demo/tickets/31/reports",
			`{"status":"completed"}`, http.StatusCreated},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).
				ServeHTTP(rec, detailRouteReq(q, c.method, c.path, c.body))
			if rec.Code != c.want {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, c.want, rec.Body.String())
			}
		})
	}
}

// **外部参照の更新系は ticket.edit ではなく ticket.reference.edit を要る**
// （9.10.2。0027）。
//
// **ticket.edit を持っていても通らないことを測る。** 切り出しの目的は
// 「エージェントに開ける範囲を ticket.edit より狭くする」ことなので、
// **ticket.edit で素通りしたら切り出しは効いていない。**
//
// **ハンドラ単体では測れない**——ミドルウェアの宣言そのものが対象である
// （references_test.go はハンドラを直接呼ぶので権限を通らない）。
func TestReferenceWritesNeedTheirOwnPermission(t *testing.T) {
	const path = "/api/v1/projects/demo/tickets/31/references"
	const body = `{"kind":"code","repository":"my-app","branch":"feature/pb-68"}`

	// **まず「持っていれば通る」ことを確かめる。** これを測らないと、
	// 下の 403 は「何をやっても 403」の実装でも緑になる。
	t.Run("ticket.reference.edit があれば作れる", func(t *testing.T) {
		q := detailRouteFake(t, "project_member",
			"ticket.view", "ticket.edit", "ticket.reference.edit")
		rec := httptest.NewRecorder()
		routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).
			ServeHTTP(rec, detailRouteReq(q, http.MethodPost, path, body))
		if rec.Code != http.StatusCreated {
			t.Fatalf("status = %d, want 201 (%s)", rec.Code, rec.Body.String())
		}
	})

	t.Run("ticket.edit だけでは作れない", func(t *testing.T) {
		q := detailRouteFake(t, "project_member", "ticket.view", "ticket.edit")
		rec := httptest.NewRecorder()
		routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).
			ServeHTTP(rec, detailRouteReq(q, http.MethodPost, path, body))
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403 (%s)", rec.Code, rec.Body.String())
		}
	})

	// **読みは ticket.view のままである**（9.10.2）。切り出しで読めなくなって
	// いないことを並べて見る。
	t.Run("読みは ticket.view のまま", func(t *testing.T) {
		q := detailRouteFake(t, "project_viewer", "ticket.view")
		rec := httptest.NewRecorder()
		routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).
			ServeHTTP(rec, detailRouteReq(q, http.MethodGet, path, ""))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
		}
	})
}

// **コメントの DELETE は OR の必要権限を持つ**（9.8）。手順18a。
//
// RequireAnyProjectPermission が「どちらか一方でも通す」ことを、ルータ越しに
// 3通りで測る。**ハンドラ単体では測れない**——ミドルウェアの宣言そのものが
// 対象だからである（comments_test.go は「自分のものか」の側を見ている）。
func TestDeleteCommentAcceptsEitherPermission(t *testing.T) {
	const path = "/api/v1/projects/demo/tickets/31/comments/" + testCommentID

	cases := []struct {
		name  string
		perms []string
		want  int
	}{
		// 自分のコメントなので edit_own だけで通る。
		{"edit_own のみ", []string{"ticket.view", "comment.edit_own"}, http.StatusNoContent},
		// delete_any だけでも通る（**カスタムロールでこの組み合わせが作れる**）。
		{"delete_any のみ", []string{"ticket.view", "comment.delete_any"}, http.StatusNoContent},
		// どちらも無ければミドルウェアで 403。
		{"どちらも無い", []string{"ticket.view"}, http.StatusForbidden},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			q := detailRouteFake(t, "project_member", c.perms...)
			q.ticket.commentRows = []gen.GetTicketCommentRow{
				sampleComment(testCommentID, "自分の本文", "discussion", testActorID, baseTime),
			}
			rec := httptest.NewRecorder()
			routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).
				ServeHTTP(rec, detailRouteReq(q, http.MethodDelete, path, ""))
			if rec.Code != c.want {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, c.want, rec.Body.String())
			}
		})
	}
}

// detailRouteReq は callAsMember と同じ組み立てに If-Match を足したもの。
//
// **PATCH は If-Match が無いと 422 になり、認可の判定に届かない**（2.8）。
// 権限の宣言を測るテストが、ヘッダの欠落で落ちないようにする。
func detailRouteReq(q *fakeQuerier, method, path, body string) *http.Request {
	var req *http.Request
	if body == "" {
		req = httptest.NewRequest(method, path, nil)
	} else {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
	}
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tokenAs(q, auth.SystemRoleNone)})
	if method != http.MethodGet {
		addCSRF(req)
	}
	if method == http.MethodPatch {
		req.Header.Set("If-Match", `"3"`)
	}
	return req
}

// ── ダッシュボード（ApiDesign.md 9.13。手順19a）─────────────────

// dashRouteFake はダッシュボードの2本を叩ける状態のフェイクを返す。
//
// **project.view と ticket.view を別のロールに分けてある。** 9.13 は2本とも
// project.view を要求しており、ticket.view しか持たないロールでは通らないことを
// ここで測る。
func dashRouteFake(t *testing.T, projectRole string) *fakeQuerier {
	t.Helper()
	q := newFake(t)
	// システムロール側から project.view を外す。残したままだと、プロジェクト
	// ロールを持たない利用者にも権限が渡り、「メンバーかどうか」ではなく
	// 「システムロール」を測ることになる（tagRouteFake と同じ理由）。
	q.permissions[auth.SystemRoleNone] = []string{}
	// メンバーは種類ごとの閲覧を持ち、閲覧者は ticket.view と project.view だけを持つ
	// （Design.md 6.4.6。旧い権限では集計・活動履歴に届かないことを測る）。
	q.permissions["project_viewer"] = []string{"ticket.view", "project.view"}
	q.permissions["project_member"] = []string{"ticket.view", "project.view", "analytics.view", "activity.view"}
	q.projectIDByKey = map[string]string{"demo": testProjectID}
	q.ticket.activityAll = nil
	q.withProjectMember("demo", projectRole)
	return q
}

// **集計・推移は analytics.view、活動履歴は activity.view（と ticket.view）である**（9.13、
// Design.md 6.4.6）。project.view と ticket.view だけでは通らない。
func TestDashboardRoutesRequireDataViewPermissions(t *testing.T) {
	paths := []string{
		"/api/v1/projects/demo/stats",
		"/api/v1/projects/demo/activity",
		"/api/v1/projects/demo/ticket-trends",
	}
	for _, path := range paths {
		t.Run(path+"/member", func(t *testing.T) {
			rec := callAsMember(dashRouteFake(t, "project_member"), http.MethodGet, path, "")
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
			}
		})
		t.Run(path+"/viewer", func(t *testing.T) {
			// ticket.view と project.view はあるが種類の権限が無い。**403 であって 404 ではない**
			// ——到達はできる（メンバーである）が権限が足りない。
			rec := callAsMember(dashRouteFake(t, "project_viewer"), http.MethodGet, path, "")
			if rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403 (%s)", rec.Code, rec.Body.String())
			}
		})
	}
}

// **非メンバーには 404**（Design.md 6.4.5「存在を隠す」）。
func TestDashboardRoutesHideProjectFromNonMember(t *testing.T) {
	for _, path := range []string{
		"/api/v1/projects/demo/stats",
		"/api/v1/projects/demo/activity",
		"/api/v1/projects/demo/ticket-trends",
	} {
		rec := callAsMember(dashRouteFake(t, ""), http.MethodGet, path, "")
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404 (%s)", path, rec.Code, rec.Body.String())
		}
	}
}

// **stats / activity は静的なセグメントで、{seq} 配下と衝突しない。**
// chi は静的なセグメントをパラメータより先に照合する。
func TestDashboardRoutesDoNotCollideWithTicketRoutes(t *testing.T) {
	q := dashRouteFake(t, "project_member")
	rec := callAsMember(q, http.MethodGet, "/api/v1/projects/demo/stats", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("stats: status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if !slices.Contains(q.opLog, "GetProjectTicketStats") {
		t.Errorf("stats のハンドラに届いていない: %v", q.opLog)
	}

	q2 := dashRouteFake(t, "project_member")
	rec2 := callAsMember(q2, http.MethodGet, "/api/v1/projects/demo/activity", "")
	if rec2.Code != http.StatusOK {
		t.Fatalf("activity: status = %d, want 200 (%s)", rec2.Code, rec2.Body.String())
	}
	if !slices.Contains(q2.opLog, "ListActivity") && !slices.Contains(q2.opLog, "SummarizeActivity") {
		t.Errorf("activity のハンドラに届いていない: %v", q2.opLog)
	}
}

// ── プロジェクト文書のルート（手順22a。ApiDesign.md 10章）────────────
//
// **doc.edit は operator と project_member が持たない**（DbDesign.md 8.1.4）。
// **「その操作ができない人」が、ここでは実在する**
// ——これまでの宣言は operator がシステムロール側から通ってしまい、403 を
// 一度も出せなかった（Design.md 付録A の論点③）。

// docRouteFake は「プロジェクト demo のメンバーだが doc.edit を持たない」状態を
// 作る。0017 の割り当て（8.1.4）をそのまま写してある。
func docRouteFake(t *testing.T, projectRole string) *fakeQuerier {
	t.Helper()
	q := newFake(t)
	// システムロール側の operator は doc.view を持ち doc.edit を持たない（8.1.4）。
	q.permissions[auth.SystemRoleNone] = []string{"project.view", "doc.view"}
	q.permissions["project_member"] = []string{"doc.view"}
	q.permissions["project_viewer"] = []string{"doc.view"}
	q.permissions["project_owner"] = []string{"doc.view", "doc.edit"}
	q.projectIDByKey = map[string]string{"demo": testProjectID}
	q.docs = docFakeState{
		tree: []gen.ListDocumentTreeRow{
			{ID: testDocRulesID, Slug: "rules", Title: "規約", SortOrder: 20, Version: 3, Classification: "general"},
		},
		byID: map[string]gen.GetDocumentRow{
			testDocRulesID: {ID: testDocRulesID, Slug: "rules", Title: "規約", Version: 3, Classification: "general"},
		},
		bodies:         map[string]string{testDocRulesID: "本文\n"},
		nextSortOrder:  30,
		nextRevisionNo: 4,
		updateRows:     1,
		deleteRows:     1,
		revisionByNo:   map[int32]gen.GetDocumentRevisionRow{},
	}
	q.withProjectMember("demo", projectRole)
	return q
}

// doc.view しか持たないメンバーは、読めるが書けない。
func TestDocRoutesSplitReadAndWritePermissions(t *testing.T) {
	const base = "/api/v1/projects/demo/docs"
	cases := []struct {
		name   string
		method string
		path   string
		body   string
		want   int
	}{
		{"目次は読める", http.MethodGet, base, "", http.StatusOK},
		{"本文は読める", http.MethodGet, base + "/rules", "", http.StatusOK},
		{"履歴は読める", http.MethodGet, base + "/rules/_revisions", "", http.StatusOK},
		{"作れない", http.MethodPost, base, `{"slug":"x","title":"題"}`, http.StatusForbidden},
		{"編集できない", http.MethodPatch, base + "/rules", `{"title":"新"}`, http.StatusForbidden},
		{"削除できない", http.MethodDelete, base + "/rules", "", http.StatusForbidden},
	}
	for _, role := range []string{"project_member", "project_viewer"} {
		for _, c := range cases {
			t.Run(role+"/"+c.name, func(t *testing.T) {
				q := docRouteFake(t, role)
				rec := callAsMember(q, c.method, c.path, c.body)
				if rec.Code != c.want {
					t.Fatalf("status = %d, want %d (%s)", rec.Code, c.want, rec.Body.String())
				}
			})
		}
	}
}

// doc.edit を持つプロジェクト管理者は書ける。
func TestDocRoutesAllowProjectAdmin(t *testing.T) {
	q := docRouteFake(t, "project_owner")
	rec := callAsMember(q, http.MethodPost, "/api/v1/projects/demo/docs",
		`{"slug":"decisions","title":"判断の記録"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (%s)", rec.Code, rec.Body.String())
	}
}

// **非メンバーには 404**（Design.md 6.4.5「存在を隠す」）。403 ではない。
func TestDocRoutesHideProjectFromNonMember(t *testing.T) {
	q := docRouteFake(t, "")
	for _, path := range []string{
		"/api/v1/projects/demo/docs",
		"/api/v1/projects/demo/docs/rules",
	} {
		rec := callAsMember(q, http.MethodGet, path, "")
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404 (%s)", path, rec.Code, rec.Body.String())
		}
	}
}

// /docs と /docs/* は衝突しない（chi は静的なセグメントを先に照合する）。
func TestDocRoutesWildcardDoesNotSwallowIndex(t *testing.T) {
	q := docRouteFake(t, "project_owner")
	rec := callAsMember(q, http.MethodGet, "/api/v1/projects/demo/docs", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("目次: status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"items"`) {
		t.Errorf("目次の応答になっていない: %s", rec.Body.String())
	}
}

// 状態変更系は CSRF を要求する（2.4）。
func TestDocWriteRequiresCSRF(t *testing.T) {
	q := docRouteFake(t, "project_owner")
	req := httptest.NewRequest(http.MethodPost, "/api/v1/projects/demo/docs",
		strings.NewReader(`{"slug":"x","title":"題"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tokenAs(q, auth.SystemRoleNone)})
	rec := httptest.NewRecorder()
	routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 (%s)", rec.Code, rec.Body.String())
	}
	if got := errorOf(t, rec).Code; got != "csrf_failed" {
		t.Errorf("error.code = %q, want csrf_failed", got)
	}
}

// ── 書き込みの口の閲覧権限（Design.md 6.4.6）──────────────────────────────

// allPermissionKeysForRouteTest は権限カタログの全キー（Design.md 6.4.2）。評価を除く。
var allPermissionKeysForRouteTest = []string{
	"project.view", "project.create", "project.edit", "project.archive", "project.delete",
	"project.membership.manage", "project.planning.manage", "tag.edit", "sprint.manage",
	"schedule_baseline.create", "plan.view", "analytics.view", "activity.view",
	"ticket.view", "ticket.create", "ticket.edit", "ticket.transition", "ticket.close",
	"ticket.assign", "ticket.delete", "ticket.reference.edit", "ticket.self_edit",
	"ticket.actual_point.edit", "ticket.plan.edit", "ticket.execution.edit",
	"comment.create", "comment.edit_own", "comment.delete_any", "doc.view", "doc.edit",
	"delegation.manage", "delegation.evaluate", "agent.register", "agent.run", "agent.manage",
	"role.manage",
}

// **チケット配下・文書・予定の書き込みの口は、閲覧の権限が無ければ必ず 403**（Design.md 6.4.6）。
// ルートを列挙して確かめるので、口を足したときに宣言を忘れると落ちる。書き込みの権限は
// 全部持たせ、閲覧の権限だけを1つ外す——403 になるのは閲覧の宣言があるときだけである。
func TestWriteRoutesRequireViewPermission(t *testing.T) {
	param := regexp.MustCompile(`\{[^}]+\}`)
	cases := []struct {
		view  string
		match func(path string) bool
	}{
		{"ticket.view", func(p string) bool { return strings.HasPrefix(p, "/api/v1/projects/{key}/tickets") }},
		{"plan.view", func(p string) bool {
			return strings.HasPrefix(p, "/api/v1/projects/{key}/schedule-baselines") ||
				strings.HasPrefix(p, "/api/v1/projects/{key}/tickets/{seq}/links") ||
				strings.HasPrefix(p, "/api/v1/projects/{key}/tickets/{seq}/reschedule")
		}},
		{"doc.view", func(p string) bool { return strings.HasPrefix(p, "/api/v1/projects/{key}/docs") }},
	}
	for _, c := range cases {
		t.Run(c.view, func(t *testing.T) {
			q := newFake(t)
			q.permissions[auth.SystemRoleNone] = []string{}
			q.permissions["project_member"] = slices.DeleteFunc(slices.Clone(allPermissionKeysForRouteTest),
				func(p string) bool { return p == c.view })
			q.projectIDByKey = map[string]string{"demo": testProjectID}
			q.withProjectMember("demo", "project_member")

			routes, ok := routerWithDeps(Deps{Queries: q, Tx: &fakeTxRunner{q: q}}).(chi.Routes)
			if !ok {
				t.Fatal("ルータが chi.Routes でない")
			}
			tested := 0
			if err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
				if method == http.MethodGet || method == http.MethodHead || !c.match(route) {
					return nil
				}
				path := strings.ReplaceAll(route, "/*", "/rules")
				path = param.ReplaceAllStringFunc(path, func(p string) string {
					switch p {
					case "{key}":
						return "demo"
					case "{seq}", "{version}":
						return "1"
					default:
						return "01K0000000000000000000000A"
					}
				})
				tested++
				if rec := callAsMember(q, method, path, `{}`); rec.Code != http.StatusForbidden {
					t.Errorf("%s %s：%s が無いのに status = %d, want 403（body=%s）",
						method, route, c.view, rec.Code, rec.Body.String())
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if tested == 0 {
				t.Fatalf("%s：対象の書き込みの口が1本も見つからない（列挙の条件が外れている）", c.view)
			}
			t.Logf("%s：%d 本を確かめた", c.view, tested)
		})
	}
}
