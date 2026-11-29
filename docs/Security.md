# セキュリティの検査と公開前の確認

PBの認証・認可とネットワークの設計は [Design.md 6章](design/Design.md#6-認証認可設計)、配置と更新の手順は [配布物マニュアル](../deploy/prod/MANUAL.md) を参照する。本書は、ソースや配布物を公開するときの検査手順をまとめる。

## 依存ライブラリと開発ツール

リポジトリのルートで実行する。

```sh
cd client && npm ci
cd ..
make vuln-check
```

検査する対象は、Goのアプリ本体、`server/tools` のコードとgoose・sqlc・govulncheck、独立したMCPプローブ、npmの直接・間接依存である。片方の検査に失敗しても、残りの対象まで検査する。通信失敗や解析失敗は「脆弱性0件」と扱わない。

**Goの標準ライブラリは、手元の `go` の版で解析される。** 手元の版が `server/go.mod` の `toolchain` より新しいと、配布物とは別の版の結果が出る。`GOTOOLCHAIN=go<toolchainの版> make vuln-check` のように版を揃えて実行する。

Goは関数への到達性も調べる。未使用パッケージに関する警告と、実行経路に到達する指摘は区別する。必要なら `server/tools` で `go tool govulncheck -C .. -show verbose ./...` を実行し、警告ID・対象版・修正版・利用箇所を確認する。検査結果は実行日時と対象コミットを添えて作業記録へ残す。

依存を更新したら、単体テストと実DBの結合テストを実行する。goose・sqlcはツール自体のビルドと起動も確認する。配布する依存が変わった場合は `make licenses` でライセンス表示を再生成する。

## Dockerへ送るファイル

```sh
make test-build-context
```

この検査にはDockerが必要である。ダミーファイルだけをビルドし、秘密をビルド先へ転送せず、必要なソースは残ることを確認する。

`.dockerignore` の親ディレクトリを `!deploy/` のように再包含すると、子孫も再包含される。子を限定する場合は、配下をいったん除外してから必要なファイルだけを戻す。ソースの下にある `.env`・秘密鍵・接続設定も除外する。`.gitignore` もnpm・クラウド・SSH・Docker・エージェントの端末用認証設定を除外する。`client` で `npx playwright test e2e/gitignore-secrets.spec.ts` を実行し、秘密の除外と公開する雛形の保持を確認する。ただし、既に追跡済みのファイルや `git add -f` は別途確認が必要である。

## コンテナと配布物

`make vuln-check` はコンテナのOSパッケージを検査しない。Trivyなどのスキャナを公式配布元から取得し、版とチェックサムを検証してから、Dockerfileの全ビルド段・実行段・DBイメージ・完成したPBイメージを検査する。

```sh
trivy image --scanners vuln --format json --output image-vulnerabilities.json <イメージ名またはダイジェスト>
```

検査結果には対象のダイジェスト、CPUの種類、DBの更新日時も残す。タグの指す内容は変わるため、タグ名だけでは同じ検査対象を特定できない。OSの版、NodeやGoの版、修正版の有無、実際に使う機能を確認し、OSと上流プロジェクトの勧告に照合する。修正版未提供の指摘を、解消済みとして数えない。

compose・k8sのDBには `deploy/Dockerfile.db` を使う。PostgreSQL17＋pgvectorの上流を保ち、OSの提供済み更新と、修正済みGo・依存で再ビルドしたgosuを含める。配布ビルドではDBの更新段をキャッシュせず、完成したDBイメージをCPUごとに再検査する。

```sh
docker buildx build --platform linux/arm64 --pull --no-cache-filter gosu,db \
  -f deploy/Dockerfile.db -t project-backyard-db:dev --load .
bash deploy/test-db-image.sh project-backyard-db:dev
bash deploy/test-db-readiness.sh project-backyard-db:dev
```

この回帰検査は、ネットワークもホスト側ポートも持たない専用コンテナとボリュームだけを作る。上流17系のデータ引継ぎと空DBの初期化で、行・拡張・PBロール権限・日本語の文字設定・gosuを確認し、作ったリソースを終了時に消す。既存の開発・運用DBを使わない。readiness検査は初期化を途中で固定し、実際のcompose・Kubernetesのプローブが失敗し、最終サーバの起動後だけ成功することを確認する。配布スクリプトの両イメージの参照と同梱範囲は、`client` で `npx playwright test e2e/release-artifacts.spec.ts` を実行して確認する。

PB本体のビルド段もOSと同梱npmを更新する。実行段のtzdataは更新データ・ライセンス・実際のパッケージ情報を一緒に入れる。完成イメージのnonroot起動と、更新対象地域の時刻ルールは次で確認する（Docker・Python 3.9以降が必要）。

```sh
bash deploy/test-runtime-image.sh project-backyard:<版>
```

スキャン時にはSBOMも残すと、後日公開された勧告を同じ配布物に照合できる。PBとDBそれぞれの実イメージから生成し、検査JSON・SBOM・イメージのSHA-256を同じ記録で対応付ける。SBOMは安全性の保証や、検査の代わりにはならない。

```sh
trivy image --format cyclonedx --output image-sbom.cdx.json <イメージ名またはダイジェスト>
```

配布物には、必要な実行ファイル・マイグレーション・設定の雛形・ライセンスだけを入れる。開発DB、ログ、バックアップ、実在の資格情報、端末の設定を含めない。配布用の秘密は利用者の環境で生成する。

## Git履歴と文書・画像

公開先のサービスでも、実際の可視性、公開されるブランチとタグ、Secret scanning・push protection・Dependabotの状態と未対応アラート、Issueやリリース添付の公開範囲を確認する。ローカルGitの検査だけで、ホスティング側の全データを確認したとは扱わない。

現在の追跡ファイルに加え、公開するブランチ・タグから到達できる過去のファイル、コミット本文、作者・コミッター・タグ作成者の情報を確認する。`.gitignore` を追加しても、過去に保存した内容は消えない。

秘密スキャナに加え、PBのトークン接頭辞、秘密鍵、資格情報を含むURL、端末の絶対パス、実在のメールアドレスや内部ホストを探す。候補は、実在の秘密・説明用の例・テスト用データ・第三者のライセンス表示を分けて確認する。第三者の著作権表示や必要なライセンスを削除しない。

READMEの画像やモック画面は目視し、実在の利用者・案件・接続先が写っていないか確認する。文書のローカルリンクと、紹介している機能・コマンドが現行の実装に合うことも確かめる。

秘密が履歴へ入っていた場合は、先に失効・交換する。履歴の書き換えは、対象参照と共同作業への影響を確認し、人の承認後に行う。履歴を保持しない公開用リポジトリを作る方法も含め、公開方法を決めてから作業する。

## ソースコードと回帰検証

Goの全パッケージに `go vet ./...` と `go test -race ./...`、clientには型検査とビルドを実行する。実DBの検証には開発環境を使い、stgは使わない。

自動解析に加え、認証・権限・入力の上限・SQL・HTML描画・ファイルの取り込み・外部通信・外部コマンドの入口を確認する。見つかった不具合には、修正前に失敗する回帰テストを残す。ブラウザ上の変更は複数の画面幅で検査し、画像でも確認する。

検査の成功は、未発見のバグや未公表の脆弱性がないことを保証しない。確認した範囲、未検証の範囲、残る指摘を作業記録に分けて残す。
