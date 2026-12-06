package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// GOROOT に LICENSE が無い（PATENTS だけある）Go では、標準ライブラリの表示を作らずに止まる。
func TestStdlibNoticeFilesRequiresLicense(t *testing.T) {
	cases := []struct {
		name    string
		files   []string
		wantErr bool
	}{
		{name: "LICENSE と PATENTS がある", files: []string{"LICENSE", "PATENTS"}},
		{name: "PATENTS だけ（Homebrew の Go）", files: []string{"PATENTS"}, wantErr: true},
		{name: "何も無い", files: nil, wantErr: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			for _, f := range c.files {
				if err := os.WriteFile(filepath.Join(dir, f), []byte(f+" text\n"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			files, err := stdlibNoticeFiles(dir)
			if !c.wantErr {
				if err != nil {
					t.Fatalf("エラーになった: %v", err)
				}
				if len(files) != len(c.files) {
					t.Fatalf("拾ったファイルが %d 件（期待 %d）", len(files), len(c.files))
				}
				return
			}
			if err == nil {
				t.Fatalf("エラーにならず %d 件を返した", len(files))
			}
			// 見た場所と直し方を添えていること
			for _, want := range []string{dir, "GOTOOLCHAIN", "make licenses"} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("エラーに %q が無い: %v", want, err)
				}
			}
		})
	}
}
