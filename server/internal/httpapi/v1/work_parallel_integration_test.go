package v1

import (
	"context"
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

// 作業記録は、委任の有無によらずチケットごとに1件ずつ同時に開ける（Design.md 8.5.7。pb-374）。
//
// 同じエージェント（同じトークン）が複数のチケットを並行して消化しても、チケットごとに
// 時間を分けて測れる。同じチケットへ2件目を開く・配分で重ねるのは、二重計上になるので拒む。
// 人も同じ規則に従う。
func TestParallelWorkIntegration(t *testing.T) {
	url := os.Getenv("PB_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("PB_TEST_DATABASE_URL が未設定のためスキップする")
	}
	ctx := context.Background()
	pool, err := store.NewPool(ctx, url)
	if err != nil {
		t.Fatalf("DBに接続できない: %v", err)
	}
	t.Cleanup(pool.Close)
	q := gen.New(pool)
	r := routerWithDeps(Deps{Queries: q, Tx: store.NewTxRunner(pool)})

	adminID := ulidgen.New()
	adminEmail := "work-par-admin-" + adminID + "@example.com"
	seedUserWithRole(t, ctx, pool, q, adminID, adminEmail, auth.SystemRoleAdministrator)
	session := loginAs(t, r, adminEmail)

	key := "work-par-" + strings.ToLower(adminID[len(adminID)-8:])
	var agentID string
	t.Cleanup(func() {
		bg := context.Background()
		// **プロジェクトを先に消す**（作業記録がエージェントを RESTRICT で参照する）。
		if _, err := pool.Exec(bg, `DELETE FROM project WHERE key = $1`, key); err != nil {
			t.Errorf("プロジェクトの後始末に失敗した: %v", err)
		}
		if agentID != "" {
			pool.Exec(bg, `DELETE FROM audit_log WHERE actor_id = $1`, agentID)
			if _, err := pool.Exec(bg, `DELETE FROM actor WHERE id = $1`, agentID); err != nil {
				t.Errorf("エージェントの後始末に失敗した: %v", err)
			}
		}
	})
	if rec := postWithCookie(r, "/api/v1/projects", session,
		fmt.Sprintf(`{"key":%q,"name":"並行する作業記録の結合テスト","workflow_template":"simple"}`, key)); rec.Code != http.StatusCreated {
		t.Fatalf("プロジェクト作成の status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	base := "/api/v1/projects/" + key

	rec := postWithCookie(r, "/api/v1/me/agents", session,
		fmt.Sprintf(`{"display_name":"agent","project_key":%q,"client_kind":"claude_code"}`, key))
	if rec.Code != http.StatusCreated {
		t.Fatalf("エージェント登録の status = %d（body=%s）", rec.Code, rec.Body.String())
	}
	var agent agentJSON
	decodeJSONBody(t, rec, &agent)
	agentID = agent.ID
	var token issuedAgentTokenJSON
	decodeJSONBody(t, postWithCookie(r, "/api/v1/me/agents/"+agent.ID+"/tokens", session, `{"expires_in_days":30}`), &token)

	// エージェントが作業記録を開けるのは、所有者が担当のチケットだけ。
	ticket := func(title string) int {
		t.Helper()
		rec := postWithCookie(r, base+"/tickets", session,
			fmt.Sprintf(`{"type":"task","title":%q,"assignee_id":%q}`, title, adminID))
		if rec.Code != http.StatusCreated {
			t.Fatalf("起票 status = %d（body=%s）", rec.Code, rec.Body.String())
		}
		return int(viewOf(t, rec)["seq"].(float64))
	}
	a, b, c := ticket("サーバ"), ticket("画面"), ticket("文書")

	for _, who := range []struct {
		name string
		post func(path, body string) *httptest.ResponseRecorder
	}{
		{"エージェント", func(path, body string) *httptest.ResponseRecorder { return bearerPost(r, path, token.Token, body) }},
		{"人", func(path, body string) *httptest.ResponseRecorder { return postWithCookie(r, path, session, body) }},
	} {
		start := func(seq int, body string) *httptest.ResponseRecorder {
			return who.post(fmt.Sprintf("%s/tickets/%d/work-sessions", base, seq), body)
		}
		works := map[int]string{}
		t.Run(who.name+"：委任が無くても、別のチケットなら同時に開ける", func(t *testing.T) {
			for _, seq := range []int{a, b} {
				rec := start(seq, fmt.Sprintf(`{"request_id":"%s-start-%d"}`, who.name, seq))
				if rec.Code != http.StatusOK {
					t.Fatalf("#%d の開始 status = %d, want 200（body=%s）", seq, rec.Code, rec.Body.String())
				}
				var w testWorkView
				decodeJSONBody(t, rec, &w)
				works[seq] = w.ID
			}
		})
		t.Run(who.name+"：同じチケットに2件目は開けない", func(t *testing.T) {
			rec := start(a, fmt.Sprintf(`{"request_id":"%s-again"}`, who.name))
			if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "このチケットで開いている作業") {
				t.Errorf("同じチケットでの2件目 status = %d, want 409（body=%s）", rec.Code, rec.Body.String())
			}
		})
		t.Run(who.name+"：開いた記録が配分しているチケットへは、配分で重ねられない", func(t *testing.T) {
			rec := start(c, fmt.Sprintf(`{"request_id":"%s-overlap","note":"共通","allocations":[{"seq":%d,"share":0.5},{"seq":%d,"share":0.5}]}`, who.name, c, b))
			if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), fmt.Sprintf("#%d に配分している開いた作業", b)) {
				t.Errorf("配分の重なり status = %d, want 409（body=%s）", rec.Code, rec.Body.String())
			}
			// 拒んだ開始は記録を残さない（トランザクションごと戻る）。
			var n int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM work_session ws JOIN ticket t ON t.id = ws.ticket_id
				JOIN project p ON p.id = t.project_id WHERE p.key = $1 AND t.seq = $2`, key, c).Scan(&n); err != nil {
				t.Fatalf("作業記録を数えられない: %v", err)
			}
			if n != 0 {
				t.Errorf("拒んだ開始の記録が %d 件残った", n)
			}
		})
		t.Run(who.name+"：開いている記録をすべて返す", func(t *testing.T) {
			var v map[string]any
			if who.name == "人" {
				v = viewOf(t, getWithCookie(r, fmt.Sprintf("%s/tickets/%d", base, b), session))
			} else {
				v = viewOf(t, bearerGet(r, fmt.Sprintf("%s/tickets/%d", base, b), token.Token))
			}
			wc, _ := v["work_context"].(map[string]any)
			if list, _ := wc["open_works"].([]any); len(list) != 2 {
				t.Fatalf("open_works = %v, want 2件", wc["open_works"])
			}
			if wc["open_work_id"] != works[b] {
				t.Errorf("代表 = %v, want #%d の記録 %s", wc["open_work_id"], b, works[b])
			}
		})
		t.Run(who.name+"：閉じれば、同じチケットで開き直せる", func(t *testing.T) {
			rec := who.post(fmt.Sprintf("%s/tickets/%d/work-sessions/%s/events", base, a, works[a]),
				fmt.Sprintf(`{"request_id":"%s-finish-a","action":"finish","result":"completed"}`, who.name))
			if rec.Code != http.StatusOK {
				t.Fatalf("終了 status = %d（body=%s）", rec.Code, rec.Body.String())
			}
			rec = start(a, fmt.Sprintf(`{"request_id":"%s-restart"}`, who.name))
			if rec.Code != http.StatusOK {
				t.Fatalf("開き直し status = %d（body=%s）", rec.Code, rec.Body.String())
			}
		})
	}
}
