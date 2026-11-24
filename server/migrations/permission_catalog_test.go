package migrations

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// 権限は機能と一緒に作る（Design.md 6.4.2）。**カタログのすべての権限が、どこかで検査されて
// いること**を確かめる。検査されない権限が表（6.4.7）や権限マトリクスに並ぶと、外したつもりで
// 何も守られていない、という誤解を生む。
//
// カタログはマイグレーションから組む（権限はデータで持つ。Go に一覧の写しを置かない）。
// 参照は2か所を探す：
//
//	Go の文字列リテラル（server/ のテスト以外、sqlc の生成物を除く）  ルート定義・ハンドラ
//	ワークフローの遷移の INSERT（required_permission）              遷移の権限
//
// コメントの中の名前は数えない（go/parser で文字列リテラルだけを拾う）。

// unusedPermissionExceptions は、まだ検査していないのを承知で置いている権限と理由。
// **機能を作ったら行を消す。** 行を足すときは Design.md 6.4.2 にも書く。
var unusedPermissionExceptions = map[string]string{
	"contribution.view": "評価者ロールの唯一の権限。評価の機能（構想）を作るまで検査されない（Design.md 6.4.2）",
}

// permissionKeyPattern は権限キーの形（カテゴリ.動作。ドットを1つ以上含む）。
var permissionKeyPattern = regexp.MustCompile(`'([a-z_]+(?:\.[a-z_]+)+)'`)

// sqlLineComment は -- から行末まで。コメントの中の権限名を数えない。
var sqlLineComment = regexp.MustCompile(`--[^\n]*`)

// catalogFromMigrations は、マイグレーションを番号順に読んで、いまの権限の一覧を組む。
// INSERT INTO permission で足し、DELETE FROM permission で外す。
func catalogFromMigrations(t *testing.T) (map[string]bool, map[string]bool) {
	t.Helper()
	names, err := fs.Glob(FS, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(names)
	catalog := map[string]bool{}
	transitions := map[string]bool{}
	for _, name := range names {
		b, err := fs.ReadFile(FS, name)
		if err != nil {
			t.Fatal(err)
		}
		for _, stmt := range strings.Split(sqlLineComment.ReplaceAllString(string(b), ""), ";") {
			head := strings.ToUpper(strings.Join(strings.Fields(stmt), " "))
			keys := permissionKeyPattern.FindAllStringSubmatch(stmt, -1)
			switch {
			case statementOn(head, "INSERT INTO PERMISSION"):
				for _, k := range keys {
					catalog[k[1]] = true
				}
			case statementOn(head, "DELETE FROM PERMISSION"):
				for _, k := range keys {
					delete(catalog, k[1])
				}
			case statementOn(head, "INSERT INTO WORKFLOW_TRANSITION"):
				for _, k := range keys {
					transitions[k[1]] = true
				}
			}
		}
	}
	return catalog, transitions
}

// statementOn は文がその表への INSERT / DELETE で始まるか。表名の直後は語の境界で見る
// （`permission(` と空白なしで書いた文がある。0064）。`permission_x` のような別の表は外す。
func statementOn(head, prefix string) bool {
	if !strings.HasPrefix(head, prefix) {
		return false
	}
	rest := head[len(prefix):]
	return rest == "" || !(rest[0] == '_' || (rest[0] >= 'A' && rest[0] <= 'Z') || (rest[0] >= '0' && rest[0] <= '9'))
}

// goStringLiterals は server/ の Go（テストと sqlc の生成物を除く）の文字列リテラルを集める。
func goStringLiterals(t *testing.T) map[string]bool {
	t.Helper()
	out := map[string]bool{}
	fset := token.NewFileSet()
	err := filepath.WalkDir("..", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			switch d.Name() {
			case "gen", "node_modules", "testdata", "tools":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		f, err := parser.ParseFile(fset, path, src, 0)
		if err != nil {
			return err
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING {
				if v, err := strconv.Unquote(lit.Value); err == nil {
					out[v] = true
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestEveryPermissionIsChecked(t *testing.T) {
	catalog, transitions := catalogFromMigrations(t)
	// 検出できる状態かを先に確かめる（一覧が空なら何も検査していないのと同じ）
	if len(catalog) < 10 || !catalog["ticket.view"] || !transitions["ticket.close"] {
		t.Fatalf("マイグレーションから一覧を組めていない（%d 件、遷移 %d 件）", len(catalog), len(transitions))
	}
	literals := goStringLiterals(t)
	if !literals["ticket.view"] {
		t.Fatal("Go の文字列リテラルを集められていない")
	}

	var unused []string
	for key := range catalog {
		if literals[key] || transitions[key] {
			continue
		}
		if _, ok := unusedPermissionExceptions[key]; ok {
			continue
		}
		unused = append(unused, key)
	}
	slices.Sort(unused)
	if len(unused) > 0 {
		t.Errorf("どこでも検査されていない権限がある（権限は機能と一緒に作る。Design.md 6.4.2）: %v", unused)
	}

	// 例外の行が古くなっていないこと：一覧に無い、あるいはもう検査されている権限を例外に残さない
	for key := range unusedPermissionExceptions {
		if !catalog[key] {
			t.Errorf("例外の %s は一覧に無い。例外の行を消す", key)
		}
		if literals[key] || transitions[key] {
			t.Errorf("例外の %s はもう検査されている。例外の行を消す", key)
		}
	}
}

// TestPermissionCatalogMatchesDesign は、マイグレーションから組んだ一覧の件数が
// Design.md 6.4.2 の「N件のカタログ」と合うことを確かめる。権限を足し引きしたら文書も直す。
func TestPermissionCatalogMatchesDesign(t *testing.T) {
	catalog, _ := catalogFromMigrations(t)
	b, err := os.ReadFile("../../docs/design/Design.md")
	if err != nil {
		t.Skipf("設計文書を読めない: %v", err)
	}
	m := regexp.MustCompile(`権限は(\d+)件のカタログ`).FindSubmatch(b)
	if m == nil {
		t.Fatal("Design.md 6.4.2 に「N件のカタログ」が見つからない")
	}
	want, _ := strconv.Atoi(string(m[1]))
	if len(catalog) != want {
		keys := make([]string, 0, len(catalog))
		for k := range catalog {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		t.Errorf("マイグレーションの一覧は %d 件、Design.md 6.4.2 は %d 件: %v", len(catalog), want, keys)
	}
}
