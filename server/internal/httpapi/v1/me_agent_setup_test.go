package v1

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/boyaki-machine/project-backyard/server/internal/agentsetup"
	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/middleware"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// 自分の接続設定（ApiDesign.md 4.5.8、系統B）の単体テスト。
//
// **接続設定の中身そのものは internal/agentsetup のテストが見る。** ここで確かめるのは
// 応答の形・export_line の出し分け・URL の組み立て・404・zip の中身である。
// **二重に持つと、テンプレートを直すたびに2か所を直すことになる**（系統A と同じ方針）。

// connectFake は自分のエージェント1件が引ける状態のフェイクを返す。
func connectFake(kind string, envSuffix string) *fakeQuerier {
	suffix := pgtype.Text{}
	if envSuffix != "" {
		suffix = pgtype.Text{String: envSuffix, Valid: true}
	}
	return &fakeQuerier{
		agentRow: gen.FindMyAgentRow{
			ActorID:        "01K2AGENT0000000000000000",
			DisplayName:    "私の Claude Code",
			IsActive:       true,
			ClientKind:     kind,
			TokenEnvSuffix: suffix,
			ProjectID:      pgtype.Text{String: testProjectID, Valid: true},
			ProjectKey:     pgtype.Text{String: "demo", Valid: true},
			ProjectName:    pgtype.Text{String: "デモ", Valid: true},
		},
		agentClientKinds: []gen.ListAgentClientKindsRow{
			{Key: "claude_code", DisplayName: "Claude Code", HasSetupTemplate: true},
			{Key: "copilot", DisplayName: "GitHub Copilot", HasSetupTemplate: true},
			{Key: "codex", DisplayName: "OpenAI Codex", HasSetupTemplate: true},
			{Key: "gemini", DisplayName: "Gemini（CLI / Code Assist）", HasSetupTemplate: false},
		},
	}
}

// connectReq は /me/agents/{id}/setup 系のリクエストを組み立てる。
//
// **chi の RouteContext を自分で載せる**——ハンドラを直接呼ぶのでルータを通らず、
// chi.URLParam が空を返してしまうためである（agent_setup_test と同じ）。
func connectReq() *http.Request {
	req := httptest.NewRequest(http.MethodGet,
		"/api/v1/me/agents/01K2AGENT0000000000000000/setup", nil)
	req.Host = "localhost:8081"
	rc := chi.NewRouteContext()
	rc.URLParams.Add("id", "01K2AGENT0000000000000000")
	ctx := context.WithValue(req.Context(), chi.RouteCtxKey, rc)
	ctx = auth.NewPrincipalContext(ctx, &auth.Principal{ActorID: testActorID})
	return req.WithContext(ctx)
}

func decodeConnect(t *testing.T, rec *httptest.ResponseRecorder) agentConnectView {
	t.Helper()
	var v agentConnectView
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("応答を読めない: %v (%s)", err, rec.Body.String())
	}
	return v
}

