package v1

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/backup"
	"github.com/boyaki-machine/project-backyard/server/internal/store"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
	"github.com/boyaki-machine/project-backyard/server/internal/ulidgen"
)

// stubBackups は書き出しの口の代役。**ここで見たいのは認可であって書庫の中身ではない**
// （書庫そのものは backup パッケージの試験が見る）。
type stubBackups struct{}

func (stubBackups) Dump(_ context.Context, w io.Writer) error {
	_, err := w.Write([]byte("stub"))
	return err
}
func (stubBackups) CaptureSession(context.Context, string) (*backup.KeptRow, error) { return nil, nil }
func (stubBackups) Restore(context.Context, string, io.Reader, *backup.KeptRow) (backup.Result, error) {
	return backup.Result{}, fmt.Errorf("stub は取り込まない")
}
func (stubBackups) OwnerURL(string, string) string { return "" }

// TestSystemRolesIntegration はシステムロールの再編（Design.md 6.4.3、DbDesign.md 6.35）を
// 実 DB とルート定義ごと確かめる。
//
//   - 一般の利用者（システムロールなし）は所属するプロジェクトだけを見て、ロールのとおりに操作する
//   - pb_operator は日々の保守ができ、プロジェクトの中身には届かず、管理者を保守できない
//   - pb_administrator だけが持つ操作（取り込み・TLS・設定・削除・ロールの付与）を pb_operator は行えない
func TestSystemRolesIntegration(t *testing.T) {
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
	r := routerWithDeps(Deps{Queries: q, Tx: store.NewTxRunner(pool), Backups: stubBackups{}})

	uniq := strings.ToLower(ulidgen.New()[18:])
	seed := func(label, role string) (string, string) {
		id := ulidgen.New()
		email := "sysrole-" + label + "-" + uniq + "@example.com"
		seedUserWithRole(t, ctx, pool, q, id, email, role)
		return id, email
	}
	adminID, adminEmail := seed("admin", auth.SystemRoleAdministrator)
	admin2ID, _ := seed("admin2", auth.SystemRoleAdministrator)
	opsID, opsEmail := seed("ops", auth.SystemRoleOperator)
	plainID, plainEmail := seed("plain", auth.SystemRoleNone)
	_ = adminID

	adminSession := loginAs(t, r, adminEmail)
	opsSession := loginAs(t, r, opsEmail)
	plainSession := loginAs(t, r, plainEmail)

	// 後始末：作ったプロジェクトと、pb_operator が作ったユーザー。
	var projectKeys []string
	var createdUsers []string
	t.Cleanup(func() {
		bg := context.Background()
		for _, key := range projectKeys {
			if _, err := pool.Exec(bg, `DELETE FROM audit_log WHERE detail->>'project_key' = $1`, key); err != nil {
				t.Errorf("監査ログの後始末に失敗した: %v", err)
			}
			if _, err := pool.Exec(bg, `DELETE FROM project WHERE key = $1`, key); err != nil {
				t.Errorf("プロジェクトの後始末に失敗した: %v", err)
			}
		}
		for _, id := range createdUsers {
			if _, err := pool.Exec(bg, `DELETE FROM audit_log WHERE actor_id = $1 OR target_id = $1`, id); err != nil {
				t.Errorf("監査ログの後始末に失敗した: %v", err)
			}
			if _, err := pool.Exec(bg, `DELETE FROM actor WHERE id = $1`, id); err != nil {
				t.Errorf("ユーザーの後始末に失敗した: %v", err)
			}
		}
	})
	createProject := func(t *testing.T, session, label string) string {
		t.Helper()
		key := "sr" + label + "-" + uniq[:6]
		rec := postWithCookie(r, "/api/v1/projects", session,
			fmt.Sprintf(`{"key":%q,"name":"システムロール %s","workflow_template":"simple"}`, key, label))
		if rec.Code != http.StatusCreated {
			t.Fatalf("プロジェクト %s を作れない status = %d（body=%s）", key, rec.Code, rec.Body.String())
		}
		projectKeys = append(projectKeys, key)
		return key
	}

	// アドミニストレータのプロジェクト。pb_operator と一般の利用者は所属しない。
	adminKey := createProject(t, adminSession, "adm")
	adminBase := "/api/v1/projects/" + adminKey
	ticket := createTicketIT(t, r, adminSession, adminBase, `{"type":"task","title":"中身のチケット"}`)
	ticketPath := fmt.Sprintf("%s/tickets/%d", adminBase, int(ticket["seq"].(float64)))

	listKeys := func(t *testing.T, session string) map[string]any {
		t.Helper()
		rec := getWithCookie(r, "/api/v1/projects?status=all&per_page=200", session)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /projects status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		out := map[string]any{}
		for _, it := range viewOf(t, rec)["items"].([]any) {
			m := it.(map[string]any)
			out[m["key"].(string)] = fmt.Sprint(m["my_roles"])
		}
		return out
	}

	// ── 一般の利用者（完了条件 30）─────────────────────────────

	t.Run("一般の利用者は所属するプロジェクトだけを見て、ロールのとおりに操作する", func(t *testing.T) {
		if _, ok := listKeys(t, plainSession)[adminKey]; ok {
			t.Fatalf("所属しないプロジェクト %s が一覧に出ている", adminKey)
		}
		if rec := getWithCookie(r, adminBase+"/tickets", plainSession); rec.Code != http.StatusNotFound {
			t.Fatalf("所属前のチケット一覧 status = %d, want 404", rec.Code)
		}

		// pb_operator が所属を付与する（完了条件 40 の「所属の付与」も兼ねる）。
		path := "/api/v1/admin/users/" + plainID + "/memberships/" + adminKey
		if rec := putWithCookie(r, path, opsSession, `{"roles":["project_member"]}`); rec.Code != http.StatusOK {
			t.Fatalf("pb_operator の所属の付与 status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}

		keys := listKeys(t, plainSession)
		if role, ok := keys[adminKey]; !ok || role != "[project_member]" {
			t.Fatalf("一覧 = %v, want %s が project_member で出る", keys, adminKey)
		}
		if rec := getWithCookie(r, adminBase+"/tickets", plainSession); rec.Code != http.StatusOK {
			t.Errorf("メンバーのチケット一覧 status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		if rec := postWithCookie(r, adminBase+"/tickets", plainSession, `{"type":"task","title":"メンバーが作る"}`); rec.Code != http.StatusCreated {
			t.Errorf("メンバーのチケット作成 status = %d, want 201（body=%s）", rec.Code, rec.Body.String())
		}
		// project_member はアーカイブできない。所属しているので 404 ではなく 403。
		if rec := postWithCookie(r, adminBase+"/archive", plainSession, ""); rec.Code != http.StatusForbidden {
			t.Errorf("メンバーのアーカイブ status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
		}
		// 管理の口には届かない。
		if rec := getWithCookie(r, "/api/v1/admin/users", plainSession); rec.Code != http.StatusForbidden {
			t.Errorf("一般の利用者の /admin/users status = %d, want 403", rec.Code)
		}
	})

	// ── pb_operator にできること（完了条件 40・70）───────────────

	t.Run("pb_operator は日々の保守ができる", func(t *testing.T) {
		// ユーザーの追加（システムロールなし）とパスワードのリセット。
		rec := postWithCookie(r, "/api/v1/admin/users", opsSession,
			`{"display_name":"保守で追加","email":"sysrole-new-`+uniq+`@example.com"}`)
		if rec.Code != http.StatusCreated {
			t.Fatalf("ユーザーの追加 status = %d, want 201（body=%s）", rec.Code, rec.Body.String())
		}
		newID := viewOf(t, rec)["id"].(string)
		createdUsers = append(createdUsers, newID)
		if rec := postWithCookie(r, "/api/v1/admin/users/"+newID+"/password-reset", opsSession, ""); rec.Code != http.StatusOK {
			t.Errorf("パスワードのリセット status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}

		// プロジェクトの作成。
		createProject(t, opsSession, "ops")

		// 全プロジェクトが一覧に出る。所属しない行の my_roles は空配列。
		keys := listKeys(t, opsSession)
		if role, ok := keys[adminKey]; !ok || role != "[]" {
			t.Errorf("一覧の %s = %v（present=%v）, want my_roles=[] で出る", adminKey, role, ok)
		}

		// 所属しないプロジェクトのアーカイブと復帰。
		for _, action := range []string{"archive", "unarchive"} {
			if rec := postWithCookie(r, adminBase+"/"+action, opsSession, ""); rec.Code != http.StatusOK {
				t.Errorf("%s status = %d, want 200（body=%s）", action, rec.Code, rec.Body.String())
			}
		}

		// バックアップの書き出し。
		if rec := getWithCookie(r, "/api/v1/admin/backup.tar.gz", opsSession); rec.Code != http.StatusOK {
			t.Errorf("バックアップの書き出し status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
	})

	t.Run("pb_operator は監査ログを全カテゴリで読め、CSV で書き出せる", func(t *testing.T) {
		label := fmt.Sprintf("%s-%d", adminKey, int(ticket["seq"].(float64)))
		rec := getWithCookie(r, "/api/v1/admin/audit?category=ticket&q="+label, opsSession)
		if rec.Code != http.StatusOK {
			t.Fatalf("監査ログ status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		var body struct {
			Total int `json:"total"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("応答が JSON でない: %v", err)
		}
		// 所属しないプロジェクトのチケットの活動も見える（#385 の決めたこと）。
		if body.Total < 1 {
			t.Errorf("チケットの活動 = %d件, want 1件以上", body.Total)
		}
		csv := getWithCookie(r, "/api/v1/admin/audit.csv?category=ticket&q="+label, opsSession)
		if csv.Code != http.StatusOK || !strings.Contains(csv.Body.String(), label) {
			t.Errorf("CSV status = %d, %s を含むはず（body=%s）", csv.Code, label, csv.Body.String())
		}
	})

	t.Run("pb_operator は所属しないプロジェクトの中身に届かない（404）", func(t *testing.T) {
		for _, path := range []string{
			adminBase,
			adminBase + "/tickets",
			ticketPath,
			adminBase + "/docs",
			adminBase + "/stats",
			adminBase + "/activity",
		} {
			if rec := getWithCookie(r, path, opsSession); rec.Code != http.StatusNotFound {
				t.Errorf("GET %s status = %d, want 404（body=%s）", path, rec.Code, rec.Body.String())
			}
		}
	})

	// ── 昇格の経路を断つ（完了条件 50）──────────────────────────

	t.Run("pb_operator はシステムロールを変えられない", func(t *testing.T) {
		for _, c := range []struct{ id, body string }{
			{opsID, `{"system_role":"pb_administrator"}`},   // 自分を上げる
			{plainID, `{"system_role":"pb_administrator"}`}, // 他人を上げる
			{admin2ID, `{"system_role":null}`},              // 管理者を下げる
		} {
			v := userVersion(t, r, adminSession, c.id)
			if rec := putSystemRoleAs(r, opsSession, c.id, v, c.body); rec.Code != http.StatusForbidden {
				t.Errorf("PUT system-role %s %s status = %d, want 403（body=%s）", c.id, c.body, rec.Code, rec.Body.String())
			}
		}
		// システムロールを付けたユーザーの追加もできない。
		rec := postWithCookie(r, "/api/v1/admin/users", opsSession,
			`{"display_name":"昇格","email":"sysrole-up-`+uniq+`@example.com","system_role":"pb_administrator"}`)
		if rec.Code != http.StatusForbidden {
			t.Errorf("ロール付きの追加 status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
		}
		// PATCH での変更は受け付けない（422）。
		v := userVersion(t, r, adminSession, plainID)
		if rec := patchUserAs(r, opsSession, plainID, v, `{"system_role":"pb_administrator"}`); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("PATCH の system_role status = %d, want 422（body=%s）", rec.Code, rec.Body.String())
		}
		// アドミニストレータなら変えられる（対照）。
		v = userVersion(t, r, adminSession, plainID)
		if rec := putSystemRoleAs(r, adminSession, plainID, v, `{"system_role":"pb_operator"}`); rec.Code != http.StatusOK {
			t.Fatalf("アドミニストレータの付与 status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
		v = userVersion(t, r, adminSession, plainID)
		if rec := putSystemRoleAs(r, adminSession, plainID, v, `{"system_role":null}`); rec.Code != http.StatusOK {
			t.Fatalf("アドミニストレータの解除 status = %d, want 200（body=%s）", rec.Code, rec.Body.String())
		}
	})

	t.Run("pb_operator は管理者を保守できない（403）", func(t *testing.T) {
		base := "/api/v1/admin/users/" + admin2ID
		v := userVersion(t, r, adminSession, admin2ID)
		for _, c := range []struct {
			name string
			call func() int
		}{
			{"パスワードのリセット", func() int { return postWithCookie(r, base+"/password-reset", opsSession, "").Code }},
			{"第2要素の解除", func() int { return postWithCookie(r, base+"/mfa/reset", opsSession, "").Code }},
			{"パスキーの全削除", func() int { return postWithCookie(r, base+"/passkeys/reset", opsSession, "").Code }},
			{"セッションの失効", func() int { return postWithCookie(r, base+"/sessions/revoke", opsSession, "").Code }},
			{"無効化", func() int { return patchUserAs(r, opsSession, admin2ID, v, `{"is_active":false}`).Code }},
			{"削除", func() int { return deleteWithCookie(r, base, opsSession).Code }},
		} {
			if got := c.call(); got != http.StatusForbidden {
				t.Errorf("%s status = %d, want 403", c.name, got)
			}
		}
		// 読むことはできる。
		if rec := getWithCookie(r, base, opsSession); rec.Code != http.StatusOK {
			t.Errorf("管理者の詳細 status = %d, want 200", rec.Code)
		}
		// 管理者は消えていない・無効になっていない。
		var active bool
		if err := pool.QueryRow(ctx, `SELECT is_active FROM actor WHERE id = $1`, admin2ID).Scan(&active); err != nil || !active {
			t.Errorf("管理者の状態が変わっている（active=%v err=%v）", active, err)
		}
	})

	// ── pb_administrator だけの操作（完了条件 60）──────────────────

	t.Run("pb_operator は取り込み・TLS・設定・プロジェクトの削除を行えない", func(t *testing.T) {
		for _, c := range []struct {
			name string
			code int
		}{
			{"取り込み", postWithCookie(r, "/api/v1/admin/restore", opsSession, "").Code},
			{"TLS 証明書", getWithCookie(r, "/api/v1/admin/tls/certificates", opsSession).Code},
			{"システム設定", getWithCookie(r, "/api/v1/admin/settings", opsSession).Code},
			{"DB の状態", getWithCookie(r, "/api/v1/admin/database", opsSession).Code},
		} {
			if c.code != http.StatusForbidden {
				t.Errorf("%s status = %d, want 403", c.name, c.code)
			}
		}
		// 削除は、所属しないプロジェクトでは届かず（404）、自分のプロジェクト
		// （作成者として project_owner）でも権限が無い（403）。どちらも消えない。
		if rec := deleteWithCookie(r, adminBase, opsSession); rec.Code != http.StatusNotFound {
			t.Errorf("所属しないプロジェクトの削除 status = %d, want 404", rec.Code)
		}
		opsKey := projectKeys[len(projectKeys)-1]
		if rec := deleteWithCookie(r, "/api/v1/projects/"+opsKey, opsSession); rec.Code != http.StatusForbidden {
			t.Errorf("自分のプロジェクトの削除 status = %d, want 403（body=%s）", rec.Code, rec.Body.String())
		}
	})
}