// TestGetMyAgentSetupClaudeCode は 200 の形を確かめる（ApiDesign.md 4.5.8.1）。
func TestGetMyAgentSetupClaudeCode(t *testing.T) {
	h := &handler{q: connectFake("claude_code", "MY_LAPTOP")}
	rec := httptest.NewRecorder()
	h.getMyAgentSetup(rec, connectReq())

	if rec.Code != http.StatusOK {
		t.Fatalf("status: got %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	v := decodeConnect(t, rec)

	if v.Agent.ClientDisplayName != "Claude Code" {
		t.Errorf("client_display_name: got %q（カタログから引く。4.5.7）", v.Agent.ClientDisplayName)
	}
	if v.Agent.TokenEnvName != "PB_TOKEN_MY_LAPTOP" {
		t.Errorf("token_env_name: got %q", v.Agent.TokenEnvName)
	}
	// **base_url はリクエストの Host から組み立てる**（5.7.1 と同じ規則）。
	if v.BaseURL != "http://localhost:8081" {
		t.Errorf("base_url: got %q", v.BaseURL)
	}
	if v.MCPURL != "http://localhost:8081/mcp/demo" {
		t.Errorf("mcp_url: got %q", v.MCPURL)
	}
	if v.Project.Key != "demo" {
		t.Errorf("project.key: got %q", v.Project.Key)
	}

	// 先頭が接続設定、2枚目が承認待ちのフック（4.5.8.1d）。
	if len(v.Files) != 2 {
		t.Fatalf("files は2枚のはず: got %d", len(v.Files))
	}
	if v.Files[0].Path != ".mcp.json" || v.Files[0].Mode != "merge" {
		t.Errorf("files[0]: got %+v, want .mcp.json / merge（4.5.8.4）", v.Files[0])
	}
	if v.Files[1].Path != ".claude/settings.local.json" || v.Files[1].Mode != "merge" ||
		!strings.Contains(v.Files[1].Content, "/api/v1/projects/demo/work-hold") {
		t.Errorf("files[1]: got %+v, want .claude/settings.local.json / merge（4.5.8.1d）", v.Files[1])
	}
	// **応答の URL と、生成物の中に埋まった URL が同じであること。**
	// 別々に組み立てると黙ってずれる。
	if !bytes.Contains([]byte(v.Files[0].Content), []byte(v.MCPURL)) {
		t.Errorf("生成物の中の URL が mcp_url と違う:\n%s", v.Files[0].Content)
	}

	if v.ExportLine == nil {
		t.Fatal("Claude Code では export_line を返す")
	}
	if !bytes.Contains([]byte(*v.ExportLine), []byte("PB_TOKEN_MY_LAPTOP")) {
		t.Errorf("export_line: got %q", *v.ExportLine)
	}
	// **平文のトークンは返さない**（Requirements.md 10.10.1）。
	if bytes.Contains(rec.Body.Bytes(), []byte("pb_agt_")) {
		t.Errorf("応答にトークンらしき文字列がある: %s", rec.Body.String())
	}
}

func TestGetMyAgentSetupCodexBridge(t *testing.T) {
	h := &handler{q: connectFake("codex", "MY_LAPTOP")}
	req := connectReq()
	q := req.URL.Query()
	q.Set("transport", "bridge")
	q.Set("os", "darwin")
	q.Set("arch", "arm64")
	req.URL.RawQuery = q.Encode()
	rec := httptest.NewRecorder()
	h.getMyAgentSetup(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status: got %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	v := decodeConnect(t, rec)
	if v.Transport != "bridge" {
		t.Errorf("transport: got %q, want bridge", v.Transport)
	}
	if len(v.Files) != 1 || !bytes.Contains([]byte(v.Files[0].Content), []byte(`command = "pb-mcp-bridge"`)) {
		t.Fatalf("Codex bridge の stdio 設定がない: %+v", v.Files)
	}
}

func TestGetMyAgentSetupBridgePlatform(t *testing.T) {
	h := &handler{q: connectFake("codex", "MY_LAPTOP")}
	for _, tc := range []struct {
		name, transport, osName, arch string
		wantStatus                    int
		wantCommand                   string
	}{
		{"windows", "bridge", "windows", "amd64", 200, `command = "pb-mcp-bridge.exe"`},
		{"linux", "bridge", "linux", "arm64", 200, `command = "pb-mcp-bridge"`},
		{"mac Intel", "bridge", "darwin", "amd64", 422, ""},
		{"missing os", "bridge", "", "arm64", 422, ""},
		{"missing arch", "bridge", "windows", "", 422, ""},
		{"unknown os", "bridge", "freebsd", "amd64", 422, ""},
		{"path traversal", "bridge", "../windows", "amd64", 422, ""},
		{"unknown arch", "bridge", "windows", "386", 422, ""},
		{"unknown transport", "serial", "", "", 422, ""},
		// 直接接続でも OS・CPU を受け付ける（pb-wait の同梱。4.5.8.1c）
		{"direct with platform", "direct", "windows", "amd64", 200, `bearer_token_env_var = "PB_TOKEN_MY_LAPTOP"`},
		{"direct with bad platform", "direct", "darwin", "amd64", 422, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := connectReq()
			q := req.URL.Query()
			q.Set("transport", tc.transport)
			q.Set("os", tc.osName)
			q.Set("arch", tc.arch)
			req.URL.RawQuery = q.Encode()
			rec := httptest.NewRecorder()
			h.getMyAgentSetup(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status: got %d, want %d (%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if tc.wantCommand != "" {
				v := decodeConnect(t, rec)
				if !bytes.Contains([]byte(v.Files[0].Content), []byte(tc.wantCommand)) {
					t.Errorf("接続設定に %q がない", tc.wantCommand)
				}
				if tc.osName == "windows" && (v.ExportLine == nil || !bytes.Contains([]byte(*v.ExportLine), []byte("$env:"))) {
					t.Errorf("Windows の export_line が PowerShell ではない: %v", v.ExportLine)
				}
			}
		})
	}
}

func TestBridgeAssetSelectsClientPlatform(t *testing.T) {
	base := t.TempDir()
	platforms := []struct{ osName, arch string }{
		{"darwin", "arm64"},
		{"windows", "amd64"}, {"windows", "arm64"},
		{"linux", "amd64"}, {"linux", "arm64"},
	}
	for _, platform := range platforms {
		osName, arch := platform.osName, platform.arch
		dir := filepath.Join(base, "bridges", osName+"-"+arch)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, tool := range []string{"pb-mcp-bridge", "pb-wait"} {
			name := tool
			if osName == "windows" {
				name += ".exe"
			}
			if err := os.WriteFile(filepath.Join(dir, name), []byte(tool+":"+osName+"/"+arch), 0o755); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, platform := range platforms {
		osName, arch := platform.osName, platform.arch
		a, err := bridgeAssetFromDir(base, osName, arch)
		if err != nil {
			t.Fatal(err)
		}
		if string(a.Content) != "pb-mcp-bridge:"+osName+"/"+arch {
			t.Errorf("%s/%s の中身: %q", osName, arch, a.Content)
		}
		// pb-wait も同じ場所から、同じプラットフォームのものを読む（4.5.8.1c。pb-348）
		wa, err := waitAssetFromDir(base, osName, arch)
		if err != nil {
			t.Fatal(err)
		}
		if string(wa.Content) != "pb-wait:"+osName+"/"+arch {
			t.Errorf("%s/%s の pb-wait の中身: %q", osName, arch, wa.Content)
		}
		if (osName == "windows") != (wa.Path == "pb-wait.exe") {
			t.Errorf("%s の pb-wait のZIP名: %q", osName, wa.Path)
		}
		if osName == "windows" && a.Path != "pb-mcp-bridge.exe" {
			t.Errorf("Windows のZIP名: %q", a.Path)
		}
		connect, err := agentsetup.RenderConnect("codex", agentsetup.ConnectParams{
			Transport: agentsetup.TransportBridge, BridgeOS: osName, BridgeArch: arch,
		})
		if err != nil {
			t.Fatal(err)
		}
		connect.Assets = []agentsetup.Asset{a}
		blob, err := agentsetup.ConnectZip(connect)
		if err != nil {
			t.Fatal(err)
		}
		zr, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
		if err != nil {
			t.Fatal(err)
		}
		found := 0
		for _, f := range zr.File {
			if f.Name == a.Path {
				found++
				rc, err := f.Open()
				if err != nil {
					t.Fatal(err)
				}
				content, err := io.ReadAll(rc)
				if err != nil {
					t.Fatal(err)
				}
				_ = rc.Close()
				if !bytes.Equal(content, a.Content) {
					t.Errorf("ZIP の %s/%s のバイナリが違う", osName, arch)
				}
			}
		}
		if found != 1 {
			t.Errorf("ZIP に選択したバイナリが1本ではない: %s/%s", osName, arch)
		}
	}
	if _, err := bridgeAssetFromDir(base, "linux", "386"); err == nil {
		t.Error("未対応のCPUを拒否しない")
	}
	if _, err := waitAssetFromDir(base, "darwin", "amd64"); err == nil {
		t.Error("pb-wait で未対応のプラットフォームを拒否しない")
	}
}

// TestGetMyAgentSetupPlatformOnlyForWaitKinds は、pb-wait を同梱しない種別では
// 直接接続の OS・CPU を拒むことを確かめる（4.5.8.1c。pb-348）。
func TestGetMyAgentSetupPlatformOnlyForWaitKinds(t *testing.T) {
	for kind, want := range map[string]int{"claude_code": 200, "codex": 200, "copilot": 422, "claude_desktop": 422} {
		t.Run(kind, func(t *testing.T) {
			h := &handler{q: connectFake(kind, "MY_LAPTOP")}
			req := connectReq()
			q := req.URL.Query()
			q.Set("os", "linux")
			q.Set("arch", "amd64")
			req.URL.RawQuery = q.Encode()
			rec := httptest.NewRecorder()
			h.getMyAgentSetup(rec, req)
			if rec.Code != want {
				t.Fatalf("status: got %d, want %d (%s)", rec.Code, want, rec.Body.String())
			}
		})
	}
}

// TestGetMyAgentSetupCopilotHasNoExportLine は export_line の出し分けを確かめる
// （ApiDesign.md 4.5.8.2）。
//
// **この形式だけ環境変数を使わない**（Requirements.md 10.8.4）。
func TestGetMyAgentSetupCopilotHasNoExportLine(t *testing.T) {
	h := &handler{q: connectFake("copilot", "MY_LAPTOP")}
	rec := httptest.NewRecorder()
	h.getMyAgentSetup(rec, connectReq())

	if rec.Code != http.StatusOK {
		t.Fatalf("status: got %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	v := decodeConnect(t, rec)
	if v.ExportLine != nil {
		t.Errorf("Copilot では export_line は null: got %q", *v.ExportLine)
	}
	// **token_env_name は null にしない**——種別を変えれば意味を持ち直す。
	if v.Agent.TokenEnvName != "PB_TOKEN_MY_LAPTOP" {
		t.Errorf("token_env_name は値を返す: got %q", v.Agent.TokenEnvName)
	}
	if len(v.Files) != 1 || v.Files[0].Path != ".vscode/mcp.json" {
		t.Fatalf("files: got %+v", v.Files)
	}
}

// TestGetMyAgentSetupWithoutTemplate は配置ファイルを持たない種別を確かめる
// （ApiDesign.md 4.5.8.3）。
//
// **200 で files を空にする。** エージェントは既に登録されており、URL も変数名も
// 正しく決まっている——5.7.1 が 422 で拒むのは「これから選ぶ」ものだからである。
func TestGetMyAgentSetupWithoutTemplate(t *testing.T) {
	h := &handler{q: connectFake("gemini", "MY_LAPTOP")}
	rec := httptest.NewRecorder()
	h.getMyAgentSetup(rec, connectReq())

	if rec.Code != http.StatusOK {
		t.Fatalf("status: got %d, want 200（エラーにしない。4.5.8.3） (%s)",
			rec.Code, rec.Body.String())
	}
	v := decodeConnect(t, rec)
	if len(v.Files) != 0 {
		t.Errorf("files は空のはず: got %+v", v.Files)
	}
	if v.MCPURL == "" || v.Agent.TokenEnvName == "" {
		t.Error("自分で設定するのに要る値（URL・変数名）は返す")
	}
	if v.Agent.ClientDisplayName != "Gemini（CLI / Code Assist）" {
		t.Errorf("client_display_name: got %q", v.Agent.ClientDisplayName)
	}
}

// TestGetMyAgentSetupFallsBackToAgentID は接尾が未設定のときの変数名を確かめる
// （ApiDesign.md 4.5.1）。
//
// **0023 より前に登録された行は token_env_suffix が NULL である。**
// **画面と生成器が各々フォールバックを計算すると、.mcp.json に書いた名前と
// export 行がずれる**ので、サーバの1か所で組み立てる。
func TestGetMyAgentSetupFallsBackToAgentID(t *testing.T) {
	h := &handler{q: connectFake("claude_code", "")}
	rec := httptest.NewRecorder()
	h.getMyAgentSetup(rec, connectReq())

	v := decodeConnect(t, rec)
	want := "PB_TOKEN_01K2AGENT0000000000000000"
	if v.Agent.TokenEnvName != want {
		t.Errorf("token_env_name: got %q, want %q", v.Agent.TokenEnvName, want)
	}
	// **生成物と export 行が同じ名前を使っていること**（ずれると「繋がらない」になる）。
	if !bytes.Contains([]byte(v.Files[0].Content), []byte(want)) {
		t.Errorf("生成物が別の変数名を使っている:\n%s", v.Files[0].Content)
	}
	if v.ExportLine == nil || !bytes.Contains([]byte(*v.ExportLine), []byte(want)) {
		t.Errorf("export_line が別の変数名を使っている: %v", v.ExportLine)
	}
}

// TestGetMyAgentSetupNotFound は他人のエージェントを確かめる（Design.md 6.4.5）。
func TestGetMyAgentSetupNotFound(t *testing.T) {
	q := connectFake("claude_code", "MY_LAPTOP")
	q.agentFindErr = pgx.ErrNoRows
	h := &handler{q: q}

	for _, tc := range []struct {
		name string
		call func(http.ResponseWriter, *http.Request)
	}{
		{"setup", h.getMyAgentSetup},
		{"setup.zip", h.getMyAgentSetupZip},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			tc.call(rec, connectReq())
			if rec.Code != http.StatusNotFound {
				t.Errorf("status: got %d, want 404（403 にすると存在が漏れる）", rec.Code)
			}
		})
	}
}

// TestGetMyAgentSetupZip は zip の中身とファイル名を確かめる（ApiDesign.md 4.5.8.5）。
func TestGetMyAgentSetupZip(t *testing.T) {
	h := &handler{q: connectFake("claude_code", "MY_LAPTOP")}
	rec := httptest.NewRecorder()
	// The response recorder forwards ZIP bytes and its download headers unchanged.
	wrapped := middleware.SecurityHeaders(middleware.AccessLog()(http.HandlerFunc(h.getMyAgentSetupZip)))
	wrapped.ServeHTTP(rec, connectReq())

	if rec.Code != http.StatusOK {
		t.Fatalf("status: got %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/zip" {
		t.Errorf("Content-Type: got %q", got)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options: got %q", got)
	}
	// **種別を名前に入れる。** 同じプロジェクトに2件持つと見分けられなくなる。
	want := `attachment; filename="pb-connect-demo-claude_code.zip"`
	if got := rec.Header().Get("Content-Disposition"); got != want {
		t.Errorf("Content-Disposition:\n got %q\nwant %q", got, want)
	}

	blob := rec.Body.Bytes()
	zr, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
	if err != nil {
		t.Fatalf("zip を読めない: %v", err)
	}
	names := make([]string, 0, len(zr.File))
	for _, f := range zr.File {
		names = append(names, f.Name)
	}
	// **手引きは実名、接続設定は別名。** 展開した瞬間に既存を消さない。
	if len(names) != 3 || names[0] != "PB-README.md" || names[1] != ".mcp.pb-block.json" || names[2] != ".claude/settings.local.pb-block.json" {
		t.Errorf("zip の中身: got %v", names)
	}
}

// Exercise the three query sources reported by CodeQL through the same response
// writer and security headers as production. Invalid input must not reach ZIP creation.
func TestGetMyAgentSetupZipRejectsHTMLQueryValues(t *testing.T) {
	orig := shippedDir
	shippedDir = func() (string, error) {
		t.Fatal("invalid query reached asset loading")
		return "", nil
	}
	t.Cleanup(func() { shippedDir = orig })
	for _, transport := range []string{"direct", "bridge"} {
		for _, field := range []string{"transport", "os", "arch"} {
			for i, payload := range []string{
				`<script>alert(1)</script>`,
				`"><svg onload=alert(1)>`,
				"linux\r\nContent-Type: text/html\r\n\r\n<script>alert(1)</script>",
			} {
				t.Run(fmt.Sprintf("%s/%s/%d", transport, field, i), func(t *testing.T) {
					h := &handler{q: connectFake("codex", "TEST")}
					req := connectReq()
					q := req.URL.Query()
					q.Set("transport", transport)
					q.Set("os", "linux")
					q.Set("arch", "amd64")
					q.Set(field, payload)
					req.URL.RawQuery = q.Encode()
					rec := httptest.NewRecorder()
					middleware.SecurityHeaders(middleware.AccessLog()(http.HandlerFunc(h.getMyAgentSetupZip))).ServeHTTP(rec, req)
					if rec.Code != http.StatusUnprocessableEntity {
						t.Fatalf("status = %d, want 422: %s", rec.Code, rec.Body.String())
					}
					if ct := rec.Header().Get("Content-Type"); ct != "application/json; charset=utf-8" {
						t.Errorf("Content-Type = %q", ct)
					}
					if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
						t.Error("missing nosniff")
					}
					if rec.Header().Get("Content-Disposition") != "" {
						t.Error("invalid input received a download response")
					}
					if !json.Valid(rec.Body.Bytes()) || strings.Contains(rec.Body.String(), payload) {
						t.Errorf("response is not JSON without reflected input: %s", rec.Body.String())
					}
					var response struct {
						Error struct{ Code, Message string }
					}
					if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
						t.Fatal(err)
					}
					if response.Error.Code != "validation_failed" || strings.Contains(response.Error.Message, payload) {
						t.Errorf("decoded error reflects input or has the wrong code: %+v", response.Error)
					}
				})
			}
		}
	}
}

// Successful query values select a ZIP download, never an HTML response. Verify
// every supported platform and both transports, including the embedded binaries.
func TestGetMyAgentSetupZipPlatformDownloadHeaders(t *testing.T) {
	base := t.TempDir()
	platforms := []struct{ os, arch string }{
		{"darwin", "arm64"}, {"windows", "amd64"}, {"windows", "arm64"},
		{"linux", "amd64"}, {"linux", "arm64"},
	}
	for _, p := range platforms {
		dir := filepath.Join(base, "bridges", p.os+"-"+p.arch)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"pb-mcp-bridge", "pb-wait"} {
			if p.os == "windows" {
				name += ".exe"
			}
			// HTML-like bytes must remain intact in the downloaded binary.
			if err := os.WriteFile(filepath.Join(dir, name), []byte("<script>"+name+"</script>\x00"), 0o755); err != nil {
				t.Fatal(err)
			}
		}
	}
	orig := shippedDir
	shippedDir = func() (string, error) { return base, nil }
	t.Cleanup(func() { shippedDir = orig })
	for _, transport := range []string{"direct", "bridge"} {
		for _, p := range platforms {
			t.Run(transport+"/"+p.os+"-"+p.arch, func(t *testing.T) {
				h := &handler{q: connectFake("codex", "TEST")}
				req := connectReq()
				q := req.URL.Query()
				q.Set("transport", transport)
				q.Set("os", p.os)
				q.Set("arch", p.arch)
				req.URL.RawQuery = q.Encode()
				rec := httptest.NewRecorder()
				middleware.SecurityHeaders(middleware.AccessLog()(http.HandlerFunc(h.getMyAgentSetupZip))).ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
				}
				if ct := rec.Header().Get("Content-Type"); ct != "application/zip" {
					t.Errorf("Content-Type = %q", ct)
				}
				if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
					t.Error("missing nosniff")
				}
				media, params, err := mime.ParseMediaType(rec.Header().Get("Content-Disposition"))
				wantName := "pb-connect-demo-codex-" + p.os + "-" + p.arch + ".zip"
				if err != nil || media != "attachment" || params["filename"] != wantName {
					t.Errorf("Content-Disposition = %q (%v)", rec.Header().Get("Content-Disposition"), err)
				}
				zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
				if err != nil {
					t.Fatalf("response is not a ZIP: %v", err)
				}
				wantBinaries := 1
				if transport == "bridge" {
					wantBinaries++
				}
				binaries := 0
				for _, f := range zr.File {
					if !strings.HasPrefix(f.Name, "pb-wait") && !strings.HasPrefix(f.Name, "pb-mcp-bridge") {
						continue
					}
					binaries++
					rc, err := f.Open()
					if err != nil {
						t.Fatal(err)
					}
					content, err := io.ReadAll(rc)
					_ = rc.Close()
					if err != nil || !bytes.Equal(content, []byte("<script>"+f.Name+"</script>\x00")) {
						t.Errorf("binary %s changed while writing the response: %v", f.Name, err)
					}
				}
				if binaries != wantBinaries {
					t.Errorf("binaries = %d, want %d", binaries, wantBinaries)
				}
			})
		}
	}
}

// TestGetMyAgentSetupReturnsCATrust は「HTTPS の証明書を信頼させる」手順を返すことを確かめる
// （ApiDesign.md 4.5.8.1b）。
//
// **接続先が http でも返す**（画面は常に畳んで出す）。**Codex は接続方式で手順が変わる。**
// 本文の中身は internal/agentsetup のテストが見る。
func TestGetMyAgentSetupReturnsCATrust(t *testing.T) {
	cases := []struct {
		kind, transport, want string
	}{
		{"claude_code", "", "verified"},
		{"codex", "", "unverified"},
		{"codex", "bridge", "partial"},
		{"gemini", "", "partial"},
	}
	for _, tc := range cases {
		t.Run(tc.kind+"/"+tc.transport, func(t *testing.T) {
			h := &handler{q: connectFake(tc.kind, "MY_LAPTOP")}
			req := connectReq()
			if tc.transport != "" {
				q := req.URL.Query()
				q.Set("transport", tc.transport)
				if tc.transport == "bridge" {
					q.Set("os", "darwin")
					q.Set("arch", "arm64")
				}
				req.URL.RawQuery = q.Encode()
			}
			rec := httptest.NewRecorder()
			h.getMyAgentSetup(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status: got %d, want 200 (%s)", rec.Code, rec.Body.String())
			}
			v := decodeConnect(t, rec)
			if v.CATrust.Verification != tc.want {
				t.Errorf("ca_trust.verification: got %q, want %q", v.CATrust.Verification, tc.want)
			}
			if v.CATrust.BodyMD == "" {
				t.Error("ca_trust.body_md が空（http でも返す）")
			}
			if !bytes.Contains(rec.Body.Bytes(), []byte(`"ca_trust":{"verification":`)) {
				t.Errorf("応答に ca_trust が無い: %s", rec.Body.String())
			}
		})
	}
}

// TestGetMyAgentSetupZipBundlesPbWait は ZIP の口そのものを通し、OS・CPU を選ぶと pb-wait が、
// ブリッジならそれに加えて pb-mcp-bridge が入ることを確かめる（4.5.8.1c・4.5.8.5。pb-348）。
func TestGetMyAgentSetupZipBundlesPbWait(t *testing.T) {
	base := t.TempDir()
	for _, platform := range []string{"linux-amd64", "windows-amd64"} {
		dir := filepath.Join(base, "bridges", platform)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		suffix := ""
		if strings.HasPrefix(platform, "windows") {
			suffix = ".exe"
		}
		for _, tool := range []string{"pb-mcp-bridge", "pb-wait"} {
			if err := os.WriteFile(filepath.Join(dir, tool+suffix), []byte(tool+":"+platform), 0o755); err != nil {
				t.Fatal(err)
			}
		}
	}
	orig := shippedDir
	shippedDir = func() (string, error) { return base, nil }
	t.Cleanup(func() { shippedDir = orig })

	for _, tc := range []struct {
		name, kind, transport, osName, arch string
		wantFile                            string
		want                                map[string]string // ZIP の中の実行ファイル名 → 中身
	}{
		{"Claude Code・Linux", "claude_code", "", "linux", "amd64", "pb-connect-demo-claude_code-linux-amd64.zip",
			map[string]string{"pb-wait": "pb-wait:linux-amd64"}},
		{"Codex ブリッジ・Windows", "codex", "bridge", "windows", "amd64", "pb-connect-demo-codex-windows-amd64.zip",
			map[string]string{"pb-mcp-bridge.exe": "pb-mcp-bridge:windows-amd64", "pb-wait.exe": "pb-wait:windows-amd64"}},
		{"Claude Code・指定なし", "claude_code", "", "", "", "pb-connect-demo-claude_code.zip", map[string]string{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := &handler{q: connectFake(tc.kind, "MY_LAPTOP")}
			req := connectReq()
			q := req.URL.Query()
			if tc.transport != "" {
				q.Set("transport", tc.transport)
			}
			if tc.osName != "" {
				q.Set("os", tc.osName)
				q.Set("arch", tc.arch)
			}
			req.URL.RawQuery = q.Encode()
			rec := httptest.NewRecorder()
			h.getMyAgentSetupZip(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
			}
			if cd := rec.Header().Get("Content-Disposition"); !strings.Contains(cd, `"`+tc.wantFile+`"`) {
				t.Errorf("ファイル名 = %q, want %q", cd, tc.wantFile)
			}
			zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
			if err != nil {
				t.Fatal(err)
			}
			got := map[string]string{}
			for _, f := range zr.File {
				if strings.HasPrefix(f.Name, "pb-wait") || strings.HasPrefix(f.Name, "pb-mcp-bridge") {
					rc, err := f.Open()
					if err != nil {
						t.Fatal(err)
					}
					b, _ := io.ReadAll(rc)
					_ = rc.Close()
					got[f.Name] = string(b)
				}
			}
			if len(got) != len(tc.want) {
				t.Fatalf("ZIP の実行ファイル = %v, want %v", got, tc.want)
			}
			for name, content := range tc.want {
				if got[name] != content {
					t.Errorf("%s の中身 = %q, want %q", name, got[name], content)
				}
			}
		})
	}
}

// TestGetMyAgentSetupRejectsBadHost は、Codex のフック（シェルコマンド）に入る URL を
// 記号を含む Host から組まないことを見る（ApiDesign.md 5.7.1）。
func TestGetMyAgentSetupRejectsBadHost(t *testing.T) {
	h := &handler{q: connectFake("codex", "MY_LAPTOP")}
	for _, tc := range []struct {
		name, host string
		wantStatus int
	}{
		{"ホスト名", "localhost:8081", http.StatusOK},
		{"セミコロン", "evil;reboot", http.StatusBadRequest},
		{"コマンド置換", "$(id):8081", http.StatusBadRequest},
		{"引用符", "a'b", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := connectReq()
			req.Host = tc.host
			q := req.URL.Query()
			q.Set("transport", "direct")
			q.Set("os", "windows")
			q.Set("arch", "amd64")
			req.URL.RawQuery = q.Encode()
			rec := httptest.NewRecorder()
			h.getMyAgentSetup(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status: got %d, want %d (%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if tc.wantStatus != http.StatusOK {
				return
			}
			want := "pb-wait hook --hold-url http://" + tc.host + "/api/v1/projects/demo/work-hold"
			if v := decodeConnect(t, rec); !strings.Contains(v.Files[0].Content, want) {
				t.Errorf("接続設定に %q がない", want)
			}
		})
	}
}
