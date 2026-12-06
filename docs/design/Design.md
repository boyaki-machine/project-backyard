# Project Backyard (PB) 設計書

> 本書は `Requirements.md`（要件・構想）を受けた**全体設計書**である。
> システム全体の構造と、領域別設計書への振り分けを担う。
>
> - 対象読者：実装者（人間およびAIエージェント）
> - 状態：確定（本文で「未実装」「構想」と書いたものを除き、実装済み）。第6章（認証・認可）を本書の正本として保持し、DB・API・画面は領域別設計書へ委譲

## 文書体系

```
Requirements.md   要件・構想（何を作るか・なぜ作るか）
      │
      ▼
Design.md         全体設計（本書）── システム構成・技術選定・認証認可・開発の進め方
      │
      ├── DbDesign.md    データベース設計   ← スキーマ・マイグレーション・DB実行環境の正本
      ├── ApiDesign.md   REST API 設計     ← エンドポイント仕様の正本
      └── GuiDesign.md   GUI 設計          ← 画面・遷移・配色の正本
```

| 領域 | 正本 | 本書での扱い |
|---|---|---|
| 要件・AI駆動開発の構想 | `Requirements.md` | 参照元 |
| システム構成・技術選定 | **本書 2〜4章** | — |
| データベース | `DbDesign.md` | 5章で概要のみ |
| 認証・認可 | **本書 6章** | — |
| REST API | `ApiDesign.md` | 7章で概要のみ |
| MCPサーバ | 本書 8章（未着手） | — |
| 画面・UI | `GuiDesign.md` | 9章で概要のみ |
| 開発の進め方 | **本書 11章** | — |

**記述が食い違った場合は、各領域の正本を優先する。**

---

## 目次

| 章 | 内容 | 状態 |
|---|---|---|
| 1 | 本書の位置づけと設計原則 | 記述済 |
| 2 | システム構成 | 記述済 |
| 3 | 技術スタックと実行環境 | 記述済 |
| 4 | リポジトリ・ディレクトリ構成 | 記述済 |
| 5 | データベース設計 | → `DbDesign.md` |
| **6** | **認証・認可設計** | **記述済（本書が正本）** |
| 7 | REST API 設計 | → `ApiDesign.md` |
| 8 | MCPサーバ設計 | 記述済 |
| 9 | 画面設計 | → `GuiDesign.md` |
| 10 | 非機能・運用設計 | ログ・ヘルスチェック・**設定管理**・**保守モード**は確定。メトリクス等は未着手 |
| 11 | 開発の進め方と実装順序 | 記述済 |

---

# 1. 本書の位置づけと設計原則

## 1.1 設計原則

| # | 原則 | 具体的な帰結 |
|---|---|---|
| 1 | **段階的に育てられる構造** | 一度作ったテーブルを後から作り直さない。拡張は列追加とテーブル追加のみで行う |
| 2 | **スキーマを設計資産として扱う** | DDL は人が読んで判断できる形で管理する。ORM の自動マイグレーション生成に委ねない（`DbDesign.md` 5.1） |
| 3 | **人間とエージェントを同じ型で扱う** | 担当者・作成者・承認者はすべて `actor` を参照する。エージェント追加時に既存テーブルを変更しない |
| 4 | **認証方式を差し替え可能にする** | ローカルID/PW・OIDC・SAML を同一の `user_identity` 抽象の下に置く（6.2） |
| 5 | **権限はデータで定義する** | 画面・機能の可否をコードに埋め込まず、permission カタログとして DB に持つ（6.4） |
| 6 | **AIは提案し、確定は人間が行う** | エージェントの出力は `proposal` テーブルを必ず経由し、本体テーブルを直接更新しない |
| 7 | **秘密をモデルのコンテキストに入れない** | エージェント向けの経路は MCP に一本化し、資格情報を含むコマンドを組み立てさせない（`Requirements.md` 10.10.1） |
| 8 | **単独開発で足りることを PB に作らない** | 開発者が1人なら、リポジトリの md ファイルとエージェント側の工夫で足りる。**機能を足す前に「md ファイル1枚では足りない理由は何か」を問う**（`Requirements.md` 10.0） |

**原則8 だけは「作らない理由」を与える。** 原則1〜7 はいずれも「どう作るか」を定めるものである。PB が価値を持つのは参加者が複数になってからであり（`Requirements.md` 10.0）、単独開発で足りる範囲まで作り込むと、原則1（段階的に育てられる構造）で足したものが誰にも使われないまま残る。

## 1.2 本書と要件定義の対応

| 本書 | `Requirements.md` の該当箇所 |
|---|---|
| 1.1 設計原則（原則8） | 10.0（PB が解く問題） |
| 2〜4. 構成・技術選定 | 1章（コンセプト・技術スタック）、8章（軽量性維持） |
| 6. 認証・認可設計 | 10.10（セキュリティとガードレール） |
| 8. MCPサーバ設計 | 10.3（MCPサーバ仕様）、10.4（コンテキストパック） |
| 11. 開発の進め方 | 10.12（MVPスコープ） |

---

# 2. システム構成

## 2.1 コンポーネント

```
┌─ ローカル端末（開発マシン） ─────────────────────────────┐
│                                                          │
│  ブラウザ ──HTTP──▶ ┌──────────────────────────────┐      │
│                     │  PB Server (コンテナ)          │      │
│  Claude Code ──MCP─▶│  ├ 静的配信 (Vue SPA)         │      │
│  VS Code    ──MCP─▶ │  ├ REST API  /api/v1/*        │      │
│                     │  ├ MCP       /mcp/<projectKey>│      │
│                     │  └ 認証・認可ミドルウェア        │      │
│                     └───────────┬──────────────────┘      │
│                                 │                          │
│                     ┌───────────▼──────────────────┐      │
│                     │  PostgreSQL 17 (コンテナ)      │      │
│                     │  + pgcrypto/citext/pg_trgm    │      │
│                     └──────────────────────────────┘      │
│                                                            │
│  docker compose もしくは Kubernetes 上で動作               │
└──────────────────────────────────────────────────────────┘
```

構成の詳細（compose定義、DBロール、K8sマニフェスト）は `DbDesign.md` 3章に記載する。

## 2.2 到達点

いま以下が成立している。

- `docker compose up` で PB と PostgreSQL が起動し、マイグレーションが適用される
- ローカルID/PW（第2要素・パスキーを含む）でログインでき、セッションが維持される
- システムロール（なし／オペレータ／アドミニストレータ）とプロジェクトロールで、見える画面・使える機能が変わる
- プロジェクトとチケットを作成・編集・一覧表示・検索できる
- ユーザーの追加・権限設定が管理画面から行える
- プロジェクト文書（憲章）を画面と MCP で読み書きできる
- エージェントを登録し、MCP でチケットを読み・起票し・状態を進め・完了レポートを出せる
- アプリケーション設定・TLS 証明書・バックアップを画面から扱える

カンバンは未実装、ガントは閲覧とドラッグによる編集を実装済み、AI機能・知識還流・OIDC/SAML は構想である（テーブル・列のみ先行定義したものは `DbDesign.md` 6章・8章を参照）。

---

# 3. 技術スタックと実行環境

## 3.1 採用技術

| 層 | 採用 | 備考 |
|---|---|---|
| **サーバ言語** | **Go 1.26 以上** | `Requirements.md` 1章の候補（Rust / Go）から確定。ビルドの速さ、単一バイナリ配布、学習コストの低さを優先。**1.26 はパスキーの検証に使う go-webauthn の要求である**（6.8.5） |
| HTTPルータ | **chi v5** | `net/http` 互換。ミドルウェア連鎖とルートグループのみを足す薄い層 |
| MCP | **公式 Go SDK v1.8.0**（`modelcontextprotocol/go-sdk`） | プロトコル（版の交渉・ヘッダ・応答の形）だけを任せる。ツールの中身は REST を内部で叩く（8.1 / 8.4。pb-258） |
| DBドライバ | **pgx v5**（`database/sql` を経由しない） | `timestamptz` `jsonb` `inet` をネイティブに扱えるため。**非経由なのはアプリのデータ経路である**——マイグレーションの実行だけは例外（下の goose） |
| クエリ | **sqlc**（pgx/v5 モード） | SQLを書くとGoの型付き関数が生成される。設計原則2と一致 |
| マイグレーション | **goose v3** | SQLファイルベース。アドバイザリロック対応（`DbDesign.md` 5.3）。**サーバ本体の依存でもある**（書庫の取り込みが版を動かすため。`DbDesign.md` 9.1.1）。**goose の API は `*sql.DB` しか取らない**ので、`database/sql` と `pgx/v5/stdlib` が**マイグレーションを走らせる箇所だけ**に入る |
| パスワード | `golang.org/x/crypto/argon2` | PHC文字列の入出力は `alexedwards/argon2id` を利用 |
| 対話入力 | `golang.org/x/term` | `pb admin create` のパスワードを非表示で読む（`DbDesign.md` 7.5） |
| YAML | `gopkg.in/yaml.v3` | **設定ファイル（`PB_CONFIG_FILE` が指す `pb.yaml`。10.3）と `pb dev seed` の定義ファイル**（`DbDesign.md` 7.6.4）。実行時の依存である |
| パスキー | `go-webauthn/webauthn` v0.18.1 | WebAuthn の登録とログインの検証（6.8）。**CBOR の解析と署名の照合を自前で持たない**——攻撃者が形を決められるバイナリの解析器であるため（6.8.5）。attestation の検証と MDS は使わない |
| ID生成 | `oklog/ulid/v2` | ULID（`DbDesign.md` 4.2） |
| ログ | **`log/slog`**（標準ライブラリ、JSONハンドラ） | 外部ライブラリを増やさない |
| 設定 | YAML の設定ファイル＋環境変数＋`*_FILE` 展開（自前）と DB の `app_setting` | **3層に分け、優先順は5段。10.3 が正本**（`DbDesign.md` 3.2 / 6.14） |
| 入力検証 | `go-playground/validator` v10 | `ApiDesign.md` 2.5 のエラー形式へ変換する層を挟む |
| テスト | 標準 `testing` ＋ compose のDBに対する統合テスト | testcontainers は導入しない（起動が重く原則と衝突） |
| DB | **PostgreSQL 17** | `DbDesign.md` 2章。SQLite 先行案は廃止 |
| DB拡張 | `pgcrypto` / `citext` / `pg_trgm`、`vector`（構想） | `DbDesign.md` 3.1 |
| フロント | Vue 3 + TypeScript + Vite | SPA。サーバから静的配信 |
| 国際化 | **Vue I18n v11**（Composition API） | `client/src/locales/<locale>/` に言語別メッセージを置く。利用者の `app_user.locale` を正とし、未認証時と未対応値は `ja` へフォールバックする |
| UIコンポーネント | 未確定（自前の軽量実装で開始） | `GuiDesign.md` 1.1 |
| 画面のテスト | **単体は Node の `node --test`**（判定の純粋な関数。`client/tests/unit/`）、**画面は Playwright**（PC と6つの端末。`Testing.md` 6.1・6.2） | 単体のために依存を足さない（Vitest などを入れない）。`.vue` の部品は試験用の頁に載せて Playwright で確かめる |
| Markdownエディタ | **CodeMirror 6**（`codemirror` ＋ `@codemirror/lang-markdown`） | `GuiDesign.md` 5.5 の説明欄。`Requirements.md` 7章が「フルスクラッチのリッチエディタは避ける」と定める |
| Markdown描画 | `markdown-it` ＋ `dompurify` | 同じ欄のライブプレビュー側 |
| 実行形態 | docker compose（既定）／ Kubernetes | `DbDesign.md` 3.2〜3.3 |

**Markdown の2つは説明欄のために入れる**（依存の一覧は `Development.md` 10.4）。**チケットの説明欄が、PB で最も打鍵回数の多い入力欄になる**——人とエージェントが読み書きする一次資料であり（`Requirements.md` 10章）、素の `textarea` との差が毎日効く。

**`dompurify` を併せて入れるのは、本文がエージェントからも入るためである。** `markdown-it` は既定で安全側に倒れている（`html: false` と、`javascript:` 等を弾くリンク検証）が、**書き手が人だけではない**以上、描画の直前にもう一段通す。**MCP 経由の入力を信用しない**方針は `Requirements.md` 10.10.6 と同じ根である。

## 3.2 sqlc と goose を組み合わせる理由

**sqlc は `migrations/` のDDLを読んでスキーマを推論する。** したがって、

- `DbDesign.md` のDDLをマイグレーションに落とせば、**Goの構造体と型が自動的にスキーマと一致する**
- 手書きしたSQLは `sqlc generate` の時点で検証され、列名の誤りやスキーマとのずれがコンパイル前に露見する
- ORM を使わないため、実行されるSQLが常に目に見える（設計原則2）

**マイグレーションが唯一のスキーマ定義**になり、モデル定義とDDLの二重管理が発生しない。この点が Go を選んだ場合の最大の利点になる。

## 3.3 OpenAPI の扱い

`docs/design/openapi.yaml` は**生成器を通さずに保守する**。コード生成は**TypeScriptクライアントのみ**（`openapi-typescript`）に限定する。

| 採らない方式 | 理由 |
|---|---|
| yaml → サーバコード（`oapi-codegen` / `ogen` 等） | 生成物の制約に設計が引きずられる。ハンドラのシグネチャとエラーの返し方が生成器の流儀に固定され、`ApiDesign.md` 2.5 の独自エラー形式を全応答に通す作りと相性が悪い |
| 注釈 → yaml（`swaggo/swag` / `go-swagger` 等） | 注釈という別の記述を書くことになり、yaml を直接書くのと本質的な差が小さい。出力が Swagger 2.0 中心で OAS3 への変換も要る |
| 型付き登録から導出（`huma` / `goa` 等） | 真の自動化に最も近いが、ハンドラの書き方がフレームワークの登録形式に変わる。2.5 のエラー形式・2.6 のページネーション・2.9 のレート制限ヘッダといった既存の共通規約を載せ替える対価に見合わない |

**書き手は人でもエージェントでもよい。** 「手を動かして書く」ことに意味があるのではなく、生成器を挟まないことに意味がある。APIを追加・変更したステップの成果物に `openapi.yaml` の更新を含める（`.claude/commands/pb-step.md`）。

**記述の対象は実装済みの範囲に限る**（`ApiDesign.md` 1.3）。更新漏れは、実装のルート一覧（`chi.Walk`）と yaml の `paths` を突き合わせるテストで検出する。**「実装済みの現状」を名乗る以上、名乗りと実態のずれは仕組みで捕まえる。**

## 3.4 Webクライアントの配信とビルド

**Vue のビルド成果物を Go バイナリに埋め込み（`embed`）、単一プロセスで配信する。** Nginx 等の別サーバを立てない。

| 場面 | 構成 |
|---|---|
| 開発時 | Vite 開発サーバ（`:5173`）＋ `/api` `/mcp` を `:8080` へプロキシ。HMR が効く |
| 配布時 | `client/dist` を `server/internal/webui/dist/` へコピー → `//go:embed` で取り込み、単一バイナリから配信 |

**実装上の注意**

- `//go:embed` は**自パッケージのディレクトリ配下しか参照できない**。`../../client/dist` は書けないため、ビルド前にコピーする手順を Makefile に入れる
- 埋め込み対象のディレクトリが存在しないとコンパイルが通らない。`server/internal/webui/dist/placeholder.html` を1つコミットしておく
- **プレースホルダは `index.html` という名前にしない。** 実ビルドが同じ名前を出力するため、`make build` のたびに追跡対象が書き換わり、作業ツリーが汚れる
- **プレースホルダは自己完結でなければならない**（外部のスクリプトやスタイルを参照しない）。参照すると、そのファイルは埋め込まれていないので SPA フォールバックが HTML を返し、`<script type="module">` が HTML を受け取って画面が真っ白になる
- `index.html` が無いとき（client が未ビルド）は、このプレースホルダを **`503 Service Unavailable`** で返す。`200` にすると監視や自動確認から「画面が出ている」と区別が付かない
- SPA のため、`/api` `/mcp` `/healthcheck` 以外で未知のパスは `index.html` を返す（フォールバック）。`/healthcheck` は `/api/v1` の外に置く唯一のエンドポイントであり、フォールバックの例外になる（`ApiDesign.md` 2.11）
- キャッシュ制御：ハッシュ付きアセットは `immutable`、`index.html` は `no-cache`
- **第三者のライセンス表示（`THIRD_PARTY_NOTICES.txt`）も embed 対象へ置き、`/THIRD_PARTY_NOTICES.txt` で配信する**（4.5「第三者のライセンス表示」）。既存の静的配信に載るだけで、専用のハンドラを持たない。Vite の開発サーバには無い

**バイナリは `CGO_ENABLED=0` で静的リンクできる。** pgx が pure Go 実装であるため C ライブラリに依存せず、distroless / scratch イメージで動作する。クロスコンパイルも `GOOS` / `GOARCH` の指定だけで済む（`Design.md` 4.2）。

## 3.5 PostgreSQL を初期から使う理由

`DbDesign.md` 2.1 に記載する。要点は、①移行が確実に来るなら最初から移行後の姿で作る方が安い、②エージェントが並行書き込みするため単一ライタ制約が問題になる、③pgvector と `LISTEN/NOTIFY` が使える、の3点。

---

# 4. リポジトリ・ディレクトリ構成

## 4.1 全体

```
ProjectBackyard/
├── README.md                      ← プロジェクト概要（初見の人向け）
├── CLAUDE.md                      ← エージェント向け常時コンテキスト（ポインタのみ）
├── LEARNINGS.md                   ← 進め方の教訓（開始時に読む。**追跡対象外**。11.0）
├── Makefile                       ← 開発・ビルドの入口
├── .dockerignore                  ← docker build に送る材料を VERSION・client/・server/ に絞る（4.5）
├── .claude/commands/              ← 実装ステップ用のスラッシュコマンド
│
├── docs/                          ← 設計・運用に関する文書はすべてここ
│   ├── README.md                  ← 文書索引と主要な設計判断
│   ├── design/                    ← 設計文書
│   │   ├── Requirements.md        ← 要件・構想
│   │   ├── Design.md              ← 本書（全体設計）
│   │   ├── DbDesign.md            ← データベース設計
│   │   ├── ApiDesign.md           ← REST API 設計
│   │   ├── GuiDesign.md           ← GUI 設計
│   │   ├── Delegation.md          ← 自律実行の設計（DB・API・画面にまたがる）
│   │   └── openapi.yaml           ← 実装済みAPIの現状（ApiDesign.md 1.3）
│   ├── Development.md             ← 開発環境の立ち上げ・デバッグ手順
│   ├── Testing.md                 ← 試験の設計と完了の基準
│   ├── images/                    ← README などに載せる画像
│   └── history/                   ← 完了した手順の記録（decisions.md / steps.md）
│
├── server/                        ← Go（APIサーバ + MCPサーバ + 静的配信）
│   ├── go.mod                     ← アプリの依存のみ
│   ├── sqlc.yaml                  ← migrations/ をスキーマ源として参照
│   ├── tools/go.mod               ← goose / sqlc のバージョン固定（DbDesign 5.1）
│   ├── cmd/pb/main.go             ← serve / admin create などのサブコマンド
│   ├── migrations/                ← goose。唯一のスキーマ定義（3.2）
│   │   ├── 0001_extensions_and_functions.sql
│   │   └── …                      ← 一覧は DbDesign 5.2 と 8章
│   ├── internal/
│   │   ├── config/                ← 設定の3層（環境変数・*_FILE・DB）。10.3
│   │   ├── httpapi/               ← REST（ApiDesign.md）
│   │   │   ├── middleware/        ← 認証・認可・CSRF・レート制限・request_id
│   │   │   ├── apierr/            ← ApiDesign 2.5 のエラー形式
│   │   │   └── v1/                ← エンドポイント実装
│   │   ├── auth/                  ← 認証・認可のドメインロジック（本書6章）
│   │   ├── audit/                 ← audit_log への記録（ApiDesign 2.10）
│   │   ├── store/
│   │   │   ├── queries/*.sql      ← 手書きSQL（sqlc の入力）
│   │   │   ├── gen/               ← sqlc 生成物（コミットする）
│   │   │   └── search/            ← 全文検索の実装を隔離（DbDesign 4.5）
│   │   ├── dbstat/                ← DB の接続状態と統計。sqlc を通さずカタログを読む（ApiDesign 11.10）
│   │   ├── webui/                 ← 静的配信（3.4）
│   │   │   ├── embed.go           ← //go:embed all:dist
│   │   │   └── dist/              ← client のビルド成果物（.gitignore、雛形のみコミット）
│   │   ├── mcp/                   ← MCPサーバ（8章）
│   │   └── …                      ← ほかに activity / agentsetup / backup / lexorank /
│   │                                  maintenance / mcpbridge / mfa / passkey / project / tlscert / ulidgen
│
├── client/                        ← Vue 3 + TypeScript + Vite
│   ├── package.json
│   ├── vite.config.ts             ← /api /mcp を server へプロキシ（開発時）
│   ├── src/
│   │   ├── pages/ components/ stores/
│   │   ├── api/                   ← openapi.yaml から生成する型付きクライアント
│   │   └── plugins/               ← ビューのプラグイン（下記）
│   │       ├── registry.ts        ← 登録表。本体との接点（ルート・メニュー・設定キー・使う API）を1か所に集める
│   │       └── event_view/        ← タイムライン（GuiDesign 5.15）。色・文言・時間軸の部品も中に持つ
│   └── dist/                      ← .gitignore
│
├── tools/                         ← 開発用の道具。製品のバイナリに入らない
│   └── mcp-probe/                 ← MCP クライアントの挙動を確かめる検証用サーバ（独立した go.mod。標準ライブラリのみ）
│
└── deploy/                        ← 環境別の実行設定
    ├── Dockerfile                 ← 配布用イメージ。client → pb と goose → 実行（distroless nonroot）の3段（4.5）
    ├── base/                      ← 全環境で共通のもの（4.3）
    │   ├── compose.yaml
    │   ├── initdb/01_roles.sql    ← DBロール分離（DbDesign 3.4）
    │   └── env.example
    ├── dev/                       ← 開発検証環境（compose は持たず base をそのまま使う。4.3）
    │   ├── reset.sh               ← DBを作り直してデモを投入（DbDesign 7.6.6）
    │   ├── seed/dev-data.yaml     ← デモデータの定義（DbDesign 7.6.4。コミットする）
    │   └── secrets/               ← .gitignore（.example のみコミット）
    ├── stg/                       ← PB 自身を管理するインスタンス（4.4）
    │   ├── compose.yaml           ← base への上書き（db のみ。pb-stg / :5433）
    │   ├── init.sh                ← 初回：秘密を乱数で生成し、DBを起動して migrate
    │   ├── build.sh               ← 動作に必要な一式を out/ へ出力する
    │   ├── pb.env.example         ← 出力に同梱する設定のテンプレート
    │   ├── out/                   ← .gitignore（build.sh の出力）
    │   └── secrets/               ← .gitignore（init.sh が生成。コミットしない）
    └── prod/                      ← 配布用（4.5）
        ├── build-release.sh       ← make release の本体。TARGET / OS / ARCH を受けて一式を出力する
        ├── MANUAL.md              ← 配布物の使い方。**一式に同梱する**（旧 docs/Deploy.md の予定を置き換えた）
        ├── native/                ← TARGET=native の雛形（起動・migrate・設定・ロール作成・常駐）
        ├── docker/                ← TARGET=docker の雛形（docker run で起動・migrate する例）
        ├── compose/               ← TARGET=compose の雛形（compose.yaml と、秘密を作る init.sh）
        └── k8s/                   ← TARGET=k8s の雛形（PB 本体の app.yaml・試すための db.yaml・Secret の雛形）
```

**ビューのプラグインは `client/src/plugins/` に置く**（`GuiDesign.md` 5.15「プラグインの境界」）。いまはタイムライン（`event_view`）だけで、**ガント・バックログは本体のまま**である。

| 規則 | 内容 |
|---|---|
| 接点は登録表だけ | ルート（`router/routes.ts`）・メニュー（`SideMenu.vue`）・入れ物（`TicketViewsPage.vue`・`lib/ticketViews.ts`・`AppShell.vue`）・プロジェクト設定の「表示するビュー」は、`plugins/registry.ts` を読んでプラグインを足す。プラグインの名前を本体のコードに書かない |
| 使ってよいもの | 公開された REST（`openapi.yaml` から生成した型）、認証と選択中のプロジェクト、本体の部品（詳細ペインなど）。**本体のストアの中身に手を入れない** |
| 読み込み | **ビルドに含め、ページは遅延読み込み**（`import()`）。**実行時に外部の JS を読み込む仕組みは作らない**——同じオリジンで読めばセッションと CSRF をそのまま使え、CSP（`script-src 'self'`）が守っていた「自分のコード以外は動かない」が崩れる |
| 出し分け | メニューに出すかはプロジェクトの `settings.views`（`DbDesign.md` 6.4）。権限の境界ではない |

**将来、別に配布できるよう準備する**のが目的で、登録表の形がその切れ目になる。外部配布の仕組み（版の照合・隔離・署名）は、要望が実際に出てから設計する。

## 4.2 client と server を分けたまま単一プロセスで動かす

**フォルダは分離したまま、成果物だけを統合する。** 開発時の関心事（依存管理、ビルドツール、テスト）が Go と Node で全く異なるため、ソースツリーを混ぜる利点がない。一方、実行時は 3.4 のとおり `embed` で1バイナリにまとめるため、Nginx を別に立てる必要はない。

```
開発時                              配布時
┌──────────┐  /api  ┌──────────┐   ┌────────────────────────┐
│ Vite     │───────▶│ Go       │   │ Go バイナリ              │
│ :5173    │        │ :8080    │   │  ├ /api/v1/*           │
│ (HMR)    │◀───────│          │   │  ├ /mcp/*              │
└──────────┘  HTML  └──────────┘   │  └ /* → embed した dist │
                                    └────────────────────────┘
```

**Makefile が両者を繋ぐ。**

```make
build-client:                       # client/dist を生成
	cd client && npm ci && npm run build

sync-webui: build-client licenses-check   # embed 対象へコピー（//go:embed は親を辿れない）
	rm -rf server/internal/webui/dist && mkdir -p server/internal/webui/dist
	cp -R client/dist/. server/internal/webui/dist/
	cp THIRD_PARTY_NOTICES.txt server/internal/webui/dist/

build: sync-webui                   # 単一バイナリ
	cd server && CGO_ENABLED=0 go build -trimpath -o ../bin/pb ./cmd/pb
```

## 4.3 deploy/base に置くもの

「全環境で同じ」ものを `base/` に集約し、環境ごとの差分を重ねる。docker compose は複数ファイルの重ね合わせに対応している。**いま差分を持っているのは `stg/` だけで、dev は base をそのまま使う**（下記）。**配布用の `prod/compose/` は base に重ねず、単体で動く**——受け取った人は base を持たない（4.5）。

```
# dev（base だけ。Makefile の COMPOSE がこれである）
docker compose -f deploy/base/compose.yaml up -d

# stg（base に stg を重ねる。Makefile の STG_COMPOSE）
docker compose -f deploy/base/compose.yaml -f deploy/stg/compose.yaml up -d
```

| 置き場所 | 内容 |
|---|---|
| `base/compose.yaml` | `db` と `app` のサービス定義、ボリューム、ヘルスチェック、依存関係 |
| `base/initdb/` | DBロール作成（`DbDesign.md` 3.4）。環境によらず同一 |
| `base/env.example` | 必要な環境変数の一覧と説明。**第1層と第2層に分けてある**（10.3） |
| `base/pb.yaml.example` | **設定ファイル（YAML）の雛形。** `PB_CONFIG_FILE` で位置を渡す（10.3）。任意——置かなくても環境変数と既定値で動く |
| `stg/compose.yaml` | **stg の差分。** DB だけを別の compose プロジェクト（`pb-stg`）と別のポート（`:5433`）で立てる（4.4） |
| `prod/compose/compose.yaml` | **配布用。base に重ねず単体で動く。** イメージの参照は `make release` が埋め、DB のポートは外へ出さない。秘密は同梱の `init.sh` が作る（4.5） |

**dev は差分を持たず、base をそのまま使う。** `deploy/dev/` にあるのは `reset.sh`・`seed/`・`secrets/` だけで、**compose のファイルは無い**——ポートを `127.0.0.1` に公開することもログの設定も base が持っており、重ねるべき差分が出ていないためである。**差分が出た時点で `dev/compose.yaml` を足す**（そのとき Makefile の `COMPOSE` も base＋dev に変える）。

## 4.4 stg の扱い

**`stg/` は、PB 自身のプロジェクト管理に使うインスタンスである。** PB の開発を PB で管理するため、**開発中に壊れる `dev` とは別に、壊れないインスタンス**が要る。

| | `dev` | `stg` |
|---|---|---|
| 用途 | 開発中のコードを動かす | **PB 自身のプロジェクト管理**（チケット・憲章） |
| PB 本体 | `make run`（`go run`） | **`deploy/stg/build.sh` が出力したネイティブバイナリ一式** |
| 待受 | `127.0.0.1:8080` | `127.0.0.1:8081` |
| DB | compose プロジェクト `project-backyard`（`:5432`） | **compose プロジェクト `pb-stg`（`:5433`）** |
| 作り直し | `make dev-reset` | **しない**（データが本番相当） |

**分離は compose プロジェクトの単位で行う。** `deploy/dev/reset.sh` は `docker compose down -v` を実行して pgdata ボリュームごと破棄するため、**同じコンテナ内で DB 名を分けても `make dev-reset` 1回で消える**。compose プロジェクト名を分けると、コンテナ・ネットワーク・ボリュームが名前空間ごと分かれる。

**stg の PB 本体はコンテナにしない。** client を embed した単一バイナリを作れる構成（3.4）であり、`stg` に必要なのは「壊れず動き続けること」だけで、コンテナの利点（再現性・隔離）は開発端末上では効きが薄い。配布用のコンテナイメージ（`deploy/Dockerfile`。4.5）はあるが、stg はネイティブの一式で動かす。

**データの置き場も分ける。** compose プロジェクトを分けた帰結として、pgdata は `dev` の `project-backyard_pgdata` とは**別の名前付きボリューム `pb-stg_pgdata`** になる。同じボリュームを共有しない以上、`dev` 側の `down -v` は `stg` に届かない。

**stg の DB は `restart: always` にする。** base の既定は `unless-stopped` だが、それは**手で止めた後はコンテナランタイムを起動し直しても戻らない**。`stg` に求めるのは「端末を再起動した後も、意識せずに上がっていること」なので `always` を上書きする。**`docker compose down` はコンテナ自体を消すため、この設定でも戻らない**——`stg` を畳むのは容量を空けるときだけにする。

**アプリは常駐を保証しない。** データが `pb-stg_pgdata` に残っている限り、PB のプロセスは落として上げ直せば同じ状態に戻る。したがって停止・再起動は利用者の手（ターミナルから起動し、必要なら `nohup`）に任せ、監視や自動再起動の仕組みを持たない。**「壊れないインスタンス」の保証は DB 側にある。**

**ブラウザでは `http://localhost:8081` を開く。** Cookie はポートを区別しない（RFC 6265 8.5）。PB のセッション Cookie は `Domain` 属性を持たないホスト限定 Cookie なので、`dev`（`127.0.0.1:8080`）と同じホスト名で `stg` を開くと**双方のログインセッションが上書きし合う**。`localhost` と `127.0.0.1` は Cookie 上は別ホストであり、待受を `127.0.0.1:8081` に固定したままでも `localhost` から到達できる。

**`deploy/stg/` に置くもの**

| 置くもの | 内容 |
|---|---|
| `compose.yaml` | base への上書き。`name` / ポート / `restart` / secrets の置き場だけを差し替える |
| `init.sh` | 初回だけ実行する。**秘密を乱数で生成し**、DB を起動して migrate まで進める |
| `build.sh` | **動作に必要な一式を1つの出力ディレクトリへ吐く。** 出力を丸ごと任意のパスへ置けば、そこで動く |
| `pb.env.example` | 出力に同梱する設定のテンプレート。実体の `pb.env` は `.gitignore` |
| `secrets/` | `.gitignore`。**`.example` を置かず、`init.sh` が乱数で作る**——`dev` は `CHANGE_ME` の写しを手で書き換える形だが、`stg` は作り直さない器なので、初回に一度だけ強い値を機械に決めさせるほうがよい |
| `out/` | `build.sh` の出力。`.gitignore` |

**`build.sh` の出力は「配置すれば動く一式」にする。**

```
out/
├── pb                      client を embed した単一バイナリ
├── pb.env                  動作を規定する設定（pb.env.example の写し）
├── run.sh                  pb.env を読んで pb serve を起動する。自身の位置へ cd してから動く
├── secrets/
│   └── app_database_url    pb_app での接続文字列（0600）
└── README.txt              起動・停止・URL・ログの見方
```

**設定ファイル内のパスは出力ディレクトリからの相対で書く。** `pb.env` は接続文字列そのものではなく `PB_DATABASE_URL_FILE=./secrets/app_database_url` を持ち、**パスワードは設定ファイルにも環境変数の値にも現れない**。相対パスが解けるよう、`run.sh` は自身のあるディレクトリへ移ってから `pb` を起動する。

**起動するのは `run.sh` であって `pb` ではない。** `pb.env` は**シェルが読んで環境変数へ export するファイル**であり（`run.sh` の `set -a` + source）、**バイナリは `pb.env` を開かない。** `pb` を直に叩いても `pb.env` は効かない。

**バイナリが直接読む設定ファイルは、`PB_CONFIG_FILE` が指す YAML である**（10.3）。**`pb.env` は残る**——環境変数の層に値を流し込む道具としてで、YAML とは別の段である。

**stg のマイグレーションはリポジトリ側から適用する。** goose は `server/tools/` のツールモジュールにあり、**stg の出力一式には含まれない**（`DbDesign.md` 5.1）。stg のスキーマを進めるのは開発端末での作業であって、配置した一式の仕事ではない。**配布用の一式（4.5）は事情が違い、goose を同梱する**——受け取った人はリポジトリを持っていない。

## 4.5 ビルドとクロスコンパイル

| 目的 | 方法 |
|---|---|
| 開発端末で動かす | `make run`（`go run`）または `make build` |
| **配布用の一式を作る** | **`make release TARGET=… OS=… ARCH=… [OUT=…] [PUSH=…]`** → `deploy/prod/build-release.sh`。配布物の使い方は `deploy/prod/MANUAL.md`（一式に同梱する） |
| コンテナで動かす | `deploy/Dockerfile`（3段）。**ビルドもコンテナの中で行うため、この端末の Go と Node を使わない。** `make release TARGET=docker\|compose\|k8s` が呼ぶ |
| 他アーキテクチャ向けイメージ | `make release … ARCH=amd64\|arm64`。**1回に1つの CPU。** ビルドの段を `$BUILDPLATFORM` で動かしてクロスコンパイルするので、エミュレーションは要らない |

### `make release`

**`TARGET` で形を、`OS` と `ARCH` で行き先を選ぶ。** `native`（実行ファイルと起動スクリプト）、`docker` / `compose`（コンテナイメージと一式）、`k8s`（コンテナイメージとマニフェスト一式）の4つ。

| 引数 | 受ける値 | 同じ意味に読む表記 |
|---|---|---|
| `TARGET` | `native` / `docker` / `compose` / `k8s` | — |
| `OS` | `darwin` / `windows` / `linux`。**docker / compose / k8s は `linux` だけで、省いてよい** | `mac` → `darwin` |
| `ARCH` | `amd64` / `arm64` | `x64`・`x86_64`・`x86` → `amd64`、`m1`・`arm`・`aarch64` → `arm64` |
| `OUT` | 出力先 | 省略すると `dist/pb-v<版>-<TARGET>-<OS>-<ARCH>` |
| `PUSH` | docker / compose / k8s だけ。イメージを tar に出す代わりに、このレジストリへ送る | — |

**CPU は 64bit の2種だけを受ける**。`386`・`armv7` など 32bit を名指しする値は、理由を出して止まる。DB用イメージもPostgreSQL17＋pgvectorを維持し、同じ2種類へビルドする（`DbDesign.md` 3.1）。

**PB が動く OS / CPU と、ZIP を受け取るエージェントの端末は別である。** `make build`、stg と
native の一式、コンテナイメージには `darwin/arm64`、`windows/amd64`、`windows/arm64`、
`linux/amd64`、`linux/arm64` の5種類の `pb-mcp-bridge` を
`bridges/<os>-<arch>/pb-mcp-bridge[.exe]` に置く。macOS Intel 向けブリッジは配布しない。
`deploy/build-bridges.sh` が共通のクロスビルドを担い、PB は利用者の選んだ1種類を ZIP に入れる。
バイナリをリポジトリへはコミットしない。`make run` の `go run` は一時パスから実行するため、
ブリッジZIPを試す際は `make build` で作った `bin/pb` を使う。

**受けない指定は終了コード 2 で止まる。** ビルドそのものの失敗（1）と区別するため。

**空でない出力先には書かない。** stg の `build.sh` は上書きするが、配布物では許さない——利用者が書き換えた起動スクリプトや設定が黙って元に戻り、動いている一式のバイナリを同じパスへ書き直すと実行中のプロセスが落ちうる。

**Makefile はコマンドラインで渡された値だけを使う**（`$(origin …)`）。`OUT` は `stg-build` と共有の変数で既定値が `deploy/stg/out` なので、渡さずに叩いて stg の一式を上書きしないため。`OS` や `ARCH` は環境変数として定義されている端末があり、それを黙って拾わないため。

#### native の一式

```
<OUT>/
├── pb（pb.exe）              client を embed した単一バイナリ
├── goose（goose.exe）        postgres のドライバだけに絞った goose（DbDesign.md 5.1）
├── bridges/                 5種類の pb-mcp-bridge（Codex の接続ZIP用）
├── migrations/               server/migrations/ の写し
├── run.sh（run.ps1）          起動の入口。設定ファイル・秘密の位置・待受を渡して pb を起動する
├── migrate.sh（migrate.ps1）  goose で migrate する
├── migrate.conf              goose の接続先（パスワードを含まない）
├── pb.yaml                   設定ファイル（PB_CONFIG_FILE。何も書かなくても動く）
├── create-roles.sql          既存の PostgreSQL に DB とロールを作る（psql で1回）
├── secrets/                  app_database_url.example / pgpass.example
├── launchd/（darwin）・systemd/（linux）   常駐の雛形
├── LICENSE・NOTICE・THIRD_PARTY_NOTICES.txt  PB のライセンスと著作権表示、第三者のライセンス表示（全 TARGET に置く）
└── MANUAL.md                 deploy/prod/MANUAL.md の写し
```

| 決めたこと | 理由 |
|---|---|
| **DB は用意済みの PostgreSQL が前提で、配布物に DB を含めない** | native は「実行ファイルと起動スクリプト」であり、DB の立て方は利用者の環境が決める。**要るのは PostgreSQL 17・contrib・ICU で、pgvector はまだ要らない**（`DbDesign.md` 3.1 の `vector` は構想） |
| **goose は別の実行ファイルとして同梱し、`pb` 本体に入れない**（同） | `server/go.mod` にツールの依存を持ち込まない（`DbDesign.md` 5.1） |
| **`pb_owner` のパスワードは passfile（`secrets/pgpass`）で渡す**（同） | goose はパスワードに `_FILE` の口を持たない。**`PGPASSFILE` にはファイルの位置だけを渡し、中身は pgx が読む**ので、パスワードが環境変数の値にも引数にも出ない |
| **ロール作成の SQL にパスワードを書かない** | psql の `\password` が入力を画面に出さず、ハッシュにしてから送る。中身の権限の分け方は `deploy/base/initdb/01_roles.sh` と同じ（`DbDesign.md` 3.4） |
| **起動スクリプトで待受を固定しない** | **PB の既定値そのものが `127.0.0.1:8080`** なので、固定しなくても平文ですべてのアドレスには出ない。**固定しないので、画面の「待受アドレス」が使える**（固定すると画面が「環境変数で固定」になる） |
| **ps1 には出力するときに UTF-8 の BOM を付ける** | Windows PowerShell 5.1 は BOM の無い `.ps1` を ANSI として読み、日本語が化ける。リポジトリ側には BOM を持たせない（差分と grep を素直に保つ）。**Windows の実機では確かめていない**（この端末に Windows も pwsh も無い） |

#### docker / compose の一式

**イメージ**は `deploy/Dockerfile` の3段（client → pb と goose → 実行）で作る。中身は `/pb`（入口。既定の引数は `serve`）・`/goose`（postgres のドライバだけ）・`/bridges`（5種類のブリッジ）・`/migrations`・`/LICENSE`・`/NOTICE`・`/THIRD_PARTY_NOTICES.txt`。実行の段は `gcr.io/distroless/static-debian12:nonroot` で、利用者は uid 65532。

ビルド段のOSには提供済みの更新を適用し、npmは同じ11系の固定版へ更新する。実行段のtzdataは更新したDebian 12のビルド段からデータ・ライセンス・実際のパッケージ情報を一緒に移す。配布ビルドでは上流を再確認し、OS更新を含むビルド段のキャッシュを再利用しない。

| | compose | docker |
|---|---|---|
| イメージ | `project-backyard-<版>-linux-<CPU>.tar` と `project-backyard-db-<版>-linux-<CPU>.tar`（`PUSH` のときは無し） | PB本体のtarのみ |
| 起動 | `compose.yaml`（PB用DBイメージ・migrate・app） | `run.sh`（`docker run` の例） |
| スキーマ | compose の migrate サービス（同じイメージの `/goose`。起動のたびに走る） | `migrate.sh`（同じイメージの `/goose`） |
| 秘密 | `init.sh` が乱数で作る | 見本を複製して手で書く |
| DB | 同梱の DB サービス。**外部の PostgreSQL へ繋ぐ手順を `compose.yaml` にコメントで併記** | 用意済みの PostgreSQL（`create-roles.sql`） |

| 決めたこと | 理由 |
|---|---|
| **nonroot（uid 65532）で動かし、秘密ファイルはディレクトリ 700・ファイル 644 で置く** | コンテナの利用者に読ませるには、ファイルの権限で開けるしかない——**compose は secrets の `uid`・`mode` を無視する**（compose v5.3.1 で確認）。**700 のディレクトリごと渡すと 644 でも読めない**ので、ファイルを1つずつ渡す。**mac の共有パスは所有者が書き換わって見えるので、Linux の権限は VM の中で確かめる** |
| **コンテナの healthcheck を持たない**（同） | distroless に `/healthcheck` を叩くコマンドが無く、叩き役（`pb healthcheck`）も足さない。健全かは外から見る。再検討の条件は、**compose に「app が健全になってから」を待つサービスを足すとき** |
| **tar は buildx の `type=docker`** | `docker load` のほか nerdctl や podman も読める。取り込める相手の広さで選ぶ |
| **`pb_owner` のパスワードは passfile で渡す** | native と揃える。compose では秘密の1つとして渡し、`PGPASSFILE` にその位置を入れる |
| **`.dockerignore` は送るものを名指しで許す**（`VERSION`・`LICENSE`・`NOTICE`・`THIRD_PARTY_NOTICES.txt`・`client/`・`server/`） | 除く形だと、あとから増えた秘密（`deploy/*/secrets/` など）を送り漏らしうる |
| **compose のプロジェクト名は `pb-prod` で、DB のポートは外へ出さない** | dev の compose（`project-backyard`）と同じ名前だと、同じ端末で DB のボリュームを共有する。DB へは compose の中からだけ繋ぐ |
| **イメージに `ENV PB_BIND=0.0.0.0:8080` を持たせる** | **PB の既定値は `127.0.0.1:8080` である**。コンテナの中で 127.0.0.1 に閉じると、公開範囲を決めるはずの `-p` や `ports` を通っても外から届かない。**画面の「待受アドレス」は環境変数で固定になる** |
| **`make up` は db だけのまま** | dev は PB 本体を `make run` でホストから動かす。app のコンテナまで上げると 8080 番でぶつかる（`Development.md` 2.2） |

**DBイメージの更新は `deploy/Dockerfile.db` が担う**（`DbDesign.md` 3.1）。compose・k8sではPBとDBを別々のtarで配る。`PUSH=<レジストリ>/<名前>:<タグ>` を指定した場合、PBは指定どおり、DBは同じ参照に `-db` を付けたタグへ送る（例：`registry.example.com/pb:4.52.299-db`）。両方の参照を雛形へ埋め込む。docker単体とnativeは外部DBを使う。

#### k8s の一式

**PB本体とDBのイメージはcomposeと同じもの**で、マニフェストと Secret の雛形を添える。**DB は試すためのサンプルで、運用では CloudNativePG か外部の PostgreSQL を使う**（`DbDesign.md` 3.3）。

```
<OUT>/
├── project-backyard-<版>-linux-<CPU>.tar   PBイメージ（PUSH のときは無し）
├── project-backyard-db-<版>-linux-<CPU>.tar DBイメージ（PUSH のときは無し）
├── k8s/
│   ├── app.yaml          ConfigMap（pb.yaml）・Deployment（initContainer で migrate）・Service
│   └── db.yaml           試すための DB：ConfigMap（ロール作成）・headless Service・StatefulSet（PVC 付き）
├── secret.example.yaml   Secret の雛形（値は CHANGE_ME）
├── create-roles.sql      外部の PostgreSQL 用（native と同じもの）
├── LICENSE・NOTICE・THIRD_PARTY_NOTICES.txt
└── MANUAL.md
```

| 決めたこと | 理由 |
|---|---|
| **DB は素の StatefulSet のサンプルとし、外部の PostgreSQL へ繋ぐ設定をコメントアウトで併記する** | 試すためのもの。CloudNativePG の `Cluster` はサンプルにしない |
| **秘密は Secret から環境変数で渡す**（推奨はファイルでのマウントだった） | PB 本体は `PB_DATABASE_URL`、goose は `PGPASSWORD`（接続先にパスワードを書かない）。**Pod の定義に出るのは参照だけ**である。**DB のサンプルのロール作成だけはファイルで読む**——dev・stg・compose と共有する正本（`deploy/base/initdb/01_roles.sh`）を変えないため |
| **Secret は `kubectl create` で入れ、`apply` しない** | `apply` は入れた内容を注釈 `last-applied-configuration` に平文で残す。`create` と `replace` は残さない |
| **migrate は initContainer、Deployment はレプリカ1・`strategy: Recreate`** | goose の CLI に同時実行を防ぐロックが無い。並べて入れ替えると、古い版の Pod が新しいスキーマの上で動く。**代わりに入れ替えの間は止まる**（`DbDesign.md` 3.3） |
| **livenessProbe だけを置き、`/healthcheck` を見る** | `/healthcheck` は DB を見ない固定の応答で、liveness だけを表す（10.2）。**画面で TLS を有効にしたら `scheme: HTTPS` へ直す**——PB は平文と TLS を同時に待ち受けない（6.6.1） |
| **`enableServiceLinks: false`** | 既定では Service `pb` の分として `PB_PORT` や `PB_SERVICE_HOST` が注入される（headless の `pb-db` の分は入らない）。PB は `PB_<キー>` を設定として読むので、キーを足したときに黙って拾いうる |
| **nonroot（65532）・`readOnlyRootFilesystem`・capability をすべて外す** | PB と goose はファイルを書かない。読み取り専用のまま migrate・起動・ログインまで通した |
| **Secret の雛形は `k8s/` の外に置く** | `kubectl apply -f k8s/` で、値の入っていない Secret まで入れないため |
| **ロール作成のスクリプトは、ビルドのときに ConfigMap へ埋め込む** | 正本を `deploy/base/initdb/01_roles.sh` の1つに保ったまま、一式を `kubectl` だけで入れられる |
| **マニフェストに namespace を書かない** | 入れる先は apply するときの `-n` で決める |

#### 第三者のライセンス表示

**配布物に入る第三者のソフトウェアの著作権表示とライセンスの本文を、`THIRD_PARTY_NOTICES.txt` の1枚にまとめてリポジトリ直下に置く。** MIT・BSD・Apache-2.0 は、バイナリで再配布するときにこれらの同梱を求める。**`make licenses` が生成し、手で編集しない**（文書の本文にはこの旨を書かない。読むのは配布物と画面の利用者であるため）。

| 対象 | 拾い方 |
|---|---|
| Go のモジュール | 配布する実行ファイル（`pb`・`pb-mcp-bridge`・`goose`）ごとに `go list -deps` で、**リンクされるもの**を拾う。OS で依存が変わりうるので、配布する3つの OS の和を取る。本文はモジュールの直下の LICENSE・NOTICE・PATENTS（`server/tools/notices`） |
| Go の標準ライブラリ | ツールチェーン（GOROOT）の `LICENSE`・`PATENTS`。**`LICENSE` が無ければ失敗する** |
| npm のパッケージ | **バンドルに実際に入ったものだけ**を、Vite 8 の `build.license` で拾う（`client/scripts/npm-licenses.mjs`） |
| ビルドの道具が注入するコード | `build.license` が数えない仮想モジュール（ID が `\0` で始まる）を集め、持ち主（vite・`@vitejs/plugin-vue`・rolldown）の LICENSE を足す。**持ち主を対応づけていない仮想モジュールが現れたら失敗する** |

| 決めたこと | 理由 |
|---|---|
| **goose の依存も対象にする** | native の一式とイメージに同梱しており、`pb` と依存が違う（`godotenv`・`xflag` と、`pgx`・`go-retry` の別の版） |
| **npm は `package.json` の依存ではなく、バンドルに入ったものを拾う** | vite・typescript などビルドにしか使わないものは配布物に入らない。**依存を足さずに拾える**ので、Vite に組み込みの機能を使う |
| **出力に時刻もツールチェーンの版も入れず、並びを固定する** | 同じ依存からは毎回同じ内容になるので、作り直した結果と比べるだけで鮮度が分かる |
| **`make licenses-check` を `make test` と `make sync-webui`（＝`make build`・`make stg-build`・native の `make release`）の前に置き、Dockerfile でも同じ検査を通す** | 依存を足したり上げたりして作り直さないまま、古い表示を配らない。**このため `make test` にも `client/node_modules`（`npm ci`）が要る** |
| **Vite の LICENSE.md は先頭の節（Vite 自身の MIT）だけを載せる** | 後ろに続くのは Vite が内部に抱える依存のライセンスで、ビルド時に動くコードでありバンドルに入らない（約11万字） |
| **PB 自身の著作権表示は `NOTICE` の2行（`Project Backyard` と `Copyright 2026 boyaki-machine`）に置き、`LICENSE` と同じく全 TARGET とイメージに同梱する** | Apache-2.0 の 4(d) により、`NOTICE` は再配布する人が残す対象になる。**残させるものなので短く保つ**（第三者の表示は `THIRD_PARTY_NOTICES.txt` に分ける）。README 8章にも同じ1行を書く |
| **goose のビルドタグは `build-release.sh` から読み出す** | タグで goose の依存が変わる。正本を増やさない |
| **`make build`・`make licenses`・`make licenses-check`・native の `make release` は、`server/go.mod` の `toolchain` の版で動かす**（`GOTOOLCHAIN` に渡す。版は `go.mod` から読み出し、Makefile に持たない） | `toolchain` 行は下限で、手元の Go が新しければ手元のものが使われる。それではバイナリに入る標準ライブラリと、表示に載せるその本文が端末次第になる。**公式配布のツールチェーンは GOROOT に `LICENSE` を持つ**が、Homebrew の Go は GOROOT の外に置く |
| **画面からはユーザーメニューの版の行のリンクで読む**（`GuiDesign.md` 4.2） | 静的なテキストを別タブで開くだけで、画面を作らない |

**`CGO_ENABLED=0` で静的バイナリになる。** pgx が pure Go 実装であるため C ライブラリに依存せず、`scratch` や distroless イメージで動作する。開発端末（arm64 macOS）から Linux/amd64 向けを出すのもフラグ指定のみで済む。

## 4.6 その他の規約

- **`internal/` に置くことで外部からの import を禁止する。** 単一アプリケーションであり、パッケージを公開する予定がないため
- **`store/gen/` はコミットする。** 生成物だが、`sqlc generate` を実行しなくてもビルドが通る状態を保ち、レビュー時に生成結果の差分が見えるようにする
- **`store/search/` に全文検索を隔離する。** 日本語検索の方式（`pg_trgm` → `pg_bigm`）を将来変更した際、影響範囲をこの層に閉じ込めるため（`DbDesign.md` 4.5）
- **秘密は `deploy/<env>/secrets/` に置き、`.gitignore` する。** `.example` ファイルのみコミットする

---

# 5. データベース設計

**正本は `DbDesign.md`。** 本章は全体像の把握のための要約に留める。スキーマ定義・マイグレーション・DB実行環境・初期データはすべて `DbDesign.md` を参照すること。

## 5.1 主要エンティティの関係

```
        actor ──┬── app_user ── user_identity ── local_credential
                │                    │
                │                    └── auth_provider
                └── agent
                  │
                  │ (assignee / author / created_by として全テーブルから参照)
                  ▼
project ──┬── ticket ──┬── comment
          │            ├── dod_item
          │            ├── ticket_link (self join)
          │            ├── ticket_tag ── tag
          │            ├── task_lease
          │            └── agent_run ── agent_report
          ├── sprint
          ├── tag
          ├── workflow ── workflow_status ── workflow_transition
          ├── knowledge ── knowledge_revision
          ├── proposal          （すべての「AIの提案」がここを通る）
          ├── project_event
          └── project_member
```

## 5.2 テーブル一覧

| 状態 | 領域 | テーブル | 詳細 |
|---|---|---|---|
| 作成済み | アクター・認証 | `actor` `app_user` `auth_provider` `user_identity` `local_credential` `access_token` | `DbDesign.md` 6.2 |
| 作成済み | 多要素認証・パスキー | `user_mfa_credential` `mfa_login_challenge` `mfa_recovery_code` `user_passkey` `webauthn_challenge` | 6.18 / 6.19 |
| 作成済み | 認可 | `permission` `role` `role_permission` `project_member` | 6.3 |
| 作成済み | プロジェクト | `project` `project_counter` | 6.4 |
| 作成済み | ワークフロー | `workflow` `workflow_status` `workflow_transition` | 6.5 |
| 作成済み | チケット | `ticket` `ticket_link` `ticket_reference` | 6.6 / 6.12 |
| 作成済み | コメント・添付 | `comment` `attachment` | 6.7 |
| 作成済み | 履歴 | `activity` `audit_log` | 6.8 |
| 作成済み | アジャイル | `sprint` `ticket_sprint` | 6.9 |
| 作成済み | タグ | `tag` `ticket_tag` | 6.10 |
| 作成済み | タイムラインの当初計画 | `schedule_baseline` `schedule_baseline_item` | 6.32 |
| 作成済み | 完了条件 | `dod_item` | 6.11 |
| 作成済み | **プロジェクト文書** | `document` `document_revision` | 8.1 |
| 作成済み | エージェント連携 | `agent` `agent_client_kind` `task_lease` | 8.2 |
| 作成済み | エージェントの実行記録 | `agent_run` `agent_report` `context_pack_log` | 8.2 |
| 作成済み | **アプリケーション設定** | `app_setting` `pending_setting_change` `tls_certificate` `app_secret` | `DbDesign.md` 6.14〜6.17（**10.3 の第2層・第3層の置き場**） |
| 構想 | 知識還流 | `knowledge` `knowledge_revision` `proposal` | 8.3 |
| 構想 | AI・分析 | `comment_signal` `embedding` `project_event` `estimate_record` `contribution` | 8.4 |

**`document` は既存のテーブルを1つも変更しない**（原則1）。`ticket_reference`（6.12）から
PB 内の文書を指せるようにするかは、必要性が運用で確認できてから決める（`ApiDesign.md` 10章）。

## 5.3 設計上の要点（3点のみ）

本書の設計原則と直結する3点を挙げる。それ以外は `DbDesign.md` を参照すること。

1. **`actor` が人間とエージェントの共通基底になっている**（原則3）。`ticket.assignee_id` などはすべて `actor(id)` を参照するため、エージェントを導入しても既存テーブルの変更が不要だった
2. **`app_user` と `user_identity` を分離している**（原則4）。OIDC/SAML（構想）を追加する際、既存ユーザーを作り直さずに行の追加だけで済む
3. **`proposal` がAIの提案の唯一の入口**（原則6）。エージェントは本体テーブルを直接更新せず、承認を経て反映される

---

# 6. 認証・認可設計

**本章が認証・認可の正本である。** 対応するテーブル定義は `DbDesign.md` 6.2〜6.3、APIは `ApiDesign.md` 3〜4章・6〜7章を参照。

## 6.1 全体方針

| 項目 | いま | 構想 |
|---|---|---|
| 認証方式 | ローカル ID（メール）/ パスワードと、パスキー（6.8） | + OIDC / SAML |
| セッション | HttpOnly Cookie + 不透明トークン | 同左（IdP はログイン時のみ） |
| API アクセス | Bearer トークン | 同左 |
| 権限 | システムロール2種＋プロジェクトロール | + IdP グループからのロールマッピング |

**第2要素は本表に載せない。** 認証方式（誰であるかを特定する手段）とは層が違うためで、
**TOTP は 6.7 にある。**
**パスキーは第2要素ではなく、パスワードの代わりに本人を特定する手段である**（6.8）。
**ただし `user_identity` には載せない**——理由は 6.8.4 にある。

**将来の IdP 連携でコードの大部分を変えないための鍵は、`user_identity` 抽象である。** 認証処理を「① 認証手段が subject を特定する → ② subject から `user_identity` を引く → ③ `app_user` を得てセッションを発行する」の3段に分離しておけば、OIDC / SAML の追加は①のアダプタ実装のみで済む。

## 6.2 認証フロー

### 6.2.1 ローカル ID/PW ログイン

```
1. POST /api/v1/auth/login  { email, password }
2. app_user を email で検索（citext のため大文字小文字を区別しない）
3. user_identity を (provider_key='local', subject=email) で検索
4. local_credential.locked_until を確認 → ロック中なら 423 を返す
5. Argon2id で password_hash を検証
   ├─ 失敗 → failed_attempts++ 、閾値超過で locked_until を設定
   │          audit_log('login.failure') を記録し 401 を返す
   └─ 成功 → failed_attempts=0
             ハッシュパラメータが旧世代なら再ハッシュして更新
5.5 確定済みの第2要素が登録されていれば、ここで分岐する（6.7.4）
   └─ セッションを発行せず、挑戦を返して手順6〜8 を次の要求へ持ち越す
6. access_token を発行（token_type='session'）
   ├─ 平文トークン = "pb_sess_" + base64url(random 32 bytes)
   └─ DB には SHA-256 ハッシュのみ保存
7. Set-Cookie: pb_session=<平文>; HttpOnly; SameSite=Lax; Secure(本番); Path=/
8. audit_log('login.success') を記録
```

**平文トークンは Cookie にのみ存在し、DB にもログにも残さない。**

ユーザーが存在しない場合もダミーハッシュを検証し、応答時間を揃える（タイミング攻撃対策）。

### 6.2.2 リクエスト時の認証

```
Cookie(pb_session) または Authorization: Bearer <token>
  → SHA-256 でハッシュ化
  → access_token を token_hash（UNIQUE索引）で検索
  → revoked_at IS NULL かつ expires_at > now() を確認
  → last_used_at を更新（書き込み負荷軽減のため1分粒度で間引く）
  → actor をロードしてリクエストコンテキストに載せる
```

**JWT を採用しない理由**は、①即時失効が必要（エージェントの暴走時にトークンを止めたい）、②スコープ変更を即時反映したい、の2点。

### 6.2.3 OIDC / SAML（構想の差し込み点）

以下の**インターフェースだけ**を定義してある。

```go
type AuthProvider interface {
    Key() string
    Kind() ProviderKind // Local | OIDC | SAML
    // ブラウザをIdPへ飛ばす（Local では利用しない）
    Start(state string) (redirectURL string, ok bool)
    // コールバックを検証し、subject と属性を返す
    Verify(ctx context.Context, in VerifyInput) (VerifiedIdentity, error)
}

type VerifiedIdentity struct {
    Subject       string            // OIDC: sub / SAML: NameID / Local: email
    Email         string
    DisplayName   string
    Groups        []string          // ロールマッピングの入力
    RawAttributes map[string]any
}
```

`verify()` 以降（`user_identity` 検索 → セッション発行）は**全プロバイダで共通**にする。この共通化ができていれば、OIDC 追加時の作業は以下に限定される。

1. `AuthProvider` の OIDC 実装を追加する
2. `auth_provider` テーブルに1行 INSERT する
3. ログイン画面のボタンは `GET /api/v1/auth/providers` の結果から自動生成される（`ApiDesign.md` 3.3）ため**フロントの改修が不要**

**JIT プロビジョニング**は `auth_provider.is_jit_provisioning` で制御する。有効時は `default_system_role` で `app_user` を作成し、`role_mapping` に従って `project_member` を付与する。

**アカウントリンク**：既存のローカルユーザーが後から IdP を使う場合、同一 `user_id` に対して `user_identity` を追加する。メールアドレス一致による自動リンクは**なりすましのリスクがあるため既定で無効**とし、管理者による明示的リンクか、ログイン中ユーザーによる自己リンクのみを許す。

## 6.3 パスワードとアカウント保護

| 項目 | 方針 |
|---|---|
| ハッシュ | Argon2id、PHC 文字列で保存。パラメータは `m=64MiB, t=3, p=4` を初期値とする |
| 最小長 | 12文字。複雑性要件（記号必須等）は課さず長さを優先する |
| 自動生成パスワード | 語句連結方式（`quiet-harbor-4172-mint`）。口頭・チャットでの伝達誤りを減らす（`ApiDesign.md` 6.2） |
| 既知の漏洩パスワード | 未対応（オフライン動作を優先） |
| ログイン失敗 | 5回連続で15分ロック。`failed_attempts` / `locked_until` で管理 |
| レート制限 | IP単位・アカウント単位の両方（`ApiDesign.md` 2.9） |
| エラーメッセージ | 「メールアドレスまたはパスワードが正しくありません」で統一し、アカウント存在を漏らさない |
| 初期管理者 | 初回起動時に `pb admin create` で対話的に作成。**既定パスワードをシードに埋め込まない**（`DbDesign.md` 7.5） |
| パスワード変更 | 変更時に当該ユーザーのセッションを全失効（現在のセッションを除く） |

## 6.4 認可モデル

### 6.4.1 三層構造

権限は**3つの層の積**として決まる。

```
実効権限 = ( システムロールの権限 ∪ プロジェクトロールの権限 ) ∩ トークンのスコープ
```

**プロジェクトロールの権限は、プロジェクトごとの調整（6.4.7）を反映したもの**である。

| 層 | 保持場所 | 役割 |
|---|---|---|
| システムロール | `app_user.system_role` | PB の運用に対する役割。**`pb_operator`（オペレータ）／`pb_administrator`（アドミニストレータ）。一般の利用者は持たない（空）** |
| プロジェクトロール | `project_member.role_key` | 個別プロジェクトに対する役割。オーナー／PM／メンバー／閲覧者／評価者。**1人が複数を持てる**（その和集合） |
| トークンスコープ | `access_token.scopes` | **権限の上限**。ロールが持つ権限を超えることはできず、縮小のみ可能 |

**トークンスコープを「縮小のみ」と定義することが重要である。** エージェント用トークンに読み取りだけを与えれば、そのトークンで実行される限り、たとえ紐づくアクターが管理者であっても他の操作はできない（`Requirements.md` 10.10.3）。

**一般の利用者はシステムロールを持たない。** プロジェクトでの権限は所属（プロジェクトロール）だけで決まり、左辺の第1項は空になる。

**`pb_operator` にはプロジェクトの中身の権限を与えない。** 和集合で計算するため、`pb_operator` に閲覧や書き込みの権限があると、所属しないプロジェクトの中身に届くか、`project_viewer` の「閲覧のみ」が成立しなくなる。`pb_operator` が持つのは、プロジェクトの外枠（作成・アーカイブ・所属の管理）と、ユーザーの保守・監査ログ・バックアップの書き出しだけである（6.4.3）。`pb_administrator` は PB 全体を管理する例外として全権限を持つ。

**スコープの語彙は権限カタログのキーそのものである**（6.4.2。50件。`ApiDesign.md` 4.4.2）。上の積は権限キーどうしの完全一致で取るため、別の語彙を混ぜると、絞ったつもりのトークンが権限0件になるか、解釈できない語彙を通して逆に広がるかのどちらかになる。**空配列は「絞り込みなし」であって「権限0件」ではない。**

**エージェントの既定スコープもこの語彙で書く**（6.5）。別の語彙で発行すると、実効権限が0件になる。

**エージェントは左辺の2つの層を所有者から借りる。** `actor(kind='agent')` は `app_user` の行を持たないためシステムロールの層が必ず空になり、そのままでは権限0件になる。`agent.owner_actor_id` が指す人のロールを両層に用いる（6.5、`DbDesign.md` 8.2.1）。**式そのものは変わらない**——変わるのは「誰のロールを読むか」だけである。

### 6.4.2 権限カタログ

権限は46件のカタログとしてデータで定義する（原則5）。用途別の権限キーを以下に示す。登録内容とロールへの割り当ては `DbDesign.md` 7章・8.1.4・6.12.1・6.13・6.24・6.35・6.36・6.37・6.39・6.40 に従う。**閲覧の権限はデータの種類ごとに1つ持つ**（6.4.6）。

| カテゴリ | 権限キー |
|---|---|
| project | `project.view` `project.create` `project.edit` `project.archive` `project.delete` `project.membership.manage` `project.planning.manage` `tag.edit` `sprint.manage` `schedule_baseline.create` |
| view | `plan.view` `analytics.view` `activity.view`（データの種類ごとの閲覧。6.4.6） |
| ticket | `ticket.view` `ticket.create` `ticket.edit` `ticket.transition` `ticket.close` `ticket.assign` `ticket.delete` `ticket.reference.edit` `ticket.self_edit` `ticket.actual_point.edit` `ticket.plan.edit` `ticket.execution.edit` |
| comment | `comment.create` `comment.edit_own` `comment.delete_any` |
| doc | `doc.view` `doc.edit` `doc.internal.view` `doc.internal.edit` `doc.restricted.view` `doc.restricted.edit`（区分ごと。6.4.8） |
| delegation | `delegation.manage` `delegation.evaluate` |
| contribution | `contribution.view` |
| agent | `agent.setup` `agent.run` `agent.manage` |
| admin | `user.manage` `user.role.assign` `role.manage` `auditlog.view` `system.settings` `system.backup` |

**権限は機能と一緒に作る。** カタログには、ルート定義・ハンドラ・ワークフローの遷移定義のどこかで実際に検査している権限だけを置く。検査されない権限が「ロール × 情報の種類」の表（6.4.7）や権限マトリクスに並ぶと、外したつもりで何も守られていない、という誤解を生むためである。構想の機能（承認キュー・プロジェクトメモリ・認証プロバイダ・Excel の書き出し・公開リンク）の権限は、機能を作るときにロール（6.4.3）に沿って作る。**`make test` が未使用の権限を検出する**（`permission_catalog_test.go`。マイグレーションから一覧を組み、Go の文字列とワークフローの遷移定義から参照を探す）。

**例外は `contribution.view` の1件だけである。** 評価者ロール（6.4.3）の唯一の権限で、評価の機能（構想）がまだ無いため検査されていない。ロールを先に作ったのは、付与の上限の例外（オーナーは評価者を付与できる）と監査を先に固めるためである。**評価の機能を作るときに例外を外す。** 例外は試験の中に理由と一緒に書く。

### 6.4.3 組み込みロール

7種類（システム2＋プロジェクト5）。**割り当ての正本は `DbDesign.md` 7.3・6.35・6.36 のシード**であり、以下は要約。

| ロール | scope | 概要 |
|---|---|---|
| **pb_operator** | system | 参画者の要請に基づく日々の保守。ユーザーの追加と保守（**管理者を除く**）・プロジェクトの作成とアーカイブ・所属の管理（PM の指定を含む）・監査ログの確認・バックアップの書き出し。**プロジェクトの中身（チケット・文書）は、所属しないと見えない** |
| **pb_administrator** | system | **評価の権限（`contribution.view`）を除く全権限**。サーバ構成とセキュリティ（システム設定・TLS・DB の状態・取り込み（復元）・システムロールの付与・管理者の保守）と、プロジェクトの削除を含む |
| （空） | — | 一般の利用者。システムロールを持たず、権限は所属だけで決まる。**新規ユーザーの既定** |
| project_owner | project | プロジェクトに関する PB の設定と維持管理。**評価を除く全操作**（設定・アーカイブ・メンバーの全ロールの付与を含む。削除は `pb_administrator`） |
| project_manager | project | 目的の達成のための管理。メンバーの付与（オーナー・評価者を除く）、タグ・スプリント・暦・当初計画（削除を含む）、文書の編集、チケットの担当・計画・実行モード・完了・削除、委任、エージェント全体の管理。**プロジェクト設定とアーカイブはしない** |
| project_member | project | タスクの定義と消化。チケットの作成・編集・遷移、コメント、文書の編集。**担当の変更は自分を担当にするだけ**、実行モード・readiness・スコープ境界は変えない |
| project_viewer | project | 閲覧のみ。**エージェントを使えない**（`agent.run` を持たない。MCP でも REST でも届かない。6.5） |
| project_evaluator | project | 貢献の評価（`contribution.view`）**だけ**。他のロールと独立で、オーナーでもこのロールが無ければ評価を見られない |

**1人が複数のプロジェクトロールを持てる。** 実効権限はその和集合である（6.4.1 の式の左辺第2項が、ロールの数だけの和になる）。評価者は他のロールと重ねて使う前提で、評価者だけを持つ人はプロジェクトのほかの画面を開けない。

**評価は、どの管理者からも独立させる。** `contribution.view` は `pb_administrator` にも配らない——人の評価に関わるため、アプリやプロジェクトの管理者であることを理由に見せない（評価の機能そのものは構想。`Requirements.md` の貢献の可視化）。**エージェントのトークンにも付けられない**（`ApiDesign.md` 4.5.3 の許可リストに入れない）。

**付与の上限：自分が持っていない権限を含むロールは、付与も剥奪もできない。** プロジェクト側の所属の口（`ApiDesign.md` 6.8.1）で、変える前後のロールそれぞれについて、そのロールの権限が呼び出し元のそのプロジェクトでの実効権限に含まれるかを見る。PM はオーナー（`project.edit` を含む）と評価者（`contribution.view` を含む）を付けられない。**例外として、オーナーは評価者を付与・剥奪できる**（自分を評価者にすることもできる。その抜け道は監査ログとメンバー一覧の表示で見えるようにする）。**システムロールの層の口（`ApiDesign.md` 6.8）にはこの上限を掛けない**——`pb_operator` の日々の保守（PM の指定）は、プロジェクトの権限を持たずに行うためである。

**プロジェクトロールもUIで扱う。** ユーザー詳細のメンバーシップ欄（`GuiDesign.md` 5.6.2）で付与・変更・剥奪ができ、権限マトリクス（同 5.6.3）に5ロールすべてが並ぶ。**プロジェクトごとの調整は「ロール × 情報の種類」の表で行う**（6.4.7）。**カスタムロールの作成と、組み込みロールそのものの権限の編集が構想として残る**（`ApiDesign.md` 7.3）。

**昇格の経路を権限で断つ。** `pb_operator` は `user.manage` を持つが、**システムロールの付与・変更と、管理者（`pb_administrator`）を対象にした保守**（編集・無効化・削除・パスワード／第2要素／パスキーのリセット・セッションの失効）には `user.role.assign` が要る（`ApiDesign.md` 6章）。管理者のパスワードを再設定できれば、その管理者としてログインできてしまうためである。ユーザーの追加で `system_role` を指定するのも同じ権限である。

### 6.4.4 画面・機能の制限方式

**サーバとフロントの二重で制御する。**

**サーバ側（本体）**：全 API ハンドラに必要権限を宣言し、ミドルウェアで検証する。

```go
r.With(RequirePermission("ticket.close")).
  Post("/projects/{key}/tickets/{seq}/close", h.CloseTicket)
```

**権限は chi のミドルウェアとしてルート定義に宣言する。** ハンドラ本体に権限チェックを書くと、新しいエンドポイントで書き忘れても気づけない。ルート定義に並べれば、`routes.go` を眺めるだけで全エンドポイントの必要権限を確認でき、テストで網羅も検証できる。

**「行や本文を読まないと決まらない判定」だけはハンドラに置く。** ミドルウェアはプロジェクトまでしか知らず、どの行を触るか・何を送ったかを見ないためである。

| 例 | ルートの宣言（入口の最小権限） | ハンドラが足す判定 | 出典 |
|---|---|---|---|
| コメントの編集・削除 | `comment.delete_any` または `comment.edit_own` | 自分が書いたものか | `ApiDesign.md` 9.8 |
| チケットの状態遷移 | `ticket.transition` | 呼び出し元がエージェントのとき、担当が自分の所有者か | `ApiDesign.md` 9.6 の検証6 |
| チケットの項目の更新 | `ticket.edit` または `ticket.self_edit` | 送った項目ごと：`type`（`ticket.edit`）、予定の縛り（`ticket.plan.edit`）、実行モード・readiness・スコープ境界（`ticket.execution.edit`）、担当と実行者（`ticket.assign`。**自分を担当にするだけなら要らない**）、実績ポイント（`ticket.actual_point.edit`） | `ApiDesign.md` 9.3・9.5.2 |
| 作業記録の訂正 | `ticket.view` | `ticket.edit`（実績ポイントは `ticket.actual_point.edit` も） | `ApiDesign.md` 共通作業タイマー |
| 段の並び替え | `ticket.edit` または `ticket.self_edit` | `ticket.edit` を持たない呼び出し元はエージェントの並びとして扱う | `ApiDesign.md` 9.4 |
| プロジェクトの所属 | `project.membership.manage` | 付与の上限（6.4.3） | `ApiDesign.md` 6.8.1 |
| チケット詳細の依存 | `ticket.view` | `plan.view` が無ければ `links` を空配列で返す（6.4.6） | `ApiDesign.md` 9.3 |
| ユーザーの追加 | `user.manage` | `system_role` を指定するなら `user.role.assign` | `ApiDesign.md` 6.2 |
| ロール × 情報の種類の表 | `role.manage` | 行の編集者（PM はオーナーの行に触れない）と付与の上限（6.4.7） | `ApiDesign.md` 5.9 |
| 文書の読み書き | `doc.view`（書き込みは `doc.edit` も） | 文書と祖先の区分の閲覧権限、書くなら区分の編集権限。区分を変えるなら元と先の両方（6.4.8） | `ApiDesign.md` 10章 |

**これらはハンドラに残す。** 3例目で行うと決めていた「権限の全体像の再整理」の結論である。どれも「送った値・触る行」で要る権限が決まり、ルートに宣言できない。宣言へ寄せるためにルートを項目ごとに分けると、1回の保存が複数の要求に割れ、途中で失敗したときに半端な状態が残る。**守ることは3つ。**

- **ルートには入口の最小権限を必ず宣言する。** ハンドラの判定は、それに**足す**ものだけにする（ルートの宣言を外して、ハンドラだけで守らない）
- **ハンドラは、ミドルウェアが計算済みの実効権限（`ProjectAuthz`）を読む。** 自分で計算し直さない——式（6.4.1）を1か所に保つ
- **判定を足したら、上の表に1行足す。** `routes.go` を眺めて分からない判定の一覧は、ここにしか無い

**対象のユーザーによって要る権限が変わる判定は、ルート定義に宣言する専用のミドルウェアで行う**（`RequireUserMaintainable`。ユーザー個別の書き込み。`ApiDesign.md` 6章）。対象が `pb_administrator` なら、`user.manage` に加えて `user.role.assign` を要する。ルートの `{id}` から対象の1行を読めば決まるので、ハンドラに置かずに済む。**ユーザーの追加で `system_role` を指定する場合だけは、本文の値で決まるのでハンドラが判定する**（`ApiDesign.md` 6.2）。

**1本のルートでクエリの値により必要権限が変わる場合は `RequirePermissionUnlessQuery`（`middleware/authz.go`）を使う。** 宣言をルート定義に残すためのもので、**読み取り専用で、素通しする部分集合を意図して公開しているものにだけ使う。** 認可が値の検証より先に走るため、権限の無い呼び出し元には `422` ではなく `403` が返る。

**フロント側（表示制御）**：ログイン時に実効権限の一覧を返し、ストアに保持する（`ApiDesign.md` 4.1）。

```
GET /api/v1/me
→ { actor: {...}, permissions: [...], projects: [{ key, roles, permissions }] }
```

- **ルーターガード**：ページごとに必要権限を定義し、不足時は 403 ページへ
- **コンポーネント**：`v-if="can('ticket.close')"` でボタンを出し分ける

フロントの制御は**利便性のためのものであり、セキュリティ境界ではない**。権限判定の正本は常にサーバ側に置く。

### 6.4.5 権限判定の実装上の注意

- ログインごとに実効権限を計算し、セッションにキャッシュする。ロール変更時は当該ユーザーのキャッシュを無効化する
  - 置き場は `access_token.cached_permissions` / `permissions_cached_at`（`DbDesign.md` 6.2）。キャッシュするのは**システムロールの層のみ**で、プロジェクトロールの層は毎回引く
  - 無効化は**アクター単位で全トークンを対象に**行う。複数のセッションやAPIトークンのうち1本だけ消しても、残りから旧権限で通れてしまう
  - 併せて **TTL 5分**を設ける。ロールの割り当てそのものを変えた場合（`role_permission` のシードをマイグレーションで書き換えた場合）は「当該ユーザーの無効化」では届かないためである。無効化が主、TTL は取りこぼしの安全弁という関係にする
- 権限不足は `403` を返し、`audit_log('permission.denied')` に記録する。**存在を隠したい資源（他プロジェクト）は `404` を返す**
  - **非メンバーがプロジェクトに届くのは、ルートが要求する権限をシステムロールの層で持つときだけである。** 持たなければ `404`。`pb_administrator` は全権限を持つので全ルートに届き、`pb_operator` はアーカイブ・復帰（`project.archive`）にだけ届く。チケット・文書・ダッシュボードは `project.view` 以下の中身の権限を要するので `404` になる。**役割の名前で判定しない**——割り当てはデータ側にある（6.4.2）
  - **トークンが特定のプロジェクトに紐づく場合（`access_token.project_id`）、他プロジェクトは `404`。** 当人がそのプロジェクトのメンバーであっても、アドミニストレータであっても通さない。6.5 がエージェントトークンに禁じる「他プロジェクトへのアクセス」の実施点はここである。ロール・権限とは独立した軸で、トークンスコープが「何をしてよいか」を絞るのに対し、こちらは「どのプロジェクトに対してか」を絞る
- **不変条件をAPI側で守る**：自分自身のロール変更・無効化・削除の禁止、最後の**有効な**アドミニストレータの降格禁止（`ApiDesign.md` 6.4 / 6.5）。UIだけで防ぐと、直接APIを叩いた際に誰もログインできないインスタンスが生まれうる
- エージェントからの操作は、権限に加えて①ワークフローの `is_agent_reachable`、②サーキットブレーカーの状態、③**担当が自分の所有者であること**（状態遷移のみ。`ApiDesign.md` 9.6 の検証6）、を追加で検証する
  - ③の意図は、**人が引き受けていないものをエージェントが動かさない**ことである。判定の材料は `ticket.assignee_id`（リースは構想。8.2）

### 6.4.6 データの種類ごとの閲覧

**閲覧の制限は、画面ではなくデータの種類にかける。** 目的は情報を隠すことであり、バックログ・ボード・ガント・検索が同じ API を読む以上、画面を隠しても API・MCP から同じものが読める。**種類ごとに閲覧の権限を1つ持ち、そのデータを返すすべての出口で判定する。**

| 種類 | 閲覧の権限 | 守るもの |
|---|---|---|
| プロジェクト | `project.view` | プロジェクトの入口。名前・設定の読み・暦・監視の方針 |
| チケット | `ticket.view` | チケットの一覧・詳細・検索、コメント・完了条件・参照・遷移、タグ・スプリント、委任の状態・完了レポート・作業記録 |
| 予定・計画 | `plan.view` | **ガント固有のデータ**：チケット間の依存（9.10.1 の一覧と、チケット詳細の `links`）、ガント・タイムラインの応答（`view=gantt` / `view=timeline`）、当初計画の版 |
| 進捗分析・統計 | `analytics.view` | ダッシュボードの集計（`stats`）、状態別推移（`ticket-trends`）、エージェントの使用量（`agent-usage`） |
| 文書 | `doc.view` | 文書の目次と本文。**区分（6.4.8）ごとに、さらに区分の閲覧権限で絞る** |
| 活動履歴 | `activity.view` | プロジェクトの活動履歴（変更前後の値にコメントの本文を含む） |

**開始日・期限はチケットの項目であり、`plan.view` では隠さない。** 隠すのは、計画として組み立てたもの（依存・版・ガントの全体像）だけである。日付まで隠すと、チケットを返すすべての応答から項目を抜く処理が要る。**再検討の条件は、チケットは見せて日付だけを隠したいプロジェクトが現れたとき。**

**活動履歴の行は、`activity.view` に加えて、その行の種類の閲覧権限を要る。** 行が何の変更かで、変更前後の値に入るものが決まるためである。**いま行はチケットだけ**（`entity_type='ticket'`。作成・削除・遷移・コメント）なので、ルートに `activity.view` と `ticket.view` を並べて宣言すれば足りる。**別の種類の行を足すときは、行ごとに絞る**（ハンドラの判定になる。6.4.4 の表に1行足す）。

**出口ごとの扱い**

| 出口 | 判定 |
|---|---|
| REST | ルートに種類の権限を宣言する（6.4.4）。`view=gantt` / `view=timeline` はクエリで種類が変わるので、`RequireProjectPermissionWhenQuery`（`middleware/authz.go`）で `plan.view` を足す |
| MCP | REST を内部で叩くので、REST の判定がそのまま効く（8.1）。ツールごとの権限は 8.2 |
| 検索 | チケットの一覧の絞り込みなので `ticket.view` |
| チケット詳細の `links` | **`plan.view` が無ければ空配列で返す**（ハンドラの判定。6.4.4） |
| 通知 | **読むときに、そのプロジェクトで `ticket.view` を持たない通知を除く**（一覧・未読の数・個別の操作。`ApiDesign.md` 4.8）。作るときではなく読むときに見るので、ロールを後で外しても効く |
| コンテキストパック | `ticket.view` が無ければパックごと拒む。**`doc.view` が無ければ、憲章の節を「権限が無いので載せない」の1行に置き換えて返す**（8.5.5）。**区分で見えない文書は黙って外す**（6.4.8。目次の REST が返さないので、パックは何もしなくても外れる） |
| 書き出し | ガントの Excel は画面が `view=gantt` の応答から作るので、`plan.view` に従う。監査ログの CSV はシステムロールの層（`auditlog.view`） |

**書き込みの口にも、その口が返すデータの種類の閲覧権限を宣言する。** 書き込みの応答は中身を返す——起票の応答には親・エピック・子の題名が入り、ずらしの試算には後続の題名が入る。書き込めても見られない組（`ticket.create` だけ、`ticket.plan.edit` だけ）を持つと、応答から見られないはずのものが読める。組み込みのロールにそういう組は無いが、表（6.4.7）・トークンのスコープ・カスタムロールで作れてしまうので、口の側で塞ぐ。

| 書き込みの口 | 書き込みの権限に AND で足す閲覧の権限 |
|---|---|
| チケット配下（`/projects/:key/tickets` と `/tickets/:seq/...` の `POST` `PUT` `PATCH` `DELETE`） | `ticket.view` |
| そのうち依存とずらし（`/links`・`/reschedule`）と、当初計画の版の保存・削除 | さらに `plan.view` |
| 文書（`/docs` の書き込み） | `doc.view` |

**書き忘れは試験で見つける。** ルートを列挙し、チケット配下の書き込みの口がすべて `ticket.view` の無い呼び出し元に `403` を返すことを確かめる（`routes_test.go`）。口を足したときに宣言を忘れると落ちる。

**見られない種類は、黙って除く**（通知・パック・`links`）。拒否で知らせると、「そこに何かある」ことが漏れるうえ、見られる部分まで使えなくなる。

**画面は、見られない種類のメニューを出さない。** 表示は判定の結果に従うだけで、判定そのものではない（6.4.4 のフロント側）。

**既定では、`project.view` を持つロールのすべてに新しい3つ（`plan.view` `analytics.view` `activity.view`）を配る。** 導入の前後で見え方を変えないためである。絞るのはプロジェクトごとの「ロール × 情報の種類」の表（構想）である。**発行済みのトークンのスコープにも同じ対応で足す**——スコープは発行時に固定されるので、足さないと旧い権限で読めていたもの（活動履歴・統計は `project.view`、ガント・依存・使用量は `ticket.view`）が読めなくなる（`DbDesign.md` 6.37）。

### 6.4.7 プロジェクトごとのロールの調整

**プロジェクトの性質に応じた調整は、オーナーと PM が「ロール × 情報の種類」の表で行う。** 文書ごと・機能ごとに権限を作らない——新しい文書や機能のたびに権限が増えるためである。

**表は組み込みロールからの差分だけを持つ**（`DbDesign.md` 6.38 の `project_role_override`）。行が無ければ組み込みロールのまま（`role_permission`）であり、新しいプロジェクトの初期値はそれである。6.4.1 の式の左辺第2項は、次の**プロジェクトでのロールの権限**に置き換わる。

```
プロジェクトでのロールの権限 = ( role_permission ∪ grant ) − deny
```

差分にするのは、組み込みロールに権限を足すマイグレーション（0075 など）を、プロジェクトごとの写しへ配り直さずに済ませるためである。**計算はビュー `project_role_effective_permission` の1か所に置き**、実効権限・`GET /me`・通知の可視・付与の上限（6.4.3）がすべてこれを読む。**再検討の条件は、カスタムロール（行の追加。`ApiDesign.md` 7.3）を作るとき**——組み込みでないロールは差分の基準を持たないので、そのロールは `grant` だけで表す。

**表の列（情報の種類）と段階**

列は画面の言葉で、裏で権限キーの組に対応させる。**対応はコードに持ち（`httpapi/v1/role_table.go`）、`GET` の応答で画面へ渡す**——画面に写しを持たせない（`ApiDesign.md` 4.5.9 と同じ理由）。

| 列 | 段階 | 段階が持つ権限 |
|---|---|---|
| チケット | なし／見る／編集 | 見る＝`ticket.view`。編集＝見る＋`ticket.edit` `ticket.transition` `ticket.self_edit` `ticket.reference.edit` `comment.create` `comment.edit_own` |
| 起票 | 不可／可 | 可＝`ticket.create` |
| 予定・計画 | なし／見る／編集 | 見る＝`plan.view`。編集＝見る＋`ticket.plan.edit` `schedule_baseline.create` |
| 進捗分析 | なし／見る | 見る＝`analytics.view` |
| 活動履歴 | なし／見る | 見る＝`activity.view` |
| 文書（一般） | なし／見る／編集 | 見る＝`doc.view`。編集＝見る＋`doc.edit` |
| 文書（内部） | なし／見る／編集 | 見る＝`doc.internal.view`。編集＝見る＋`doc.internal.edit` |
| 文書（限定） | なし／見る／編集 | 見る＝`doc.restricted.view`。編集＝見る＋`doc.restricted.edit` |
| エージェントを使う | 不可／可 | 可＝`agent.run` |

- **マスの段階は、その行のプロジェクトでの権限から読む。** 段階の権限をすべて持つ最も高い段階である。組み込みロールはどの列も段階に揃っている
- **マスを変えると、その列の権限キーについて、組み込みとの差を `grant` / `deny` で持つ。** 組み込みと同じに戻したキーは行を消す
- **表に載せない権限はロールのまま。** 担当の変更・クローズ・削除・タグ・スプリント・暦・所属・プロジェクト設定・委任・評価は、管理の操作として組み込みロールに従う
- **列の組み合わせを検査する。** 起票・予定・計画・活動履歴・エージェントを使うは、チケットが「見る」以上でないと保存できない（`422`）。書き込めて見られない組は応答から漏れを作り、見るだけの組は何も見えない設定になる。**進捗分析と文書は独立**——進捗分析は件数とチケット番号だけを返し（題名・本文を返さない）、文書はチケットに依らない。口の側の宣言（6.4.6）と二重に塞ぐ
- **文書（内部）・文書（限定）は、文書（一般）より高い段階にできない**（`422`）。文書の口は `doc.view` / `doc.edit` を宣言しているので（6.4.6）、一般を見られないロールに内部を見せても届かない。区分ごとの判定は口を通ったあとに行う（6.4.8）

**表の行と、編集できる人**

| 行 | 編集できる人 |
|---|---|
| オーナー | オーナー |
| PM・メンバー・閲覧者 | オーナーと PM |
| 評価者 | 表に載せない（評価だけのロールで、表の列に当たる権限を持たない） |

- **表の編集は `role.manage`**（オーナーと PM。`pb_administrator` はシステムロールの層で持つ）
- **付与の上限は 6.4.3 と同じ：自分が持っていない権限は、付与も剥奪もできない。** マスを変えて増える・減る権限キーのそれぞれが、呼び出し元のそのプロジェクトでの実効権限に含まれるかを見る。PM が持たない権限（例：`project.edit`）は列に無いので、実際に効くのは PM が自分から外された権限である
- **PM はオーナーの行に触れない**（403）。オーナーは自分の行も変えられる。表の編集（`role.manage`）は列に無いので、行を変えても表へ戻れなくなることはない
- **変更は監査ログに残す**（`project.role_table.update`。`ApiDesign.md` 2.10）

**付与の上限（6.4.3）は、ロールの権限をプロジェクトでの権限で数える。** 表で閲覧者に「エージェントを使う」を許したプロジェクトでは、閲覧者を付けるには `agent.run` を持っている必要がある。

**表の変更はすぐ効く。** プロジェクトロールの層は要求ごとに引く（6.4.5）ので、キャッシュの無効化は要らない。

### 6.4.8 文書の区分

**文書は区分を1つ持ち、ロールごとの閲覧・編集は区分ごとに表（6.4.7）で決める。** 文書ごとに権限を作らない——新しい文書のたびに設定の作業が要るためである。憲章（コンテキストパックに載る文書）も区分の対象にする。エージェントへの指示の仕方といったノウハウを、閲覧者やメンバーから守りたい場合があるためである。

| 区分 | キー | 閲覧 | 編集 | 組み込みロールの既定 |
|---|---|---|---|---|
| 一般 | `general` | `doc.view` | `doc.edit` | オーナー・PM・メンバー＝編集、閲覧者＝見る |
| 内部 | `internal` | `doc.internal.view` | `doc.internal.edit` | オーナー・PM・メンバー＝編集、閲覧者＝なし |
| 限定 | `restricted` | `doc.restricted.view` | `doc.restricted.edit` | オーナー・PM＝編集、メンバー・閲覧者＝なし |

`pb_administrator` はシステムロールの層ですべてを持つ。評価者はどれも持たない。

- **既存の文書はすべて一般にする。** 導入の前後で見え方を変えない
- **新しい文書には、プロジェクトの既定の区分が付く**（`project.default_doc_classification`。既定は一般。プロジェクト設定で変える。`project.edit`）。作成者は必要なときだけ変える
- **一般の権限キーは `doc.view` / `doc.edit` のまま。** 文書の口の入口（6.4.6）を兼ねるためで、内部・限定は一般より高い段階にできない（6.4.7）

**判定**

| 操作 | 要るもの |
|---|---|
| 読む（目次・本文・章・履歴） | 文書と**すべての祖先**の区分の閲覧権限。**親が見えない文書は子も見えない**——パス（`rules/naming`）から親の slug が漏れないようにするため |
| 書く（本文・題名・掲載方法・並び・移動・削除） | 読めること＋文書の区分の編集権限。移動先の親も読めること |
| 作る | 親が読めること＋付ける区分の編集権限。既定の区分を編集できない人は、区分を選び直す（`403`） |
| 区分を変える | 元と先の両方の区分の編集権限。自分が見られなくなる区分へは移せない |

- **見えない文書は `404 not_found` で返す。** `403` で返すと、そこに文書があることが漏れる（6.4.6 の「黙って除く」と同じ）。目次・`?outline=1`・パックからは黙って外す
- **区分の変更は監査ログに残す**（`doc.classification.update`。`ApiDesign.md` 2.10）。本文の履歴（`document_revision`）には残さない——区分は誰に見せるかであって、内容ではないため
- **判定はハンドラで行う**（6.4.4 の表の行）。行ごとの区分で決まるので、ルートの宣言では表せない。読む口はすべて文書の木の読み込み1か所を通るので、そこで絞る

**憲章を隠すときは画面で警告する。** 隠されたロールの人のエージェントは、その規約を知らずに動くことになるためである。警告を出すのは、コンテキストパックに載る文書（掲載方法が「載せない」以外）を、あるロールから見えなくする次の2つの操作である（`GuiDesign.md` 5.9.7・5.10）。

| 操作 | 警告 |
|---|---|
| 文書の区分を変える（Docs） | 新しい区分を見られないロールを挙げ、そのロールの人のエージェントのパックから外れると出す |
| 表で文書の列を下げる（ロールと権限） | その区分に載る憲章の件数を挙げ、そのロールの人のエージェントのパックから外れると出す |

**警告は止めない。** 隠すこと自体は正当な調整であり、確認したうえで保存できる。

**再検討の条件は、区分を4つ以上にしたいプロジェクトが現れたとき。** 区分は表の列になるので、増やすと表が横に伸びる。そのときは区分をプロジェクトごとに定義する形（区分の表を持つ）を考える。

## 6.5 エージェントの認証

人間ユーザーとは別系統として設計する。

| 項目 | 方針 |
|---|---|
| principal | `actor(kind='agent')` + `agent` テーブル。人間アカウントの借用をしない |
| **所有者** | **`agent.owner_actor_id`（必須）。エージェントはプロジェクトメンバの誰かに紐づく**（`DbDesign.md` 8.2.1） |
| **権限** | **所有者から導く（委譲）。** 下の式を参照 |
| トークン | `access_token(token_type='agent')`。プロジェクトスコープ必須、有効期限必須。接頭辞は `pb_agt_` |
| 発行 | **本人が自分の設定から**（`/me/agents`。`ApiDesign.md` 4.5、`Requirements.md` 10.9.1 系統B）。**発行時に一度だけ全文表示** |
| スコープ既定 | `project.view` `ticket.view` `ticket.create` `ticket.transition` `ticket.assign` `comment.create` `comment.edit_own` `doc.view` `doc.internal.view` `doc.restricted.view` `agent.run` `ticket.reference.edit` `ticket.self_edit`。**語彙は権限カタログのキーそのものである**（6.4.1）。**発行時に `doc.edit`・`doc.internal.edit`・`doc.restricted.edit`・`ticket.actual_point.edit`・`delegation.evaluate`・`ticket.plan.edit`・`tag.edit`・`sprint.manage`・`schedule_baseline.create` を追加できる**（`ApiDesign.md` 4.5.3 の許可リスト）。**追加できるのは所有者がそのプロジェクトで持つものだけ** |
| 禁止 | `ticket.close`、`knowledge` の直接更新、他プロジェクトへのアクセス。`doc.edit` は既定では与えず、発行時に追加できる |
| 信頼度 | `agent.trust_level` に応じて既定スコープを段階的に拡大（`Requirements.md` 10.10.3）。**実績の供給源が構想のため、既定値のまま使わない** |
| 失効 | 本人と管理画面から即時失効。サーキットブレーカー作動時は自動失効も選択可 |

**権限は所有者から導く。** エージェントは `app_user` の行を持たないため、6.4.1 の式のうちシステムロールの層が必ず空になる。そこで**所有者の層をそのまま使う**。

**認証時にもアクター種別とトークン種別を照合する。** エージェントは `token_type='agent'` だけを使い、人間は `session` または `api` を使う。旧 `/me/tokens` からエージェント名義の API トークンを発行できた経路があったため、発行時の制約だけに依存せず既存トークンも拒否する（`DbDesign.md` 6.21）。

```
実効権限 = ( 所有者のシステムロール ∪ 所有者のプロジェクトロール ) ∩ トークンのスコープ
             └─ その人の持つ権限がベース              └─ エージェント独自の権限の整理
```

**これは「人間アカウントの借用」ではない。** principal もトークンも監査の `actor_id` も別のままで、**借りるのは資格情報ではなく権限の根拠**である。事故の追跡は「どのモデルが」ではなく「誰の環境で」から始められる（`Requirements.md` 10.10.3）。副次的に、**所有者を無効化するとその人のエージェントも同時に効かなくなる。** 詳細と自立エージェントへの広げ方は `DbDesign.md` 8.2.1。

**既定スコープの変更は発行済みトークンに自動反映しない。** 追加する側が所有者へ再発行を案内し、所有者が必要な権限を確認して選び直す。固定値を維持する理由、案内に含める事項、見送った自動追従・差分表示・403案内の再検討条件は `ApiDesign.md` 4.5.3「既定スコープを増やしたときの運用」に置く。**既存の権限を分けたとき（6.4.6）は別で、発行済みトークンにも足す**——足さないと、発行時に読めていたものが読めなくなる（同 4.5.3「権限を分けたときの運用」）。

**スコープ既定は権限カタログのキーで書く**（6.4.1 の積は権限キーどうしの完全一致で取る。`ApiDesign.md` 4.4.2）。
既定は `agent.run` / `comment.create` / `comment.edit_own` / `doc.view` / `project.view` / `ticket.assign` / `ticket.create` /
`ticket.reference.edit` / `ticket.self_edit` / `ticket.transition` / `ticket.view` と、閲覧の `plan.view` / `analytics.view` / `activity.view`（6.4.6）、文書の区分の `doc.internal.view` / `doc.restricted.view`（6.4.8）の16件である。

**`ticket.self_edit` は既定に入れた**。`ticket.reference.edit` と同じ理由で、**起票したチケットを直すのは実装エージェントの通常の仕事**である。**`ticket.edit` は許可リストにも入れない**——9.5.2 の全項目を開けるので、**エージェントが `execution_mode` や `scope` を自分で緩められる**（`DbDesign.md` 6.13）。

**`doc.edit` は既定に入れないが、発行時に足せる。** `pb_put_doc` にこの権限が要る（8.2）が、載せるかは**そのエージェントが誰に付いているか**で決まる——PM のエージェントは持ち、実装だけを行うエージェントは持たない。**そもそも所有者が `doc.edit` を持たなければ、スコープに書いても積で消える**（持つのはオーナー・PM・メンバーで、閲覧者は持たない。`DbDesign.md` 8.1.4・6.36）。

**発行の口は許可リスト（既定 ∪ 追加7件）を受ける**（`ApiDesign.md` 4.5.3）。本節の「誰に付いているかで決まる」を、発行時に表せる。**`ticket.close` は許可リストにも入れない**——本節の禁止のうち、`doc.edit` だけが「決まる」と書かれている。

**追加の権限は、所有者がそのプロジェクトで持つものだけを受ける**（`ApiDesign.md` 4.5.3）。積で消えるので足しても効かないが、効かない権限が載ったトークンは「PM の補佐ができる」と読めてしまう。**一般メンバー配下のエージェントには PM を支援する権限を割り当てられない**——追加の9件のうち、文書の編集（`doc.edit`・`doc.internal.edit`）を除く7件は `pb_administrator`・`project_owner`・`project_manager` だけが持つ（`DbDesign.md` 7.3・6.36・6.39）。

**PM を支援する権限は `project.edit` から切り出す。** `tag.edit`（タグの作成・変更）・`sprint.manage`（スプリントの作成・変更・開始・終了）・`schedule_baseline.create`（当初計画の版の保存）である。`project.edit` はプロジェクト設定・暦・削除まで含み、エージェントに渡せない広さを持つ。**削除（タグ・スプリント・当初計画の版）は `project.edit` のまま残す**——戻せない操作は人が行う。渡さないのは `ticket.edit`・`ticket.close`・`ticket.delete`・`comment.delete_any`・`project.edit`・`delegation.manage` である。

**`comment.edit_own` を既定に含める**（pb-375）。`pb_update_note` が要求する権限で、**自分が書いたコメントの誤記を直すのは書いた本人の通常の仕事**である。「自分が書いたものか」は REST が行を読んで判定する（6.4.4）ので、所有者や他の参加者のコメントには届かない。**REST では同じ権限で自分のコメントの削除も通る**（`ApiDesign.md` 9.8。人の画面と同じ規則）が、MCP には削除の口を置かない（8.2「MCP でできないこと」）。発行済みのトークンには入らない（下記）。

**`agent.run` を既定に含める。** オーナー・PM・メンバーが持つ（`DbDesign.md` 8.2.6・6.36。システムロールの層では `pb_administrator` だけ）。**閲覧者は持たない**——閲覧者は外部の関係者であることが多く、エージェントは全件を順に読めて、読んだものはすべて PB の外へ出ていくためである。閲覧者に許すかはプロジェクトごとの設定で決める（6.4.7 の表）。

**エージェントのトークンは、プロジェクトのすべての口で `agent.run` を要る**（MCP の入口と REST の両方。無ければ `403`）。MCP の入口（8.3）だけで見ると、トークンを持つ人が REST を直接叩いて、エージェントを使えないはずのロールのまま読めてしまう。**判定はプロジェクトの認可ミドルウェアの1か所で行い**（`RequireProjectPermission`）、ルートごとに宣言しない——口を足すたびに書き忘れる余地を残さないためである。人のトークン・Cookie には掛けない。

**`ticket.reference.edit` を既定に含める**。`pb_add_reference` が要求する権限で（8.2）、**作業の跡を残すのは実装エージェントの通常の仕事**だから既定に置く——`doc.edit` のように「誰に付いているか」で変わらない。**`ticket.edit` を既定にも許可リストにも入れない**：外部参照だけでなく本文・担当・期日の書き換えや並べ替えまで開いてしまうためで、そこを切り出すために 0027 で権限を新設した（`DbDesign.md` 6.12.1）。

**エージェントによるクローズ禁止はDBレベルでも担保する。** ワークフローの `done` ステータスは `is_agent_reachable = false`、遷移の `allowed_actor_kinds` は `["user"]`（`DbDesign.md` 7.4）。

## 6.6 ネットワークと転送

- アプリは既定で `127.0.0.1` にのみ公開する。コンテナ内は `0.0.0.0:8080` で待ち受け、公開範囲は compose の `ports` で制御する（`DbDesign.md` 3.2）
- Cookie は `HttpOnly` `SameSite=Lax`。HTTPS 提供時は `Secure` を付与
- CSRF：Cookie 認証の状態変更系リクエストに CSRF トークンを要求する。Bearer トークン認証の場合は不要（`ApiDesign.md` 2.4）
- CORS：既定で同一オリジンのみ許可
- **DBはアプリ実行時ロール `pb_app`（DML のみ）で接続する。** DDL権限を持つ `pb_owner` と分離し、実行時のSQLインジェクションでテーブルを落とせないようにする（`DbDesign.md` 3.4）

### 6.6.1 PB 自身で TLS を終端する

**PB は TLS を自分で終端できる。** 証明書を1枚も登録していなければ平文の HTTP で待ち受け、
**登録されていれば TLS で待ち受ける。** 前段にリバースプロキシを置く構成も従来どおり使える。

**この節は `Requirements.md` 10.10.2 の前提を変える。** あの要件は「`127.0.0.1` にのみバインドする」
と定めていたが、**localhost だけで使うなら TLS は要らない。** TLS が必要になるのは PB を端末の
外へ出すときで、それは「**OSS として小さな PJ を手助けする**」（憲章 `vision`）ために避けられない。
**10.10.2 を「既定は `127.0.0.1`、外へ出すなら TLS の終端を必須とする」へ改める。**

#### 証明書と秘密鍵の置き場は DB である（10.3 の第3層）

| 置き場 | 採否 | 理由 |
|---|---|---|
| **DB の `tls_certificate`（暗号化）** | **採る** | **スケールアウトでは全レプリカが同じ証明書を出す必要があり、更新が全台に届かなければならない** |
| Pod ごとのファイル | 採らない | 更新の瞬間に pod ごとで証明書がずれる。10.3 で `pb.env` の書き換えを落としたのと同じ理由 |

**秘密鍵は平文で DB に置かない。** `pg_dump` がそのまま鍵を運ぶためで、規約「秘密をコードや
文書に書かない」と同じ理由による。**DB の外にある鍵で列を暗号化する**（封筒暗号）。

#### 暗号鍵は PB が自動生成し、環境変数で上書きできる

**利用者の決定。** **既定では PB が初回に鍵を作って DB に保存する。**
利用者の操作は要らず、**画面だけで証明書を登録できる。**

**`PB_SECRET_KEY` を必須にしない。** 必須にすると、証明書を1枚登録するために環境変数の設定と
再起動を利用者へ要求することになり、「設定は WebGUI を第一の口とする」という方針と矛盾する。

| 項目 | 決めたこと |
|---|---|
| 既定 | **PB が初回に32バイトを生成し、`app_secret` へ保存する**（`DbDesign.md` 6.16）。**利用者の操作は無い** |
| 上書き | `PB_SECRET_KEY`（32バイトの base64）を与えたときはそちらを使う。**与えた側が強い** |
| 形式 | 32バイト。AES-256-GCM の鍵長そのもので、長さの検証が1行で済む |
| **代償** | **既定では `pg_dump` に鍵と暗号文の両方が入る。** これは隠さず**画面に表示する**——「バックアップの持ち出しから秘密鍵を守るには `PB_SECRET_KEY` を与えてください」 |
| 取り違えたとき | **行があるのに1枚も復号できなければ起動を失敗させる。** 鍵の取り違えは**時間が経っても直らない設定の誤り**であり、起動してしまうと利用者には「繋がらない」としか見えない。**日付のせいで有効なものが無い場合とは区別する**——あちらは時刻で変わるので、警告を出して起動する |
| 鍵の交換 | 行に `key_id` を持たせ、**復号に使った鍵を識別できるようにする。** 交換の手順はまだ作らない（再検討の条件は、鍵の漏洩が疑われたとき） |

**「DB の中身を復号する鍵を DB に置く」ことの意味を隠さない。** 暗号化の目的は
**バックアップやレプリカの持ち出しから守ること**であり、既定ではその保護が効かない。
**効かないことを画面に出すのが、この判断を成立させる条件である**——黙って既定で
上がると、利用者は守られているつもりになる。

**生成した鍵を画面にも API にも返さない。** 表示しても利用者に使い道がなく、
**返す経路を作ると漏れる経路が増える**だけである。

#### 有効にする前に、どこで待ち受けることになるかを示す

**TLS を有効にする前に、有効化後の待受を出す。** 加えて**証明書の名前（SAN）と、
アクセスに使うホスト名が合っているか**を突き合わせる。**ここがずれているとブラウザが
警告を出す**ので、押す前に気づける面が要る。詳細は `GuiDesign.md` 5.12.1。

#### 出す証明書は「有効なもののうち `notBefore` が最も新しいもの」

**利用者の決定。** チケットの本文は「旧証明書期限で切り替え」だったが、
**その形は有効な証明書が1枚も無い窓を作りうる**——新証明書の `notBefore` が旧証明書の
`notAfter` より後だと、その間どちらも出せない。

```
選定：now が [notBefore, notAfter] に入る行のうち、notBefore が最大のもの
```

| 状況 | 出すもの |
|---|---|
| 新旧2枚が重なって有効 | **新しいほう**（`notBefore` が大きい） |
| 新証明書がまだ有効でない | 旧証明書 |
| 旧証明書が切れ、新証明書が有効 | 新証明書 |
| **有効なものが1枚も無い** | **TLS ハンドシェイクを失敗させる**（下記） |

**`crypto/tls` の `GetCertificate` で毎ハンドシェイクごとに選ぶ。** 再起動もリロードの合図も
要らず、**画面から登録した瞬間から次の接続で効く。** 期限による切り替えも時刻の比較だけで
起きるので、切り替えのための仕掛けを持たない。

#### 有効な証明書が無いときに平文へ落ちない

**TLS で待ち受けている間に有効な証明書が無くなったら、ハンドシェイクを失敗させる。**
平文へ落とす案は採らない——**利用者は HTTPS で公開しているつもりなので、黙って平文に
なるのが最悪の結果である。**

**このとき画面も API も見えなくなるので、復旧の口を2つ用意する。**

| 口 | 使い方 |
|---|---|
| 画面から `tls_enabled` を `false` にする | **再起動は要らない**（10.3 の待受の張り替え）。ただし**画面が見えている必要がある** |
| `PB_TLS_ENABLED=false` を与えて起動し直す | 第2層の設定に**環境変数が勝つ**ので、DB を触らずに平文へ戻せる（10.3 の優先順）。**画面へ到達できないときの口である** |
| 期限切れの証明書を `psql` で消す | 最後の手段 |

**`cookie_secure` の復旧経路と同じ考え方である**（10.3）。画面から直せなくなる設定には、
環境変数で上から押さえる口を必ず残す。

#### 平文と TLS を同時に待ち受けない

**待受は1つだけである。** 2つ開くと「どちらのポートで来たか」で `Secure` 属性や
公開エンドポイントの組み立てが分岐し、**同じ設定が2つの意味を持つ。**

**HTTP から HTTPS への転送は作らない。** 転送のためだけに平文の待受を
開くことになり、上の判断と矛盾する。**再検討の条件は、利用者が「http で来た人を
救いたい」と言ったとき**である。

#### 自己署名証明書は持ち込みだけを受ける

**利用者の決定。** PEM のアップロードだけを受け、**PB では生成しない。**
手順は `Development.md` 13章に書く。**フォーマル証明書と自己署名証明書を区別しない**
——どちらも PEM の証明書と秘密鍵であり、**PB は検証の連鎖を辿らない**（それをするのは
接続するクライアントである）。

**PB 自身が TLS を終端している要求（`r.TLS != nil`）では、`cookie_secure` によらず `Secure` を付ける。**
待受は1つで、TLS を有効にすると同じポートで平文を受けないので、付けても締め出しは起きない。
**前段にプロキシを置いて TLS を終端する構成ではアプリに平文で届く**ため、要求の TLS 有無からは
判定できない。その構成のために `cookie_secure` を残し、`Secure` は「TLS の終端」か「`cookie_secure`」の
どちらかが真なら付ける。

### 6.6.2 セキュリティヘッダ

**全応答にミドルウェアで付ける。** 値の一覧は `ApiDesign.md` 2.12。

**入れる理由は「いまの防御が崩れた日の受け皿」である。** Markdown は `lib/markdown.ts` 一本
（`html: false` ＋ `dompurify`）を通り、`:href` にユーザー入力が入る箇所はすべて `isWebUrl`
（`^https?://`）で守っている。**そのガードを誰かが外した日、あるいは `v-html` を1箇所素通しで
足した日に、止めるものが要る。**

**値はビルドの実物から決める。** ビルド後の `index.html` はインラインスクリプトを持たず（Vite が
外部ファイルを参照する）、CSS は外部リソースを読まず、client のソースに外部ドメインの
参照も無い。**したがって `script-src 'self'` で足りる。**

**`style-src` にだけ `'unsafe-inline'` を許す。** Vue の `:style` 束縛と CodeMirror が
実行時にスタイルを当てるためである。**これを外すには `:style` を全部 class へ書き換える
必要があるうえ、CodeMirror が注入する分は直せない**ので、費用に見合わないと判断した
。**スクリプトの実行を止めるのは `script-src` であり、そちらは
緩めていない。**

#### `Strict-Transport-Security` は出さない

**PB は http でも動く設計である**（`tls_enabled` の既定は false）。HSTS は
**一度ブラウザが受け取ると、その後 http で開けなくなる**——開発端末や、TLS を
無効に戻した環境で締め出しが起きる。これは 10.3 が「締め出されうる設定」に
払っている注意と同じ性質の事故である。

**再検討の条件**：**PB を TLS 必須で公開する構成を正式に支持したとき**
（いまは `tls_enabled` を切り替えられる形になっている）。そのとき、
TLS が有効なときだけ出す形にできるかを併せて見る。

#### 実機で確かめた

**画面を回して CSP 違反が1件も出ないことを見た。** DevTools の Console を
`Refused` で絞って **0 件**である（CSP 違反はこの語で始まる）。

| 見たもの | 結果 |
|---|---|
| ログイン画面 | Vue がマウントする。**`script-src 'self'` が JS の実行を妨げていない** |
| チケット詳細・Docs（Markdown と CodeMirror） | 描画・編集ともに違反なし |
| TOTP の登録 | **QR が出る**（`img-src data:` が効いている） |
| **リカバリコードの保存** | **ファイルが落ちる**（後述） |
| 画面 / 静的アセット / API の 401 / 未ビルド時の 503 | 4つのヘッダがすべて付く |

**`blob:` は許さなくてよい。** リカバリコードの保存は `URL.createObjectURL` で
`blob:` の URL を作るが（`RecoveryCodesDialog.vue`）、**`default-src 'self'` のまま
保存できた**——**CSP の `a[download]` によるダウンロードはフェッチディレクティブの
対象外**である、という仕様どおりの挙動である。**実機で確かめた事実**として残す。

**コンソールのノイズに注意する。** 検証時、Chrome 拡張機能由来のエラー
（`FrameDoesNotExistError` など、`background.js` から出るもの）が70件近く出ていた。
**PB とは無関係なので、`Refused` で絞ってから数えること。**

## 6.7 多要素認証（TOTP）

**本節が MFA の正本である。** 表定義は `DbDesign.md` 6.18、API は `ApiDesign.md` 3.4・4.6・6.9、
画面は `GuiDesign.md` 5.8 を参照。

**節を6章の末尾に置くのは、既存の節番号を動かさないためである。** 内容は 6.2〜6.3 の続きだが、
`6.4` 以降を繰り下げると、設計文書とコードの相互参照が全面的に動く。

### 6.7.1 何を第2要素にするか

| 項目 | いま | 将来 |
|---|---|---|
| 方式 | TOTP（RFC 6238） | —（**パスキーは第2要素にしなかった**。6.8.1） |
| 単位 | 利用者1人につき最大5件の認証器 | 同左 |
| 締め出しの手当て | リカバリコード10本 ＋ 管理者による解除 ＋ `pb admin mfa-reset` | 同左 |
| 適用範囲 | **ログインのときだけ** | 同左 |

**`user_identity` の抽象（6.1）には載せない。** MFA は「subject を特定する手段」ではなく、
**特定できたあとに重ねる関門**である。載せると、プロバイダを増やすたびに MFA の実装が増える。
**利用者に1つ結び付ける**ので、OIDC（構想）を足しても TOTP の実装は動かない。

**既に発行済みの API トークン・エージェントトークンには第2要素を要求しない。**
Bearer は対話的な認証を伴わない経路であり（6.2.2）、そこで6桁のコードを求める先が無い。
**トークンを持つことがそのまま権限である**という前提を、ここでは変えない。
**再検討の条件は、利用者が「トークンの発行そのものに第2要素を要求したい」と言ったとき**である。

### 6.7.2 TOTP のパラメータ

| 項目 | 値 | 根拠 |
|---|---|---|
| アルゴリズム | HMAC-SHA1 | RFC 6238 §1.2 の既定。認証アプリの事実上の共通解である |
| 桁数 | 6桁 | 同上 |
| 刻み | 30秒 | 同上 |
| 許容する窓 | 前後1刻み（計90秒） | RFC 6238 §5.2 が推奨する時計ずれの吸収。2刻み以上は総当たりの的を広げる |
| 共有秘密 | 20バイトの乱数を Base32（パディング無し） | RFC 4226 §4 の推奨（160ビット）。Base32 は手入力とQRの両方で使える |

**この5項目を列に持たない。** 秘密を作るのは PB だけなので、行ごとに違う値が入る経路が無い。
**他所で作られた TOTP を取り込めるようにする日が来たら、そのとき列を足す**——それが
再検討の条件である。

**同じ刻みのコードを2回受け付けない。** 照合が通った刻みの番号を `last_used_step` に残し、
それ以下を拒否する。**画面の後ろで盗み見たコードが30秒間使い回せる**のを防ぐ。

### 6.7.3 共有秘密は暗号化して保存する

**`app_secret` の鍵で AES-256-GCM で封じる**（6.6.1 と同じ鍵、同じ方式）。

**平文で持たない理由は、TLS の秘密鍵と同じである**（`DbDesign.md` 6.15）——
共有秘密が読めれば、その人のコードを何度でも作れる。**パスワードのハッシュと違い、
TOTP の共有秘密は検証のために平文が必要**なので、ハッシュではなく可逆の暗号を使う。

**代償も同じである**（`DbDesign.md` 6.16「代償を隠さない」）。既定では `pg_dump` に鍵と
暗号文の両方が入る。**`PB_SECRET_KEY` を与えたときだけ、その保護が効く。**

**鍵が無ければその場で作る。** 解決は `ResolveKey`（6.6.1）に委ね、MFA のために別の鍵を
持たない。**利用者の操作を要らなくする**という方針（10.3）と揃える。

### 6.7.4 ログインは2段になる

```
1. POST /api/v1/auth/login  { email, password }
     ↓ 6.2.1 の手順2〜5（ロック確認・Argon2id 照合）は変わらない
2. 確定済みの認証器が1件も無ければ、従来どおり手順6〜8（セッション発行）へ進む
3. 1件以上あれば、セッションを発行せず挑戦を1件作る
     ├─ 平文の挑戦トークン = "pb_mfa_" + base64url(random 32 bytes)
     ├─ DB には SHA-256 ハッシュのみ保存（5分で失効、試行5回で失効）
     └─ 200 { mfa_required: true, mfa_token, methods, expires_at }  ← Cookie は出さない
4. POST /api/v1/auth/login/mfa  { mfa_token, code }（または { mfa_token, recovery_code }）
     ├─ 挑戦を引く → 期限・試行回数・消費済みを確認
     ├─ TOTP を照合（前後1刻み）、またはリカバリコードを1本消費
     ├─ 失敗 → attempts++、audit_log('login.mfa_failure')、401
     └─ 成功 → 挑戦を消費済みにし、6.2.1 の手順6〜8 をそのまま行う
```

**挑戦を `access_token` に置かない。** 認証ミドルウェア（6.2.2）は `token_hash` で引いた行を
`token_type` で絞らずアクターを載せる。**`access_token` に中間状態を置けば、挑戦トークンが
そのまま API 全体を通る資格情報になる**——パスワードだけで第2要素を飛ばせてしまう。
**専用の表なら、その経路が構造上存在しない。** 棄却したのは `token_type` に `'mfa'` を足し、
ミドルウェア側で弾く案である。**弾き忘れが即座に認証の穴になる**形は採らない。

**パスワードを2回送らせる案も棄却した**（`POST /auth/login` に `totp_code` を足す形）。
表は増えないが、**1回のログインでパスワードが2往復する**。

**第2要素の失敗で `failed_attempts` を増やさない。** パスワードは既に正しいので、
ここで数えるとコードを打ち間違えた本人がアカウントごとロックされる。**総当たりは
挑戦ごとの5回と、IP 単位のレート制限（`ApiDesign.md` 2.9）で抑える。**

### 6.7.5 締め出しの手当てを3つ持つ

**TOTP を登録して認証アプリを失うと、手当てが無ければそのアカウントは永久に入れない。**

| 口 | 誰が | いつ効くか |
|---|---|---|
| リカバリコード10本 | 本人 | **認証器を失ったとき。** MFA を最初に有効にした瞬間に1回だけ表示する |
| 管理者による解除 | `user.manage` を持つ人 | 本人がコードも失ったとき。`ApiDesign.md` 6.9 |
| `pb admin mfa-reset --email` | 端末を触れる人 | **管理者が1人しかおらず、その人が締め出されたとき。** 画面側の口が成立しない |

**3つ目が要るのは、PB が小さなプロジェクトを対象にしているためである**（価値観）。
「他の管理者に頼む」が常に選べるとは限らない。**環境変数で上から押さえる復旧経路と
同じ位置づけ**であり（10.3）、端末と DB への到達を要求する最後の手段である。

**リカバリコードは Crockford Base32 で10文字（50ビット）を10本。**
`I` `L` `O` `U` を除く32文字を使うのは、**紙に書き写す値だから**である——
`I` と `1`、`O` と `0` は手書きで区別できない。 `access_token` と同じく
SHA-256 のハッシュだけを保存し、**平文は発行の1回しか出さない**（`ApiDesign.md` 4.4.1 と
同じ作法）。**Argon2id を使わないのは、コードが利用者の記憶に由来しないためである**
——50ビットの乱数に辞書攻撃は効かない。

**1本使ったら消費済みにする。** 残数を画面に出し、**0本になったら再発行を促す。**
**最後の認証器を削除したら、リカバリコードも消す**——MFA が無効な状態で残っていても
入口が無く、次に有効化したときに古いコードが通るのは筋が悪い。

## 6.8 パスキー（WebAuthn）

**本節がパスキーの正本である。** 表定義は `DbDesign.md` 6.19、API は `ApiDesign.md` 3.5・3.6・4.7・6.10、
画面は `GuiDesign.md` 5.1・5.6.2・5.8 を参照。

### 6.8.1 パスワードの代わりであって、第2要素ではない

**パスキーは、メールアドレスもパスワードも入力せずにログインする手段である**。
ログイン画面の「パスキーでログイン」を押すと、端末がパスキーを選ばせて生体認証か PIN を求め、
**通ればそのままセッションを発行する。**

| 項目 | 値 |
|---|---|
| 位置づけ | **パスワードの代わり**（6.2.1 の手順2〜5.5 を置き換える） |
| 入力 | なし（discoverable credential。メールアドレスを入力させない） |
| 単位 | 利用者1人につき最大5件 |
| 本人の確認 | **UV（生体認証か端末の PIN）を必須にする** |
| attestation | `none`（機種を検証しない。MDS も使わない） |
| 適用範囲 | ログインのときだけ（6.7.1 と同じ） |

**第2要素（6.7）には使わない**。棄却したのは、パスワードのあとで
TOTP と並べる案である。**チケットのゴールは
「生体認証を使ってログインできる」であり、パスワードを打ったあとに生体認証を足しても手間は減らない。**
**再検討の条件は、利用者が「パスキーを第2要素としても使いたい」と言ったとき**である。
登録は discoverable で行っているので、そのとき登録し直しは要らない。

**パスキー1回で多要素を満たす。** 端末を持っていること（所持）と、生体認証か PIN（生体または知識）を、
認証器が1回の操作で確かめる（NIST SP 800-63B の多要素暗号認証器に当たる）。
**UV を必須にするのはこのためである**——UV の無いパスキーは所持の1要素しか示さない。

**メールアドレスを入力させないので、アカウントの有無が漏れない。** 挑戦は誰に対しても同じ形で作り
（`allowCredentials` を空にする）、失敗は理由によらず同じ `401` を返す。

**パスワードの無いアカウントは作らない。** パスキーは既存の利用者が追加で登録するものであり、
`local_credential` を持たない利用者を生む経路は無い。**パスキーを失ってもパスワードで入れる**ので、
6.7.5 のような締め出しの手当ては要らない。

### 6.8.2 ログインの流れ

```
1. POST /api/v1/auth/passkey/options       ← 認証不要。IP 単位のレート制限（ApiDesign.md 2.9）
     ├─ 挑戦を作り、webauthn_challenge に purpose='login' で保存する（5分で失効）
     └─ 200 { options: { publicKey: { challenge, rpId, userVerification: "required", ... } }, expires_at }
2. ブラウザ：navigator.credentials.get(options) → 端末がパスキーを選ばせ、生体認証か PIN を求める
3. POST /api/v1/auth/login/passkey  { credential }
     ├─ clientDataJSON の challenge で挑戦を引く → 期限・消費済みを確認
     ├─ 挑戦を消費済みにする（検証より先に行う）
     ├─ credential_id で user_passkey を引く → actor.is_active を確認
     ├─ go-webauthn で検証（origin・rpIdHash・UV・署名・user handle・BE フラグ・sign count）
     ├─ 失敗 → audit_log('login.passkey_failure')、401
     └─ 成功 → sign_count・フラグ・last_used_at を更新し、6.2.1 の手順6〜8 をそのまま行う
```

**TOTP を登録している人にも、パスキーのあとで第2要素を求めない**。
6.8.1 の「パスキー1回で多要素を満たす」が根拠である。求めると、TOTP を持つ人にとって
パスキーの利点（入力が減る）がほとんど残らない。

**パスワード失敗のロック（`local_credential.locked_until`）はパスキーのログインを止めない。**
ロックはパスワードの総当たりへの手当てであり、パスキーは総当たりできない。**メールアドレスを
知っていれば他人でもロックを掛けられる**ので、止めると本人の入口が1つ減るだけである。
**`actor.is_active = false` は止める**——無効化は、管理者が入口を全部閉じる操作だからである。

**`must_change_password` はそのまま応答に載せる。** パスキーで入った人にも、画面は変更を促す
（`GuiDesign.md` 5.8「要パスワード変更の誘導」）。

**挑戦は検証より先に消費する。** 同じ応答を並行して2回送られても、通るのは1回だけになる。
検証に失敗した挑戦は捨てられ、やり直しは手順1から始まる。

**sign count が逆行したら拒否する。** 保存値と今回の値のどちらかが 0 でなく、今回が保存値以下なら、
認証器が複製された疑いがある（go-webauthn の `CloneWarning`）。**同期されるパスキーは常に 0 を返す**ので、
この判定に掛かるのは物理的な認証器だけである。

### 6.8.3 RP ID と origin は Host ヘッダから導く

**パスキーは RP ID（ホスト名）に結び付く。** `localhost:8081` で登録したパスキーは、
`pb.localhost:8081` で開いた画面では使えない——ブラウザが候補に出さない。

**RP ID は要求の Host からポートを除いた値、origin は `publicBaseURL`（`ApiDesign.md` 5.7.1）と
同じ組み立てにする**。28a・28b が公開 URL を Host から組み立てているのと
同じ暫定であり、**設定項目は足さない。**

**Host を信じてもフィッシングの穴にはならない。** RP ID と開いているページの origin の対応はブラウザが
強制するので、別のホストで開いた偽の画面では、PB の RP ID に結び付いたパスキーを使えない。

**登録時の RP ID を `user_passkey.rp_id` に残す。** 画面はいま開いているホスト名と比べ、違うものに
「このアドレスでは使えません」と出す（`GuiDesign.md` 5.8）。**残しておかないと、あとで RP ID を
設定にしたとき、どのパスキーが使えなくなるかを数えられない。**

**IP アドレスは RP ID になれない。** WebAuthn の RP ID は有効なドメインでなければならず、
go-webauthn v0.18 も拒否する。**`http://127.0.0.1:8080` で開いた画面ではパスキーを使えない**ので、
画面は理由を出してボタンを押せなくする。dev で試すときは `http://localhost:8080` で開く（`Development.md` 8章）。

**再検討の条件は、Host から導けなくなったとき**である（リバースプロキシの背後に置いたとき、または
参加者が別々のアドレスで同じインスタンスを見るようになったとき）。そのときは RP ID を公開エンドポイントと
一緒に設定にし、`rp_id` が設定値と違うパスキーの件数を画面に出す。
**RP ID を変えると、それまでのパスキーは全部使えなくなる。**

### 6.8.4 `user_identity` には載せず、`app_user` に吊る

**パスキーは本人を特定する手段である**（6.1 の①に当たる）。**ただし結び付く先は `user_identity` ではなく
`app_user` にする**。

**`user_identity` は「どのプロバイダの誰か」を1行で表す表である。** 列の多くは IdP のためにあり
（`auth_provider` の JIT・ロールマッピング・許可ドメイン）、パスキーではどれも使われない。
パスキーは1人に複数あり、端末ごとに増えて消える。**載せると `auth_provider.type` の CHECK を広げることになり、
`GET /auth/providers`（`ApiDesign.md` 3.3）がパスキーをログイン画面の IdP ボタンとして返す形になる。**

**6.1 の3段は崩れない。** ①がパスキーの検証（credential_id と user handle で利用者を特定する）であり、
**②で引く先が `user_identity` ではなく `user_passkey` になるだけ**で、③はパスワードと同じ経路を通る。

**`user_mfa_credential`（6.7）にも載せない。** あの表は「特定したあとに重ねる関門」であり
（`DbDesign.md` 6.18）、置くとログインの分岐（6.7.4 の手順2）がパスキーを第2要素として数えてしまう。

**user handle は `actor.id`（ULID の26文字）をそのまま使う。** WebAuthn は64バイト以下の不透明な値で、
個人を特定する情報を含まないことを求める。**ULID は個人を特定する情報を持たず、すでに API で出している識別子**なので、
別の乱数を列に持たない。

### 6.8.5 検証を go-webauthn に任せる

**CBOR の解析と署名の照合を自前で書かない**。攻撃者が形を決められる
バイナリの解析器であり、TOTP（6.7。約80行）や MCP（8章）を自前にした判断とは重さが違う。

**go-webauthn v0.18.1 は go 1.26.0 を要求するので、Go の最低版を 1.24 から 1.26 へ上げた**（3.1）。
`server/tools/go.mod` は据え置く——ツールは隔離してあり（`Development.md` 10.2）、1.26 の Go で動かすことに支障は無い。

**挑戦は DB に置く**（`webauthn_challenge`。`DbDesign.md` 6.19）。プロセスを再起動しても、
ログインの途中にいる人を失敗させないためである。**中身は go-webauthn の `SessionData` を JSON にしたもの**で、
ライブラリを上げると形が変わりうる。**挑戦は5分で失効するので、上げる前の挑戦は流し切ってよい**
（ライブラリの MIGRATION.md が求める扱い）。

**attestation は `none` を求め、MDS（FIDO のメタデータサービス）を使わない。** PB は機種を選ばない。
**再検討の条件は、特定の認証器だけを許したいという要望が出たとき**である。

### 6.8.6 乗っ取りからの復旧

**パスキーはパスワード無しで入れる鍵である。** 乗っ取った人が1本登録すると、パスワードの変更・リセット、
全セッションの失効、第2要素の解除（`ApiDesign.md` 4.3・6.6・6.7・6.9）のどれもその鍵を消さない。

| 口 | 誰が | いつ効くか |
|---|---|---|
| 自分の設定から削除 | 本人 | 見覚えのないパスキーが一覧にあるとき（`GuiDesign.md` 5.8） |
| 管理者による全削除 | `user.manage` を持つ人 | 乗っ取りの疑いがあり、本人が一覧を確かめられないとき（`ApiDesign.md` 6.10） |

**パスワードのリセットでは消さない**。パスワードを忘れただけの人までパスキーを
登録し直すことになり、**パスキーで入れたはずの人の入口を減らす。** `ApiDesign.md` 6.9 が締め出しの原因ごとに
口を分けたのと同じ判断である。

**端末から叩く口（`pb admin mfa-reset` に当たるもの）は作らない。** パスキーを失ってもパスワードで入れるので、
管理者が1人だけの構成でも締め出されない。

**登録と削除に現在のパスワードを求めない**（`ApiDesign.md` 4.6.4 と同じ扱い）。**再検討の条件も同じである**
——セッションの盗用を想定した見直しを行うとき、パスワード変更・メール変更・第2要素の削除と**まとめて**
再認証の対象にする。

---

# 7. REST API 設計

**正本は `ApiDesign.md`。** 本章は方針の要約に留める。

## 7.1 方針

| # | 方針 |
|---|---|
| 1 | リソース指向。動詞は状態遷移など名詞で表せない操作のみ `POST /:id/<action>` |
| 2 | 権限判定はサーバが正本。全エンドポイントに必要権限を宣言する |
| 3 | 画面の1表示 = 1リクエストを目指す。N+1 の往復を作らない |
| 4 | エラーは `code` で機械可読に。メッセージ文字列でのマッチングを不要にする |
| 5 | 権限のないリソースは 403 ではなく 404 |
| 6 | 秘密（パスワード・トークンの平文）は発行応答に1回だけ含める |

## 7.2 定義済みの範囲

| 領域 | エンドポイント | 状態 |
|---|---|---|
| 認証・セッション | `/auth/login` `/auth/logout` `/auth/providers` | 確定 |
| 自分自身 | `/me` `/me/password` `/me/tokens` | 確定 |
| プロジェクト | `/projects` `/projects/check-key` `/projects/:key` | 確定 |
| ユーザー管理 | `/admin/users` 系 | 確定 |
| ロール・権限 | `/roles` `/permissions` | 確定 |
| チケット | `/projects/:key/tickets` 系、`/tags`、`/sprints`、`/stats`、`/activity` | 確定（`ApiDesign.md` 9章） |
| タイムライン | `/projects/:key/tickets?view=timeline`、`/projects/:key/tickets/:seq/reschedule`、`/projects/:key/schedule-baselines` 系 | 確定（`ApiDesign.md` 9.2.7・9.17） |

**本表の「確定」は設計が確定した意味であり、実装済みという意味ではない。** `docs/design/openapi.yaml` に載るのは実装が済んだものだけである（役割と食い違い時の扱いは `ApiDesign.md` 1.3）。

---

# 8. MCPサーバ設計

**エージェントから見える面は MCP のみとする**（原則7）。REST API を直接叩かせる設計は採らない。理由は `Requirements.md` 10.10.1——`curl -H "Authorization: Bearer ..."` を組み立てさせた時点で、資格情報がモデルのコンテキストを通過する。

## 8.1 REST 層との責務分担

**MCP は REST API の薄いラッパである**（`Requirements.md` 10.3.1）。ビジネスルール・権限判定・検証は REST 層（`internal/httpapi`）に置き、**MCP 層は入出力の形を変えるだけ**にする。

| 層 | 持つもの | 持たないもの |
|---|---|---|
| REST | 権限判定、検証、状態遷移、トランザクション | エージェント向けの言い換え |
| MCP | ツール定義、description、応答の整形、トークン予算 | 独自のビジネスルール |

**同じ規則を2か所に書かない。** エージェントだけに許す・禁じることは、**権限（`doc.edit` 等）とワークフロー（`is_agent_reachable` / `allowed_actor_kinds`）で表す**——MCP 層の `if` で表さない。前者は DB に残り監査できるが、後者は経路を1つ増やすたびに漏れる。

## 8.2 ツールと必要権限

**正本は `Requirements.md` 10.3.2**（状態の列つきの一覧）。ここでは REST 側の対応と必要権限だけを示す。

| ツール | REST | 必要権限 |
|---|---|---|
| `pb_get_project` | `GET /projects/:key` | `project.view` |
| `pb_list_docs` | `GET /projects/:key/docs?outline=1` | `doc.view` |
| `pb_get_doc` | `GET /projects/:key/docs/*path?section=` | `doc.view` |
| `pb_list_tags` | `GET /projects/:key/tags` | `ticket.view` |
| `pb_list_sprints` | `GET /projects/:key/sprints` | `ticket.view` |
| `pb_list_activity` | `GET /projects/:key/activity` | `activity.view` `ticket.view` |
| `pb_get_task` / `pb_list_tasks` | `GET /projects/:key/tickets(/:seq)` | `ticket.view` |
| `pb_list_comments` | `GET /projects/:key/tickets/:seq/comments` | `ticket.view` |
| `pb_get_context` | **合成**（`GET /tickets/:seq` ＋ `GET /docs` ＋ `GET /docs/*path` ＋ `GET /tickets/:seq/delegation-status`。8.5.5） | `ticket.view`（`doc.view` が無ければ憲章を載せない。6.4.6） |
| `pb_get_planning_data` | `GET /projects/:key/tickets?view=gantt`（8.5.7） | `ticket.view` `plan.view` |
| `pb_get_delegation_summary` | `GET /projects/:key/tickets/:seq/summary` | `ticket.view` |
| `pb_get_agent_usage` / `pb_list_agent_runs` | `GET /projects/:key/agent-usage(/runs)` | `analytics.view` |
| `pb_create_ticket` | `POST /projects/:key/tickets` | `ticket.create` |
| `pb_update_ticket` | `PATCH /projects/:key/tickets/:seq` | **`ticket.self_edit`**（時間重複チェックとアンカーは `ticket.plan.edit`。担当は `ticket.assign`、ただし所有者を担当にするだけなら不要。実行モード・readiness・スコープ境界は `ticket.self_edit` では開けない） |
| `pb_put_dod` | `GET|POST|PATCH|DELETE /projects/:key/tickets/:seq/dod` | **`ticket.self_edit`** |
| `pb_add_link` / `pb_update_link` / `pb_delete_link` | `POST|PATCH|DELETE /projects/:key/tickets/:seq/links(/:id)` | `ticket.plan.edit` か `ticket.edit` |
| `pb_move_task` | `POST /projects/:key/tickets/:seq/move`（順序・段・ルートにする） | `ticket.plan.edit` か `ticket.edit` |
| `pb_create_tag` / `pb_update_tag` | `POST|PATCH /projects/:key/tags(/:id)` | `tag.edit` か `project.edit` |
| `pb_create_sprint` / `pb_update_sprint` | `POST|PATCH /projects/:key/sprints(/:id)` | `sprint.manage` か `project.edit` |
| `pb_start_sprint` / `pb_finish_sprint` | `POST /projects/:key/sprints/start`・`/sprints/:id/finish` | `sprint.manage` か `project.edit` |
| `pb_create_schedule_baseline` | `POST /projects/:key/schedule-baselines` | `schedule_baseline.create` か `project.edit` |
| `pb_reschedule_task` | `POST /projects/:key/tickets/:seq/reschedule`（8.5.7） | `ticket.plan.edit` / `ticket.self_edit` / `ticket.edit` のいずれか |
| `pb_create_doc` | `POST /projects/:key/docs` | **`doc.edit`** |
| `pb_put_doc` | `PATCH /projects/:key/docs/*path` | **`doc.edit`** |
| `pb_post_note` | `POST /projects/:key/tickets/:seq/comments` | `comment.create` |
| `pb_update_note` | `PATCH /projects/:key/tickets/:seq/comments/:id`（自分のコメントだけ） | `comment.edit_own` |
| `pb_add_reference` | `POST /projects/:key/tickets/:seq/references` | **`ticket.reference.edit`** |
| `pb_update_reference` | `PATCH /projects/:key/tickets/:seq/references/:id` | **`ticket.reference.edit`** |
| `pb_submit_plan` | `POST /projects/:key/tickets/:seq/plan`（`Delegation.md` 6章。pb-247） | `ticket.create`（+ main の身元確認） |
| `pb_submit_evaluation` | `POST /projects/:key/tickets/:seq/evaluation`（`Delegation.md` 7章。pb-248） | **`delegation.evaluate`**（+ 評価エージェントの身元確認） |
| `pb_raise_confirmation` | `POST /projects/:key/tickets/:seq/confirmation`（`Delegation.md` 8章。pb-249） | `ticket.create`（+ main の身元確認） |
| `pb_update_handoff` | `POST /projects/:key/tickets/:seq/handoff`（`Delegation.md` 9.3・11章。pb-250） | `ticket.create`（+ main の身元確認） |
| `pb_record_metric` | `POST /projects/:key/tickets/:seq/metrics/:metric/values`（`Delegation.md` 4.2・8.3。pb-277） | `ticket.create`（+ main の身元確認。人は画面から） |
| `pb_transition_task` | `POST /projects/:key/tickets/:seq/transition` | `ticket.transition` |
| `pb_list_transitions` | `GET /projects/:key/tickets/:seq/transitions` | `ticket.view` |
| `pb_submit_result` | `POST /projects/:key/tickets/:seq/reports`（`ApiDesign.md` 9.15） | `ticket.transition` |
| `pb_start_work` / `pb_record_work` | `POST /projects/:key/tickets/:seq/work-sessions(/:id/events)`（8.5.7） | `agent.run` ＋ `ticket.transition` |
| `pb_list_work` | `GET /projects/:key/tickets/:seq/work-sessions`（8.5.7） | `ticket.view` |
| `pb_wait` | **合成**（`GET /tickets/:seq` ＋ `GET /activity?entity=ticket:<seq>` を間隔を置いて ＋ 変化にコメントがあれば `GET /tickets/:seq/comments`。8.5.6） | `ticket.view` `activity.view` |
| `pb_claim_task` / `pb_release_task`（**構想**） | リース（`DbDesign.md` 8.2.2） | `ticket.transition` |

**自律実行のための5本**（`pb_submit_plan` / `pb_submit_evaluation` / `pb_raise_confirmation` / `pb_update_handoff` / `pb_record_metric`）は、**自律実行が無効なら `tools/list` に出さない**（`Delegation.md` 1.3）。

### MCP でできないこと

**プロジェクトの REST のうち、MCP に口が無いものを挙げる。** エージェントがこれらを頼まれたら、人に画面での操作を頼む。**口を足すときは本節から外し、上の表に足す。**

| 操作 | 口を置かない理由 | 再検討の条件 |
|---|---|---|
| チケットの削除・クローズ、他人のコメントの削除、参照の削除 | 戻せない。クローズは人が判定する（`ticket.close` はエージェントに渡せない。6.5） | — |
| 自分のコメントの削除 | 人が読んだ後で消えると経緯が追えない。直す口（`pb_update_note`）で足りる | 誤投稿を消せないことが運用で問題になったとき |
| タグ・スプリント・当初計画の版の削除 | 戻せない。`project.edit` が要り、エージェントに渡せない（6.5） | 誤って作ったものをエージェントが片付ける手順が要るとき |
| 実行モード・readiness・スコープ境界・種別・実行者・`actual_hours` の変更 | エージェントを縛る側が書く欄（`ticket.self_edit` が受け付けない。`ApiDesign.md` 9.5.2） | — |
| 文書の削除・版の履歴の閲覧 | 削除は戻せない。履歴は人が画面で比べる | 版を選んで戻す作業をエージェントに頼むようになったとき |
| 委任の開始・承認・差し戻し・一時停止・再開・取り下げ、確認待ちへの回答、計画への異議・差し戻し | 人の操作（`delegation.manage`。`Delegation.md`） | — |
| 計画の版・評価の一覧（`GET /plans`・`/evaluations`） | `pb_get_context` が委任の状態として必要な分を載せる | 評価エージェントが過去の評価を読み比べる手順が要るとき |
| プロジェクトの設定・アーカイブ・削除、カレンダー、当初計画の版の閲覧、統計・推移、エージェントの登録・監視、作業記録の整理、ロール × 情報の種類の表（6.4.7） | プロジェクトの土台であり、人が決める | — |

**プロジェクトの外の REST**（`/me`・`/admin`・`/auth`、プロジェクトの一覧・作成、ロールなど）は**持たない**。MCP はプロジェクト単位の口であり（8.3）、トークンや接続情報を返すツールは持たない（下記）。

### リースを持たず、状態遷移を開ける

**`pb_claim_task` / `pb_release_task`（リース）を持たない。** 汎用的なプロジェクト管理から見ると、
claim / リースという考え方は馴染まない。**設計上のリースは掲示であって錠ではない**——`Requirements.md` 10.3.3 自身が
「**第一の目的は、いま誰が触っているかを他の参加者に見せること**」「少人数運用では**緩やかな整合**で実害はない」と書いている。

リースが解こうとしていた3つは、次のように扱う（詳細は `DbDesign.md` 6.6）。

| 解こうとしていたもの | 扱い |
|---|---|
| 可視性 | **`assignee_id` ＋ `working_agent_id` ＋ `status_key` で足りる。** TTL 30分はエージェントのセッションの時間尺度で、PB が目指す分野横断のプロジェクト管理には合わない |
| 排他 | **発生しない。** `/pb-implement <seq>` は人が番号を指定して走らせる。エージェントが自律的に拾うのは `pb_next_task`（構想） |
| 詰まり防止 | 占有しないので詰まらない |

**代わりに、状態遷移を MCP に開ける。** 設計原則7 は「エージェントから見える面は MCP のみ」と定めるので、
REST にある状態遷移（9.6 / 9.7）にも MCP の口（`pb_transition_task` / `pb_list_transitions`）を置く。

**`pb_claim_task` / `pb_release_task` は構想である**（`Requirements.md` 10.3.2）。**再検討の条件は自律取得（`pb_next_task`）の実装である**——そのときは `working_agent_id` を「宣言」から「条件」へ格上げすれば足り、テーブルを足さずに済む。TTL による失効（`stale` の検知）が要ると分かった時点で `task_lease` の器を起こす。**自律実行（`Delegation.md`）はこの条件に当たったが、委任の中ではまだリースは要らないと判定した**——1つの委任に main は1つで、sub は main の principal で動くため、排他は main の内部の問題になる（同 12.3）。**再検討の条件は、委任の消化を複数ベンダーのエージェントに配る段階へ移した。**

**`pb_put_doc` は `doc.edit` を要求する。** エージェントのトークンにこの権限を載せるかは、**そのエージェントが誰に付いているか**で決まる（`Requirements.md` 10.10.3）。PM のエージェントは持ち、実装だけを行うエージェントは持たない。**発行時に許可リストから選ぶ**（`ApiDesign.md` 4.5.3）。

**トークンや接続情報を返すツールを一切持たない**（`Requirements.md` 10.3.1）。

## 8.3 エンドポイントとスコープ

```
/mcp/<project_key>
```

**URL パスにプロジェクトキーを含める**（`Requirements.md` 10.8.8）。これにより手順ファイルがプロジェクト非依存になり、すべてのリポジトリで同じ雛形を使い回せる。

**トークンのプロジェクトスコープと URL の整合はサーバが検証する。** 食い違えば `404`——6.4.5 が定める「トークンが特定のプロジェクトに紐づく場合、他プロジェクトは 404」の実施点がここである。

**エンドポイント自体の必要権限は `agent.run`。** 0019 がこのキーの意味を「自分に紐づくエージェントを MCP から走らせてよい」と定め、プロジェクトのロールへ配り直した（`DbDesign.md` 8.2.6）。**0074 からはオーナー・PM・メンバーが持ち、閲覧者は持たない**——閲覧者のエージェントは MCP に接続できない（6.5、`DbDesign.md` 6.36）。個々のツールの権限（8.2）はその内側で REST 層が判定する。

**Cookie では通さない。Bearer トークンだけを受ける。** `ApiDesign.md` 2.4 は「CSRF トークンを要求するのは Cookie 認証のときだけ」と定めており、MCP の口を Cookie に開けると、CSRF の検証を持たない `POST` が1本増える。**write 系ツールを持つので、それは穴になる。** MCP クライアントが PB の Cookie を持つことはない。

## 8.4 プロトコル

**プロトコルは公式 Go SDK（`github.com/modelcontextprotocol/go-sdk` v1.8.0）に任せる**（pb-258。乗り換えの判断は 8.6）。
PB が持つのは**ツールの定義と中身**（REST を内部で叩く。8.1）だけで、版の交渉・ヘッダの検証・応答の形は SDK が持つ。

| 項目 | 採るもの |
|---|---|
| トランスポート | Streamable HTTP。**`POST /mcp/<project_key>` の1経路**。SDK の `StreamableHTTPHandler` を **Stateless** で使う。応答は SDK が `application/json` か SSE かを選ぶ |
| プロトコル版 | **新旧の両方を話す。** 新方式（2026-07-28。リクエストごとの `_meta` と `server/discover`）と、旧方式（`initialize` のハンドシェイク。2025-11-25 以前）。**Claude Code は新方式、Claude Desktop（`mcp-remote`）・Codex・Copilot は旧方式で話してくる**（pb-158 のプローブ。`Delegation.md` 10.2） |
| セッション | 持たない（Stateless）。旧方式のクライアントにも、リクエストごとの一時的なセッションで応じる |
| `GET` / `DELETE` | `405`。**サーバ発の通知を持たない**——通知はどのクライアントでもモデルを起こさない（`Delegation.md` 10.2）。状態の変化は待ち受けツールで知らせる（同 10章） |
| ヘッダ | **SDK が検証する。** `Accept` に `application/json` と `text/event-stream` の両方が無ければ `400`、新方式で `Mcp-Method` / `Mcp-Name` が本文と食い違えば `400`（`HeaderMismatch`）。実クライアントは4つとも両方を送っている |
| `tools/list` の並び | **名前の順**（SDK が並べ替える。仕様が決まった順を求める）。呼ぶ順は `/pb-implement` の手順が教える |
| DNS rebinding の対策 | **SDK の対策を切る。** SDK は Host が `localhost` そのものかループバックの IP かしか見ないので、stg の `pb.localhost` が `403` になる。**/mcp は Bearer しか受けない**（8.3）ので、再束縛で届く要求には資格情報が載らない |

**ツールの中身には元の HTTP リクエストが要る**——REST の内部呼び出しに `Authorization` を引き継ぎ、URL からプロジェクトキーを取るためである。
SDK はリクエストごとにサーバを組み立てる関数を呼ぶので、そこで元のリクエストを包んだ処理を登録する（`mcp/sdk.go`）。

**エラーは2系統に分ける。**

| 起きたこと | 返し方 |
|---|---|
| 認証できない（トークンが無い・失効・所有者が無効） | **HTTP `401`**（`ApiDesign.md` 2.5 の本文）。JSON-RPC へ入る前に落とす |
| URL のプロジェクトへ到達できない／トークンのスコープ外 | **HTTP `404`**（同上。8.3） |
| `agent.run` を持たない | **HTTP `403`**（同上） |
| 本文が JSON として壊れている・`Accept` やヘッダが足りない／食い違う・知らないメソッド | **SDK が返す**（JSON-RPC のエラー、または HTTP `400`。仕様のとおり） |
| 引数の型・必須が違う／知らないツール名 | `-32602`（知らない名前は SDK、引数はツールの処理が返す） |
| **ツールが呼んだ REST が 4xx / 5xx を返した** | **`tools/call` の結果に `isError: true`** を立て、本文に 2.5 の `code` と `message` を載せる |

**最後の1行が要点である。** 権限不足（`403`）や見つからない（`404`）は**プロトコルの誤りではなく、そのツール呼び出しの結果**であり、モデルが読んで利用者へ伝えるべきものである。JSON-RPC エラーで返すとクライアントが「サーバの不具合」として扱い、文面がモデルに届かない。逆に、知らないメソッドや壊れた引数は**クライアント側の不具合**なので JSON-RPC エラーで返す。

**MCP 層は REST を内部の HTTP 呼び出しで叩く**（同一プロセス内で同じ chi ルータへ渡す。`Authorization` ヘッダを引き継ぐ）。8.1 が定める「ビジネスルール・権限判定・検証は REST 層に置く」を、**経路として強制するため**である。ハンドラを直接呼ぶ形にすると `RequireProjectPermission` を通らない経路が生まれ、権限判定が2か所になる。

**内部で読んだ応答の日時は ISO8601 UTC に戻して返す**（pb-224）。REST はエポックミリ秒（`ApiDesign.md` 2.2）だが、MCP は ISO8601 のまま残す——エージェントはエポック値の換算を誤りやすい。戻すのは名前が `_at` で終わる項目（と証明書の `not_before` / `not_after`）の整数で、実装は `mcp/rest.go` の `isoTimes` 1か所である。

## 8.5 ツールの引数と応答

### 8.5.1 write 系

| ツール | 引数 | 叩く REST | 応答 |
|---|---|---|---|
| `pb_create_ticket` | `type`, `title`, `body_md?`, `priority?`, `parent_seq?`, `assignee_id?`, `tag_ids?`, `estimate_point?`, `estimate_hours?`, `start_date?`, `due_date?`（終日。`YYYY-MM-DD`）, `start_at?`, `due_at?`（時刻付き。時差を含む ISO8601）, `no_overlap?`, `start_pinned?`, `due_pinned?` | `POST /projects/:key/tickets` | **要点だけ**（`id` / `seq` / `status` / `version` / `parent_seq`） |
| `pb_update_ticket` | `seq`, ＋ 上の任意引数から **`type` を除いたもの**、`actual_point` と `actual_point_version` の対（**送ったものだけ更新**） | `PATCH /projects/:key/tickets/:seq` | **要点だけ**（`seq` / `status` / `version` / `updated_at`） |
| `pb_put_dod` | `seq`, `add?[]`, `update?[]`, `delete?[]` | 9.9 の `POST` / `PATCH` / `DELETE` | 9.9 の一覧をそのまま |
| `pb_list_tags` | （なし） | `GET /projects/:key/tags` | 9.11 の一覧をそのまま |
| `pb_create_doc` | `slug`, `title`, `parent_path?`, `body_md?`, `sort_order?`, `pack_mode?` | `POST /projects/:key/docs` | **要点だけ**（`path` / `version` / `updated_at`） |
| `pb_put_doc` | `path`, `body_md?`, `title?`, `slug?`, `parent_path?`, `sort_order?`, `pack_mode?`, `change_reason?`（**`change_reason` 以外のどれか1つは必須**） | `GET` してから `PATCH /projects/:key/docs/*path` | **要点だけ**（`path` / `version` / `updated_at`） |
| `pb_post_note` | `seq`, `body_md`, `kind?`, `in_reply_to?` | `POST /projects/:key/tickets/:seq/comments` | **要点だけ**（`id` / `kind` / `created_at`） |
| `pb_update_note` | `seq`, `id`, `body_md?`, `kind?`（**どちらか1つは必須**） | `PATCH /projects/:key/tickets/:seq/comments/:id` | **要点だけ**（`id` / `kind` / `updated_at`） |
| `pb_add_reference` | `seq`, `repository`, `branch?`, `commit_sha?`, `url?`, `label?`, `note?`, `kind?` | `POST /projects/:key/tickets/:seq/references` | 9.10.2 の1件をそのまま |
| `pb_update_reference` | `seq`, `id`, `repository?`, `branch?`, `commit_sha?`（**どれか1つは必須**） | `PATCH /projects/:key/tickets/:seq/references/:id` | 9.10.2 の1件をそのまま |
| `pb_submit_plan` | `seq`, `skeleton`, `body_md`, `reason_md`, `scope?`, `declared_class?` | `POST /projects/:key/tickets/:seq/plan`（`Delegation.md` 6章） | 提出した計画の版をそのまま（`measured_class` / `status` を含む） |
| `pb_submit_evaluation` | `seq`, `target_kind`, `verdict`, `findings`, `plan_version?`, `class_check?`, `tokens_used?` | `POST /projects/:key/tickets/:seq/evaluation`（`Delegation.md` 7章） | 作成した評価をそのまま（`round` を含む） |
| `pb_raise_confirmation` | `seq`, `reason`, `question_md`, `options?` | `POST /projects/:key/tickets/:seq/confirmation`（`Delegation.md` 8章） | 立てた確認待ちをそのまま |
| `pb_update_handoff` | `seq`, `body`, `trigger` | `POST /projects/:key/tickets/:seq/handoff`（`Delegation.md` 9.3・11章） | 更新した引き継ぎノートをそのまま（`next_move` を含む） |
| `pb_record_metric` | `seq`, `metric`, `value`, `note_md?` | `POST /projects/:key/tickets/:seq/metrics/:metric/values`（`Delegation.md` 4.2・8.3） | 積んだ値をそのまま（入れた人を含む） |

**`pb_submit_plan` は呼び出し元がその委任の main であることをハンドラが確かめる。** ルートの宣言は `ticket.create`（12.2 と同じ束）だが、**main でなければ 403**——権限とは別に、身元そのものが条件になる唯一のツールである。`scope` を省略すると委任のいまの範囲を使う。**`pb_submit_evaluation` も同じ形で、呼び出し元がその委任の評価エージェントであることを確かめる**（違えば 403）。`target_kind=plan` のときは `plan_version` が要る。**`pb_raise_confirmation` も main の身元を確かめる。** `reason` は main が立てられる5つ（`scope_change`・`irreversible_external`・`charter_change`・`sensitive_area`・`hearing`）に限る——`evaluation_unable`・`budget_exceeded` は評価の提出や PB 自身が内部から立てるため、このツールでは指定できない（`422`）。**`pb_update_handoff` も main の身元を確かめる。** ノートは追記のみで、応答の `next_move` は main の自己申告とは別に PB が計算する推奨である。**`pb_record_metric` も main の身元を確かめる**（人は画面から入れる。評価・他のエージェントは 403）。値は自己申告なので、入れた人を残し、周期の要約に「エージェントが入れた値」と出す（pb-277）。

**引数の名前は `ApiDesign.md` の本体フィールドに揃える**（`body` ではなく `body_md`、`parent` ではなく `parent_seq`）。8.5 の冒頭が述べるとおり、名前が一致していればエージェントは迷ったときに設計文書を引ける。

**`pb_create_doc` の `slug` は `^[a-z0-9][a-z0-9-]{0,63}$` に従う。** 大文字や `.md` は付けない。同じ親の下に同名があれば REST の `409 already_exists` を返す。`doc.edit` を持つトークンだけが作成できる。配布する接続設定の自動承認一覧には入れず、書き込みのたびに確認する。

**`assignee_id` は `me` を受ける。** read 系の `assignee` と同じ写し方をする（下記）——**エージェントはアクターの ULID を知らない**ため、`me` を通さないと担当を付ける経路が実質無い。ULID をそのまま渡すこともできる。

**`pb_post_note` は `in_reply_to` を受ける。** 返信先のコメントの ULID は `pb_list_comments` の `items[].id` で得る。参照先が同じチケットの生きたコメントかは REST が見る（`ApiDesign.md` 9.8）。

**`pb_update_note` は自分が書いたコメントだけを直す。** 「自分が書いたものか」は REST が行を読んで判定する（6.4.4 の表）——エージェントの身元はエージェント自身のアクターで、所有者のコメントには届かない。`comment.edit_own` が要り、エージェントの既定スコープに入っている（6.5）。返信先は変えられない（9.8）。**削除の口は持たない**——人が読んだ後のコメントが消えると、経緯が追えなくなる。

**`pb_create_ticket` は時間重複チェックとアンカー（`no_overlap` / `start_pinned` / `due_pinned`）を受ける。** ただし **`pb_update_ticket` では開けない**——`ticket.self_edit` が受け付けない（9.5.2）。人が置く連鎖のずらしの縛りで、エージェントが後から外すと人の連鎖の結果が変わる。

**`pb_put_doc` は本文以外の属性（`title` / `slug` / `parent_path` / `sort_order` / `pack_mode`）も受ける。** 送った項目だけを変える。**本文（`body_md`）は省けるが、空文字は拒む**——全置換の欄なので、空で送ると憲章が消える。`slug` か `parent_path` を変えるとパスが変わり、応答の `path` が新しいパスになる。

**開けない引数がある。** **増やすときは本表を先に直す。**

| | 判定 |
|---|---|
| 見積2種・日付2種 | **開ける。** 数値と日付であって ULID ではない |
| `tag_ids` | **開ける。** `pb_list_tags` で**列挙できる** |
| `sprint_id` | **開けない。** **どの経路からも書けない**（`ApiDesign.md` 9.5.2 の `use_sprint_endpoint`）。所属を動かすのはスプリントの開始・終了だけである（9.12.1 / 9.12.2） |

**`actual_hours` も開けない。** `pb_submit_result` の `cost.wall_clock_min` と二重になり、**どちらが正本か決まらない**。

**`pb_list_sprints` を置く**（8.5.2）。チケットの `sprint_id` は書けないままだが、スプリントの一覧は 9.12 の口で読める。`pb_list_tasks` の `sprint` に渡す ULID を得るためと、PM の支援でスプリントの状況を読むためである。

#### `pb_update_ticket` — 起票したあと直す

**「作れるものは直せる。ただし `type` を除く」を線にした。** `pb_create_ticket` が受ける集合と揃えてあり、**起票時に選べる項目を直せないのは筋が通らない**——が、**種別の切り替えは人が行う**。タスクをエピックへ変えると、その行はバックログから消えてフィルタの選択肢になる（`GuiDesign.md` 5.4）ので、**記述を整えるつもりで盤面の見え方を変えてしまう。**

**塞いでいるのは REST 側である**（9.5.2 の `ticket.self_edit` が `type` を受け付けない）。**MCP 層で引数を落としているのではない**——8.1 の「MCP に独自の規則を置かない」を保つ。

**部分更新である**（送った項目だけ）。`PATCH`（9.5.2）と同じ形にした。**`pb_put_doc` が全置換なのは `If-Match` の都合**であり、本文も同じにする理由は無い。

**`If-Match` は MCP 層が内部で取る。** 9.5.2 は `If-Match` を必須とするが、`pb_get_task` は `version` を返すので**エージェントが渡すこともできる**——それでも内部で取るのは、`pb_put_doc` と同じ形に揃えるためと、**読んでから書くまでの間に人が直したときに競合を検出できる**ようにするためである。**競合（`409`）は `isError` のツール結果**として返し、モデルが読み直してやり直せるようにする。

**`execution_mode` / `readiness` / `readiness_note` / `scope` は引数に無い。** REST 側も `ticket.self_edit` では受け付けない（9.5.2）ので、**MCP 層で塞いでいるのではない**——8.1 の「MCP に独自の規則を置かない」を保つ。

#### `pb_put_dod` — 完了条件を整える

**いまある DoD に対する追加・編集・削除を、まとめて1回で受ける。** 9.9 は3本のエンドポイントに分かれているが、**DoD は「一覧をあるべき形にする」操作**であり、1件ずつ往復させると n 回の呼び出しになる。

**一覧の全置換にはしない。** 全置換だと送る側が全項目の ULID を持つ必要があり、**読んでから書くまでの間に他の人が足した項目を黙って消す。** 差分で受ければ、触っていない項目は残る。

**`is_satisfied` は引数に無い。** REST 側も `ticket.self_edit` では受け付けない（9.9）。**`pb_submit_result` が「盤面を動かさない」と決めた判断と正面からぶつかる**ためで、**完了の判定は人が行う。**

**応答は 9.9 の一覧をそのまま返す。** 何件足して何件消したかを MCP 層で組み立てない（8.1）。

**`pb_put_doc` は内部で2往復する。** 10.4 が `PATCH` に `If-Match` を必須とする一方、`pb_get_doc` は本文の Markdown しか返さないので（8.5 の表）**エージェントは `version` を持てない**。MCP 層が `GET` で読んで `If-Match` に載せる。**`409 conflict` は `isError` のツール結果**として返す——「他の人が更新したので読み直してやり直す」はモデルが判断できることであり、8.4 が定める「ツール呼び出しの結果」に当たる。

**これは MCP 層が独自のルールを持つことにはならない**（8.1）。楽観ロックの判定は REST 側のままで、MCP がしているのは**エージェントが渡せない値を、同じ REST から取ってくる**ことだけである。

**`pb_put_doc` は本文を全置換する。** 10.4 の `PATCH` がそうであり、章だけを差し替える口は無い。`?section=` は読む側（10.3）にしかない。**エージェントは `pb_get_doc` で全文を読み、直した全文を渡す。**

**書いた内容を応答で返さない**。起票・更新・文書・コメントの4ツールは、REST の応答から要点だけを返す。
**本文は送った本人の手元にある**ので、そのまま返すと同じ文をもう一度運ぶ。

| ツール | 残す項目 | 使いみち |
|---|---|---|
| `pb_create_ticket` | `id` / `seq` / `status` / `version` / `parent_seq` | `seq` を続けて `parent_seq` や `pb_transition_task` に使う |
| `pb_update_ticket` | `seq` / `status` / `version` / `updated_at` | 直ったこと（版が進んだこと）を確かめる |
| `pb_create_doc` | `path` / `version` / `updated_at` | 続けて `pb_put_doc` で直すときのパスを得る |
| `pb_put_doc` | `path` / `version` / `updated_at` | 10.3 の応答は**本文の全文**を持つ。版は `pb_get_context` の `charter_versions`（8.5.5）に使える |
| `pb_post_note` | `id` / `kind` / `created_at` | 書けたことを確かめる |

- **本文が要るなら読み直す**（`pb_get_task` / `pb_get_doc`）。ツールの説明文にもそう書く
- **失敗（403 / 409 / 422）は今までどおり本文ごと返す。** 理由の文と `details[]` が次の一手を決める
- **`pb_put_dod` と `pb_add_reference` は揃えない。** 前者の一覧は、足した項目の `id` を次の `update` / `delete` に渡すための材料であり、後者の1件は短く、送った本文が長くなる欄を持たない
- **REST の応答（9.3 / 9.5.2 / 9.8 / 10.4）は変えない。** 画面が使っている

**要点を選ぶことは、8.1 の「整形の規則を MCP 層に置かない」に反しない。** 8.1 の表は「応答の整形、トークン予算」を MCP の持ち物としており、
項目の選別は `pb_list_tasks` の軽量化（8.5.2）でも行っている。選別は規則ではなく形の変換なので、同じ規則が2か所に生まれることにはならない。
なお `PATCH .../docs` の応答は `revision_no` を持たない（10.3 の形）ので、「リビジョン番号」の代わりに `version` を返す。

**冪等キー（`idempotency_key`）は受けない**（`Requirements.md` 10.3.4。再検討の条件は 8.6）。

#### `pb_add_reference` — 作業の跡を積む

**表を新設していない。** `ticket_reference`（`DbDesign.md` 6.12）が 0016 から `repository` / `branch` / `commit_sha` を持ち、**6.12 自身が「`kind='code'` の書き手はエージェント」「作業の経過として追記されて積み上がる」と定めていた**。REST も 9.10.2 として実装済みで、**欠けていたのは MCP の口と権限だけだった。**

**`kind` の既定は `code` である。** 省略できるのは、このツールを呼ぶ動機がほぼ `code` だからで、**`doc` も渡せる**——塞ぐと 8.1 の「MCP 層に独自の規則を置かない」に反する。**既定を MCP 層に置くことは、本節に書いてある限り隠れた規則にならない。**

**必須は `seq` だけにしてある。** `repository`（`code` のとき）と `url`（`doc` のとき）の出し分けは 9.10.2 の検証がそのまま返す。**スキーマ側で条件付き必須を組むと、判定が REST と MCP の2か所に分かれる。**

**`sort_order` は開けない。** 9.10.2 が省略時に末尾（現在の最大値 + 10）へ置き、6.12 が「並びは `sort_order` ではなく `created_at` が実質の軸」と述べている。**積む順がそのまま並びになるので、エージェントが決める値が無い。**

**削除の口は作らない。** 6.12 が「画面が持つのは**表示と削除**だけで、誤って積まれた行を人が始末できるようにする」と定めている。積み間違いを人が消せる形を保つほうが、エージェントが自分の跡を消せることより価値がある。

#### `pb_update_reference` — 積んだ跡を直す

**rebase や amend でコミット ID が変わると、積んだ跡が実物を指さなくなる。** 消して積み直す口はエージェントに無いので、**直す口だけを開ける**。叩くのは 9.10.2 の `PATCH` で、REST は変えていない。`id` は `pb_get_task` の `references[].id` から取る。

**直せる欄は `repository` / `branch` / `commit_sha` の3つに絞る。** 9.10.2 は更新を変更履歴（`activity`）に旧値と新値の要約で残すが、`code` の要約はこの3欄でできており、**`url` / `label` / `note` だけを変えた更新は履歴に残らない。** 3欄に絞れば、**エージェントの修正は必ず後から辿れる**（誰がいつ何から何へ直したか）。

**渡した欄だけを送る。** 空文字は 9.10.2 が「空にする」と読む（`repository` は空にできず 422）。**どの欄も渡さない呼び出しは MCP 層で弾く**——送っても何も変わらず、呼んだ側は直したつもりになる。`kind='doc'` の行に送ったときの扱いを含め、ほかの判定は REST に任せる。

**読む口も作らない。** `pb_get_task` の応答（9.5.1）が `references` を実数で含むため、**既に読めている**。

### 8.5.3 遷移系

| ツール | 引数 | 叩く REST | 応答 |
|---|---|---|---|
| `pb_list_transitions` | `seq` | `GET /projects/:key/tickets/:seq/transitions` | 9.7 の応答をそのまま |
| `pb_transition_task` | `seq`, `to`, `comment?` | `POST /projects/:key/tickets/:seq/transition` | **状態の要点だけ**（9.5.1 の応答から `seq` / `status` / `version` / `working_agent` / `updated_at` / `closed_at`） |

**`pb_list_transitions` を別のツールとして出す。** 9.7 は**遷移できない先も `allowed: false` と日本語の理由を付けて返す**ので、エージェントが盲目的に `pb_transition_task` を試して失敗を繰り返すのを防げる。9.6 の検証6（担当が所有者でない）もここに現れるため、**「なぜ進められないか」を1往復で知れる。**

**ただし着手（未着手→進行中）では、先に呼ばなくてよい**。着手のたびに同じ答え（`todo` カテゴリから
`in_progress` カテゴリへは `allowed: true`）を受け取っていた。**進められないときは、`pb_transition_task` の失敗の応答に
`pb_list_transitions` の `reason` と同じ文が返る**ので、失敗してから読んでも次の一手は変わらない（dev で確かめた）。

| 進められない理由 | `pb_transition_task` の応答 |
|---|---|
| 担当が所有者でない（9.6 の検証6） | `403 forbidden`「このチケットの担当者があなたの所有者ではないため、エージェントからは変更できません」 |
| 人しか通せない順路（`allowed_actor_kinds`） | `403 forbidden`「この状態への変更はエージェントからは行えません」 |
| 定義の無い遷移 | `409 invalid_transition`「未着手から完了へは直接進められません」 |
| ワークフローに無いキー | `422 validation_failed`、`details[].code = "unknown_status"` |

- **`to` には進行中にあたるキーを渡す。** 3つのテンプレートとも `in_progress` である（`DbDesign.md` 7.4）。キーが違えば
  `422 unknown_status` が返るので、そのときに `pb_list_transitions` で確かめる
- **着手以外の遷移（レビューへ・差し戻し・完了へ）は、今どおり先に呼ぶ。** 進める先がワークフローごとに分かれており、
  キーを知らないまま送ることになる
- **ツールの説明文と `/pb-implement` の手順4 にも、同じ条件を書く**（`Requirements.md` 10.8.6）

**`pb_get_task` の応答に畳まない。** 9.7 がエンドポイントを分けている理由がそのまま効く——遷移先は `PATCH` のたびに再計算が要り、詳細を読むだけの呼び出しにその計算を載せない。

**`to` はステータスキーである**（`in_progress` などの英字キー。表示名の「進行中」ではない）。`pb_get_project` の `workflow.statuses[]` と `pb_list_transitions` の `items[].key` がその語彙を返す。

**`comment` を開けている。** 9.6 が「同じトランザクションで `kind='progress'` のコメントを作る」と定めており、**遷移だけ通って経緯が残らない状態を作らない**ためである。`pb_post_note` を別に呼ばせると2往復になり、途中で落ちると遷移だけが残る。

**`done` への遷移は開けなくてよい。** 3つのワークフローテンプレートすべてで `done` は `is_agent_reachable = false` かつ遷移の `allowed_actor_kinds` が `["user"]` であり（`DbDesign.md` 7.4）、**DB とワークフローが拒む**（`Requirements.md` 10.8.6 の禁止事項）。MCP 層に `if` を置かない（8.1）。

**応答は状態の要点だけにし、チケットの本文を返さない**。
エージェントは着手前に `pb_get_task` で本文を読んでいるので、9.5.1 をそのまま返すと**遷移のたびに同じ本文をもう一度受け取る**。

- **残すのは、遷移の結果を確かめるのに要る6項目である。** `status`（どこへ進んだか）、`working_agent`（自分が記録されたか）、
  `version`（続けて書くときの `If-Match`）、`updated_at` / `closed_at`、`seq`
- **本文・完了条件・関連リンク（`body_md` / `dod` / `links` / `references` / `children` など）は落とす。** 要るなら `pb_get_task` を呼ぶ。
  ツールの説明文にもそう書く
- **失敗（403 / 409）は今までどおり本文ごと返す**（`failed`）。理由の文（`message`）が次の一手を決めるためである
- **REST（9.6）の応答は変えない。** 画面が使っている。MCP 層で項目を選ぶのは `pb_list_tasks` の軽量化（8.5.2）と同じ形で、
  8.1 の表が MCP の持ち物とする「応答の整形、トークン予算」に当たる

**遷移に成功すると `ticket.working_agent_id` が呼び出し元のエージェントになる**（`ApiDesign.md` 9.6）。**MCP 層は何もしない**——REST 側の副作用であり、人が画面から遷移したときと同じ経路を通る。

### 8.5.4 完了レポート系

| ツール | 引数 | 叩く REST | 応答 |
|---|---|---|---|
| `pb_submit_result` | `seq`, `status`, `artifacts?`, `dod_results?`, `findings?`, `failures?`, `proposed_subtasks?`, `knowledge_impact?`, `cost?` | `POST /projects/:key/tickets/:seq/reports` | 9.15 の応答をそのまま |

**引数を平らにする**（10.6.1 のレポートを1段のオブジェクトにしない）。理由は 8.5.1 と同じ——引数の名前が REST の
本体フィールドに一致していれば、エージェントは迷ったときに設計文書を引ける。`task_id` を
`seq` にするのも `pb_get_task` と同じ理由である（8.5.2）。

**`pb_submit_result` は状態を進めない**。26b で遷移が
`pb_transition_task` として独立したので、**完了レポートの提出と状態遷移を1つのツールに
混ぜない**。**チケットもクローズしない**——`done` は `is_agent_reachable = false` かつ
`allowed_actor_kinds = ["user"]` で、DB とワークフローが拒む（`DbDesign.md` 7.4）。
`Requirements.md` 10.8.6 の禁止事項が、MCP 層の `if` ではなくワークフローで守られている
（8.1）。

**コミット ID は `artifacts` に入れず、`pb_add_reference` で積む**（`ApiDesign.md` 9.15）。`artifacts` の説明文にもそう書いてある——**エージェントが読むのは設計文書ではなくツールの説明文**なので、置き場の案内は説明文に置かないと届かない。

**応答の `unsatisfied_dod` が、エージェントの次の一手を決める。** サーバはチケットの完了条件を
数え上げ、**レポートの `dod_results` に `passed: true` として現れなかった項目**を返す
（9.15）。`/pb-implement` の手順7 が「未充足の完了条件が返されたら修正して再提出する」と
定めており（`Requirements.md` 10.8.6）、その判断材料がこれである。

**完了条件のチェック（`dod_item.is_satisfied`）は動かない。** いま API が開けている DoD の型は
`manual` だけで、その定義は「人間がチェックを入れる」である（`Requirements.md` 10.5.2）。
**エージェントが立てると型の定義に反する**ので、盤面は人が動かす（9.15）。

**提出は完了レポートのコメントを1件作る**（`kind='progress'`）。**人がレポートを読む面が
コメント欄である**——チケット詳細のコメント欄は遷移・作業中のノート・人の議論が時系列に
並ぶ場所で、**完了の報告もそこに並ぶのが読む順序として自然である**。**整形は REST 層が行う**（8.1。MCP 層に置くと同じ規則が2か所に生まれる）。

**`proposed_subtasks` はレポートに残るだけで、チケットにならない。** 承認キュー（`proposal`）は
構想であり、人が読んで要ると判断すれば `pb_create_ticket`（26a）を呼ばせれば済む。
**承認なしに盤面が増える経路を作らない。**

### 8.5.2 read 系

**応答は REST の JSON をそのまま `content[0].text` に載せる**（`pb_get_doc` の本文だけは Markdown 生）。整形の規則を MCP 層に置くと、同じ規則が REST と2か所に生まれる（8.1）。フィールド名が `ApiDesign.md` と一致していれば、エージェントは迷ったときに設計文書を引ける。

| ツール | 引数 | 叩く REST | 応答 |
|---|---|---|---|
| `pb_get_project` | `workflow_version?` | `GET /projects/:key` | 5.4 の応答をそのまま |
| `pb_list_docs` | — | `GET /projects/:key/docs?outline=1` | 10.2 の応答をそのまま（**目次と見出しだけ。本文は含まない**） |
| `pb_get_doc` | `path`, `section?` | `GET /projects/:key/docs/*path` | **本文の Markdown**。`section` を指定すればその章だけ |
| `pb_get_task` | `seq` | `GET /projects/:key/tickets/:seq` | 9.5.1 の応答をそのまま |
| `pb_list_tasks` | **`ApiDesign.md` 9.2.1 の絞り込みのうち `view` 以外すべて**（下記）、`page?`, `per_page?` | `GET /projects/:key/tickets` | **軽量な部分集合**（下記） |
| `pb_list_comments` | `seq`, `kind?`, `page?`, `per_page?`, `order?` | `GET /projects/:key/tickets/:seq/comments` | 9.8 の応答をそのまま（**本文を含む**） |
| `pb_list_activity` | `seq?`, `action?`, `page?`, `per_page?` | `GET /projects/:key/activity`（`seq` は `entity=ticket:<seq>` に写す） | 9.13.2 の応答をそのまま |
| `pb_list_sprints` | — | `GET /projects/:key/sprints` | 9.12 の一覧をそのまま |
| `pb_get_delegation_summary` | `seq`, `from?`, `to?`（時差を含む ISO8601） | `GET /projects/:key/tickets/:seq/summary` | 委任の進捗（計画の版・指標・予算・要約）をそのまま。**委任の根でなければ 422** |

**`pb_get_project(workflow_version=N)` は配置手順の版を5.4へ渡す**（pb-166）。1以上の32bit整数。応答の `workflow_version` は現在の配布版で、クライアントの版が小さいときだけ `warning` が付く。省略時は追加項目を返さず従来の形を保つ。新しい版を送っても古い扱いにはしない。警告は処理を止めず、配置ファイルの再取得を人へ促す。**版を送らない旧手順は未判定であり、参画手順を一度再取得するまで自動検出できない。** 送られなかった版を推測して古い扱いにはしない。

**予定は日付でも受ける**（pb-217）。REST は `start_at` / `due_at`（エポックミリ秒・半開区間）＋ `all_day` だけを受ける（`ApiDesign.md` 9.3.1）が、
エージェントに「締切日の翌日の0時」を計算させると誤る。**MCP 層がプロジェクトの基準タイムゾーンを引いて変換する**——`due_date`
（締切日を含む）は翌日の0時の `due_at` になり、`all_day = true` を添える。時刻付きの `start_at` / `due_at` を渡したときは
`all_day = false` で送る。日付と時刻付きを同じ呼び出しで混ぜると `-32602`。**読み出し（`pb_get_task` / `pb_list_tasks`）は、
終日のチケットに `start_date` / `due_date`（締切日を含む日付）を添える**——`due_at` だけを見ると締切が1日後に読める。

**`pb_get_task` の引数は `seq` である**（`Requirements.md` 10.3.2 は `id` と書いていた）。9.1 が「URL とチケット番号を一致させる」と定めており、人が画面で見る番号も `/pb-implement <id>` に渡す値も `seq` である。`id`（ULID）を名乗ると、ULID を渡す呼び出しが必ず出る。

**`pb_list_tasks` の絞り込みは 9.2.1 のうち `view` 以外すべてである**（pb-375）。`status` / `status_category` / `type` / `assignee` / `priority` / `tag` / `sprint` / `open` / `retired` / `staged` / `due_within` / `overdue` / `planned_from` / `planned_to` / `stale` / `parent` / `q` / `search_mode` / `seq_from` / `seq_to` / `started_since` / `started_before` / `closed_since` / `closed_before` / `sort` / `order`。**`view` だけは画面のための条件**で開けない（9.2.6 / 9.2.7）。**`pb_get_planning_data` も同じ絞り込みを受け**（8.5.7）、定義は MCP 層の1か所で共有する。**日時の6つは時差を含む ISO8601 で受け、エポックミリ秒へ直して REST へ渡す**——REST はエポックしか受けない（`ApiDesign.md` 2.2）。`staged` と `overdue` は REST が `true` しか受けないので、`false` は指定なしとして扱う。

**`q` は9.2.1の既存のキーワード検索へそのまま渡す**（pb-169）。日本語を含むタイトル・本文・コメントから探せる。検索の規則・200文字上限はRESTに委ね、MCPでは語の分割や照合を重複実装しない。省略・空文字なら従来の一覧である。番号が分からないチケットを探す口として採用する。専用の検索ツールは、一覧と異なる成果（検索根拠や要約など）が必要になったときに再検討する。

**`pb_list_tasks` は軽量にする**（`Requirements.md` 10.3.2 の「チケット一覧（軽量）」）。9.2.2 の応答から次の11項目だけを残す。

```
seq / type / title / status / priority / assignee / working_agent
  / parent_seq / staged_at / due_at（終日なら due_date も） / updated_at
```

**`working_agent` を返す。** 排他が無いため（`ApiDesign.md` 9.6 は上書きを許す）、**同じ所有者の別のエージェントが既に触ったチケットを、それと知らずにもう一度進めることが起こりうる。** `/pb-onboard` の `pb_list_tasks(assignee=me)` で見えていれば、モデルが気づける。

落とすのは `id`（`seq` で足りる）、`sort_key`（画面の並べ替え用）、`tags` `sprint` `has_children` `reporter`、見積3種、`start_at` `closed_at` `version` `created_at` である。**ボードの状況把握に要らない項目を、一覧の件数ぶん掛け算しない。** 1件の詳細が要るときは `pb_get_task` が全項目を返す。

**`staged` は `true` のときだけ `staged=true` を送る**（`ApiDesign.md` 9.2.1「オンステージで絞る」）。オンステージの行とその配下が返る。**`false` は指定なしと同じに扱う**——REST は `true` しか受けない（`overdue` と同じ）ので、そのまま送ると `422` になる。「オンステージのチケットに着手して」と頼まれたときに、未完了の全件を取らずに済ませるための条件である。

**`pb_list_activity` はプロジェクト全体の「最近の動き」を読む口である**（pb-375）。`pb_wait` がチケット1件の**これから先**の変化を待つのに対し、こちらは**過去へ遡って**読む。`seq` を渡せばそのチケットの履歴になる。`entity` の書式（`ticket:31`）は MCP 層が組む。

**`pb_get_delegation_summary` は委任の根の進捗を読む**（pb-375）。`Delegation.md` の定期報告と同じ材料で、`from` を省くと前回の定期報告の時点から今まで。

**`pb_list_comments` は本文を含めて返す**（pb-259）。`pb_list_tasks` と逆向きの判断に見えるが、動機が違う——
こちらは**過去に書かれたコメント（引き継ぎノート・決定事項・注意点）を読む口**であり、本文を落とすと
用を成さない。`pb_post_note`（書く口）・`pb_wait`（これから先の変化を待つ口）と並ぶ3つ目の口で、
「過去を読む」が抜けていたための追加である。`kind` フィルタ（`ApiDesign.md` 9.8）で
`decision` / `caveat` だけを拾える。`page` / `per_page` / `order` は 9.8 のページングをそのまま開ける。

**`assignee` に `me` を渡したときは、エージェントの所有者を指す。** エージェントのアクターに担当は付かない（担当は人が持つ）ため、`me` を文字どおり解釈すると `/pb-onboard` の「自分の担当を知る」が必ず0件になる。**6.5 の委譲が「権限の根拠は所有者」と定めているのと同じ理由で、担当の視点も所有者に置く**。引数の値を書き換えるだけなので、MCP 層が独自のルールを持つことにはならない（8.1）。人のトークン（`token_type='api'`）で叩いたときは、従来どおりその人自身を指す。

### 8.5.5 コンテキストパック

| ツール | 引数 | 叩く REST | 応答 |
|---|---|---|---|
| `pb_get_context` | `seq`, `charter_versions?` | `GET /projects/:key/tickets/:seq` ＋ `GET /projects/:key/docs?outline=1` ＋ 文書ごとに `GET /projects/:key/docs/*path`（判断の記録と、渡された版と一致した文書を除く） | **Markdown 1枚** |

**引数は `seq` である。** 理由は 8.5.2 の `pb_get_task` と同じで、人が画面で見る番号も
`/pb-implement <id>` に渡す値も `seq` である。

#### REST に専用のエンドポイントを作らない

**合成は MCP 層で行う。** 8.1 の表が**両方向から**この置き場を指している——MCP が持つものは
「**応答の整形、トークン予算**」であり、REST が**持たない**ものは「**エージェント向けの
言い換え**」である。コンテキストパックはその3つそのものである。

**必要権限が2つ（`ticket.view` `doc.view`）であることも、内側で2種類の REST を叩く形と
一致する**（8.2）。**`doc.view` が無い呼び出し元には、憲章の節（委任の指示書を含む）を「権限が無いので載せない」の
1行に置き換えて返す**（6.4.6）。文書の `403` でパック全体を失敗させると、チケットの前提まで読めなくなる。専用のエンドポイントを1本置くと、ルート定義に権限を AND で2段重ねる
ことになり、**どちらが何のための権限かがルート定義から読めなくなる**（6.4.4）。**読む画面が
無いまま公開 API が1本増える**ことでもある。

**代償は内部呼び出しの本数である**（チケット1 ＋ 目次1 ＋ 本文の数。判断の記録の本文は引かない）。同一プロセス内の
呼び出しなので、憲章が4文書のうちは測れる差にならない。**文書の数に比例する**ので、
8.6 の再検討条件（`history/` の移譲など）が来たときに、選定と一緒に見直す。

#### 応答は Markdown 1枚である

**read 系の他のツールと異なり、REST の JSON をそのまま載せない**（8.5.2）。**そこに写す元の
JSON が無い**——パックは複数の応答を組み直したものなので、「同じ規則が2か所に生まれる」
問題（8.1）が起きない。`pb_get_doc` が本文の Markdown を生で返しているのと同じ扱いである。

**読ませたいのは構造ではなく文である。** 10.4.1 が「押し付ける」と定めるものは、モデルが
読んで従う対象であって、モデルが解析して組み立て直す材料ではない。JSON にすると、キーと
引用符とエスケープに予算を使ったうえで、**モデルが同じ文章を頭の中で再構成する**ことになる。

#### 中身は5節。チケット本文と完了条件を入れない

```
# コンテキストパック — <key>-<seq>「<表題>」

## 1. スコープ境界と制約          ← 10.4.2 優先度1（ソース：チケット）
## 2. 実行の前提                  ← 同 優先度1（実行モード・Readiness）
## 3. 憲章                        ← 同 優先度2（文書がメモリの代わり）
## 4. 依存・関連するチケット      ← 同 優先度5
## 5. 足りないときの調べ方        ← 10.4.3 の 4

憲章の版：{"vision":2,"rules":7,…}  ← 次の呼び出しで charter_versions に渡す（下記）
```

**本文・完了条件・コメントを入れない。** 10.4.2 の優先度表が構成要素に挙げていないためであり、
**`/pb-implement` は手順1 で `pb_get_task` を先に呼んでいる**（`Requirements.md` 10.8.6）。
**同じ本文を2回運ぶと、押し付けたいものが薄まる。**

**スコープ境界が未設定のときは、空欄にせず文を出す**——「このチケットに境界は設定されて
いない。境界の外かもしれない変更が要ると判断したら、実装せず利用者に相談すること」。
境界を書くのは人であり（`ApiDesign.md` 9.5.2）、**多くのチケットは空のまま**で
あり、空欄を見たモデルが「制約が無い」と読むのは、境界が無いことより悪い。

**憲章は文書ごとの `pack_mode`（`full` / `outline` / `none`）に従って載せる。** `full` は全文、`outline` は目次と `pb_get_doc` での引き方、`none` は掲載しない。新規文書の初期値は `outline`。既存文書は 0042 の移行で、従来の掲載状態を引き継ぐ。文書の場所や名前で掲載方法を判定しない。

**親の設定は子孫の上限になる。** 親が `none` なら子孫も載らず、親が `outline` なら子孫の `full` も目次だけになる。親が `full` のときは子それぞれの設定に従う。掲載しないパスと目次だけのパスを応答に明示し、必要な文書は `pb_get_doc` で読む。目次は 10.2 の `?outline=1` から取り、目次掲載の文書は本文取得を省く。見出しが無い文書も本文を代わりに載せず、全文の引き方を示す。

**`charter_versions` が一致した文書は内容を省く。** ただし、子の実効掲載方法は親の変更でも変わるため、親を持つ文書には版一致による省略を適用しない。**自律実行の節を持つパックの価値観・世界観（`vision`）も、版が一致しても省かない**（`Delegation.md` 9.1）。

**埋め込むとき、本文の見出しを2段下げる。** パックは `#`（表題）→ `##`（節）→
`###`（文書）を使うので、文書の中の見出しは4段目から始まる。下げないと、本文が `##` で
始まる文書では `## 3. 憲章` の次に本文の `##` が並び、**後続の `## 4. 依存・関連するチケット` が
憲章の中にあるのか外にあるのかが読めなくなる。** 木の形が壊れると、モデルは「どこまでが押し付けか」を
取り違える。**本文そのものは書き換えず、`#` の数だけを変える**（上限の6段で止め、
コードブロックの中は触らない）。

**依存・関連は 9.5.1 の `parent` / `children` / `links` から作る。** 相手の `status` を
含んだ形で返ってくるので、**追加の往復が要らない**（10.4.2 優先度5 の「前提タスクの成果物、
影響範囲」に当たるのがこれである）。

**5節目に深掘りの入口を書く**（`pb_get_doc` / `pb_list_transitions` / `pb_get_task`）。
10.4.3 の 4 が「切り詰めた事実と、深掘り用のクエリ例を応答に明記する」と定めており、
**掲載しない文書や目次だけの文書を読む入口も出す**——パックに無いものを探す手段が
書かれていないと、モデルは推測で埋める。**2件目以降は1行に畳む**（下の「2件目以降は定型文を畳む」）。

#### 読んだ憲章の版を受け、変わっていない文書を省く

**1セッションで複数のチケットを消化すると、同じ憲章の全文をチケットの数だけ受け取る。**
10件を消化すれば、数千字の憲章を9回余分に運ぶ。`/pb-onboard` が `pb_get_doc` で同じ全文を先に読むので、
参画直後の1件目からもう二重になっていた。

**`charter_versions` は任意で、文書のパスから版への対応である**（`{"vision":2,"rules":7,"learnings":2,"decisions":5}`）。
版は文書の `version`（10.2 / 10.3）である。

| 場面 | 振る舞い |
|---|---|
| 渡さない | **今までと同じ応答**（末尾に版の1行が増えるだけ）。既存の手順は壊れない |
| 版が一致した文書 | **本文（判断の記録は目次）を載せず、「前回から変わっていない」と版を1行出す。** 10.3 も叩かない |
| 版が違う文書・渡されていない文書 | **今までどおり載せる。** 途中で誰かが規約を直しても、その文書だけは届く |
| 憲章に無いパス（参画情報・消えた文書） | 無視する |
| 値が整数として読めない | 引数の誤り（`-32602`）として返す |
| `doc.view` を持たない | **今までどおり憲章を丸ごと省き**、版の行も出さない |

- **パックの末尾に、載せた憲章の版を1行出す。** エージェントは次の呼び出しでそれをそのまま渡す。
  **1・2・4・5節は毎回出す**——チケットごとに違うため
- **比べるのは目次（10.2）の版、末尾に出すのは本文（10.3）の版である。** 目次を読んでから本文を
  読むまでの間に更新されても、載せた本文と出した版が食い違わない
- **省かれる向きには、一致したときしか倒れない。** 渡した値に誤りや漏れがあっても、起きるのは
  余分に全文が届くことだけである
- **省いたときは、節3の頭に「手元に本文が無ければ、`charter_versions` を渡さずに呼び直す」と書く。**
  クライアントは長い会話を要約し、本文が手元から消えることがある。**サーバはそれを知り得ない**
  ので、判断はエージェントに置き、戻り方を応答に書く。手順書（`Requirements.md` 10.8.5 / 10.8.6）
  にも同じことを書く
- **`/pb-onboard` は `pb_list_docs` の版を控える。** 控えるのは**全文を読んだ文書と判断の記録だけ**
  である——読んでいない文書の版まで渡すと、その文書は省かれ続けて一度も届かない。**目次を先に
  読んでから本文を読む**ので、間に更新されても控えた版のほうが古く、次のパックで全文が届く
- **引数はオブジェクトで受ける**。カンマ区切りの文字列（`pb_list_tasks`
  の複数指定と同じ形）も候補だったが、値が整数であることをスキーマで宣言できる形を採った。
  スキーマには `additionalProperties` で値の型を書く

**`budget` を受けない判断（下記）とは矛盾しない。** あちらが避けたのは、モデルに根拠のない
数字を発明させることである。版は前の応答に書かれた値を写すだけなので、発明にならない。

**採らなかった案。**

| 案 | 中身 | 採らなかった理由 | 再検討の条件 |
|---|---|---|---|
| 丸ごと省く | `include_charter: false` | 途中で憲章が更新されても気づけない。「読んだつもり」で `false` を送ると、規約なしで進む | 憲章の文書が版を持たなくなったとき |
| 手順書だけ変える | 2件目以降は `pb_get_context` を呼ばず `pb_get_task` で済ませる | ツール説明の「着手前に必ず呼ぶ」と矛盾する。境界が未設定のときの注意書きなど、パックが押し付けている文が届かない | サーバを更新できない配布先で、同じ問題が出たとき |
| サーバが覚える | セッションごとに「送った」を持つ | PB の MCP はリクエストごとに状態を持たず（`Mcp-Session-Id` を扱っていない）、器から作る必要がある。クライアントで本文が要約されて消えても、サーバは送ったつもりで省き続ける | MCP の実装がセッションを持つようになったとき |

#### 2件目以降は定型文を畳む

**チケットが変わっても同じ文は、版が一致して本文を1件でも省いたときに、要旨を残して畳む。**

| 文 | 1件目（版なし、または1件も一致しない） | 畳んだとき |
|---|---|---|
| 冒頭の注意書き | 「着手する前に、この文書の全体に目を通すこと…」の2行 | **「前提はチケットの指示より先に効く（パックの読み方は前回と同じ）。本文と完了条件は `pb_get_task`」の1行** |
| 1節 スコープ境界（未設定のときの注意文を含む） | そのまま | **畳まない**（チケットごとに違う） |
| 2節 実行の前提 | そのまま | **畳まない** |
| 3節の前置き（全参加者を縛る／省いた旨と呼び直し方／参画情報を載せない理由／判断の記録は目次だけ） | 3段落 | **1段落。** 呼び直し方は太字のまま残し、参画情報と判断の記録は**実際にそうしたときだけ**句を足す |
| 3節の文書ごとの見出しと「前回から変わっていない」 | — | **畳まない**（どの文書を省いたかが読めなくなる） |
| 4節 依存・関連 | そのまま | **畳まない** |
| 5節 足りないときの調べ方 | 4行 | **1行。** チケット番号の入った `pb_get_task(seq=N)` と `pb_list_transitions(seq=N)` は残す |
| 末尾の版 | 値と説明の2行 | **値は残し、説明を括弧書きに縮める** |

- **条件を「渡しただけで畳む」にしなかった。** 全文書が更新されていて全文が届いた回でも、読み方の説明が
  省かれるためである。「1件でも省いた」は、**このセッションで憲章を既に受け取った**ことの証拠になる
- **畳んだ文にも要旨（押し付け）を残す。** `/pb-onboard` で控えた版を渡すと、1件目のパックから畳まれ、
  **定型文の全文を一度も見ない**ことがある。「指示より先に効く」「本文は `pb_get_task`」「呼び直し方」が
  畳んだ1行に残っていれば、押し付けたいものは届く
- **節の見出し（`## 1.`〜`## 5.`）は畳んでも残す。** 木の形が変わらないので、`Testing.md` 7.6 の測り方
  （`## 3. 憲章` から `## 4.` までを取る）もそのまま使える

#### `budget` を受けない

憲章が全文で数千文字である以上、**予算が効く場面が無い。** `idempotency_key` について
下した判断（8.5.1）と同じ形で、**器を先に作らない**（8.6 に再検討の条件を書いた）。

**渡す側が居ないことも理由である。** `budget` を決めるのは MCP クライアントだが、**モデルが
概算トークン数を選ぶ根拠を持たない**——数字を1つ発明させることになる。切り詰めが要る規模に
なったら、**予算は呼び出し側の引数ではなくサーバ側の上限として置くほうが、値の根拠を
PB が持てる。**

#### `context_pack_log` に書かない

**`DbDesign.md` 8.2.5 の器は 0022 にあるが、書かない。**

**結び先が無いためである。** `agent_run` は `pb_submit_result` のときにしか作られない
（8.5.4、`DbDesign.md` 8.2.4）ので、パックを返す時点では **`agent_run_id` が必ず `NULL` に
なる。** `Requirements.md` 10.4.4 の効果計測は **`agent_report.status` との突き合わせ**が
本体であり、**結べない行を貯めても計測にならない。** 10.10.7 の監査（何を見せたか）だけなら
成り立つが、**そのために書き手を1つ置くと、結べる形へ変えるときに既存行の
扱いが要る。**

**再検討の条件は、run の開始を告げる口ができたときである**（`agent_run.status` の
`running` を立てる経路）。
そのとき `pb_get_context` は `agent_run_id` を受け取れるようになる。

#### `doc.view` を持たないときは憲章を落として続ける

| 欠けている権限 | 返し方 |
|---|---|
| `ticket.view` | **内側の 403 をそのまま `isError` のツール結果にする**（8.4）。チケットが読めなければパックは成り立たない |
| `doc.view` | **憲章の節を落とし、「権限が無いため憲章を省いた」と本文に書いて成功として返す** |

**後者を成功にするのは、これが切り詰めの一種だからである。** 10.4.3 の 4 が「切り詰めた事実を
応答に明記する」と定めており、**閲覧用に絞ったトークン**（`Requirements.md` 10.9.1 の系統B）
でも、スコープ境界と依存関係は受け取れたほうがよい。**403 で全体を落とすと、読めるはずの
ものまで届かない。**

**区分（6.4.8）で見えない文書は、黙って外す。** パックは目次の REST から載せる文書を決めるので、目次が返さない文書は載らず、「掲載しない文書」にも挙がらない。**文書の位置を決め打ちで読む箇所（価値観の全文・委任の指示書）は、`404` を「その文書が無い」と同じに扱う。** 隠したことを利用者へ知らせるのは、隠す操作をした画面の警告である（6.4.8）。

### 8.5.6 待ち受け

| ツール | 引数 | 叩く REST | 応答 |
|---|---|---|---|
| `pb_wait` | `seq`, `since?` | `GET /projects/:key/tickets/:seq`（在ることを確かめる）→ `GET /projects/:key/activity?entity=ticket:<seq>&per_page=20` を**3秒ごと** → 変化にコメントがあれば `GET /projects/:key/tickets/:seq/comments?order=desc&per_page=20` | `changed` / `cursor` / `changes[]` / `comments[]` / `waited_seconds` / `next`（変化が無ければ `changed:false` と `cursor` と `next`）。**委任の評価役が待ち受けたとき main が止まっていれば、待たずに `main_stopped: true` と止まる指示の `next` を返す**（`Delegation.md` 10.4） |

**状態の変化をエージェントに知らせる口である**（`Delegation.md` 10章）。MCP の通知は、確かめた4つのクライアントのどれでもモデルを起こさなかった（同 10.2）。
**評価エージェントが評価をコメントで書けば、待っている main の呼び出しが返る。** エージェント同士の会話も、同じチケットへのコメントと待ち受けで成り立つ。

- **変化は `activity`（`ApiDesign.md` 9.13.2）で見る。** コメント・遷移・本文の更新が1つの時系列に並び、`id`（ULID）の大小で新旧が決まる。
  **`cursor` は最後に見た行の `id`** で、`since` を省くと「いまから後」を待つ
- **MCP 層で既存の REST を間隔を置いて問い合わせる。** REST に新しい口を足さず、スキーマも変えない（8.1）。権限とプロジェクトのスコープは REST が判定するので、
  **プロジェクトの外を待つ経路は無い。** 3秒ごとの問い合わせは、REST のレート制限（1分600回）に対して1人1分20回である
- **1回の長さは PB が決める。** 呼び出しに `progressToken` があれば20秒ごとに進捗の通知を流して**4分**（Copilot が約5分で打ち切るため）、無ければ**50秒**（Claude Desktop が60秒で打ち切り、
  打ち切りのエラーが続くとモデルが待ち受けをやめるため）。**時間切れはエラーにしない**——`changed:false` と、次も同じ `cursor` で呼べという `next` を返す
- **コメントの本文を添える。** `activity` のコメントの行は本文の先頭40字の要約しか持たない（`ApiDesign.md` 9.8）ので、評価の全文を渡すために 9.8 の一覧を引く。
  1件4000字・5件まで（超えたら `truncated: true`）
- **無いチケットはすぐ失敗にする。** `activity` は存在しない `seq` に空の一覧を返すので、確かめずに待つと時間いっぱい待ってしまう
- **クライアントが切ったら、そこで止める**（新方式では HTTP の要求の文脈が取り消される）
- **/mcp の要求では、書き込みの期限を延ばす。** サーバ全体の `WriteTimeout` は60秒で、4分の待ち受けが途中で切られる。外さずに「待ち受けの最長＋1分」へ延ばす（止まったストリームをいつまでも抱えない）
- **途中の段（ミドルウェア）が応答の書き手を包むなら、`Unwrap` と `Flush` を持たせる。** 無いと SSE の進捗が応答の最後まで保留され、期限の変更も中まで届かない——
  実機で、進捗を流しているのに Claude Code が60秒で打ち切り、3回続けて評価を受け取れなかった（pb-158）。アクセスログの包みがこれだった

**委任の木全体を待つ形と「次の一手」は、委任の器（pb-246・pb-250）の後に足す。** いまは1件のチケットだけを待つ。

### 8.5.7 実績と計画

**Agent共通の作業実績は、PBの作業タイマーで記録する。** 開始・待機・再開・終了を
MCPまたはRESTから宣言し、PBの時刻を使って経過時間と明示された待機を除く作業時間を保存する。
作業時間には調査・編集・検証・ツール待ちを含み、純粋なモデル推論時間とは異なる。
実行基盤が計測した稼働時間があれば、取得元を添えて報告できる。計測漏れは不完全と表示する。
チケットの状態遷移とは独立し、作業開始で盤面の状態を変更しない。

**タイマーはチケットごとに1件ずつ、同時に開ける**（人もAgentも同じ）。同じAgentが複数のチケットを並行して
消化しても、チケットごとに時間を分けて測るためである——サブエージェントはmainのトークンで動くので、委任で
子を並行して消化すると同じAgentの記録が重なる。**同じチケットへ自分の開いた記録を2件重ねない**：開始元だけで
なく配分先も数え、開いた記録が既に配分しているチケットへの開始・配分は拒む（二重計上を防ぐ）。記録を分けるので、
合計の作業時間は壁時計の時間を超えうる（各記録の上限は経過時間のまま）。誰が消化したかは記録のnoteに書く。共通作業は開始時に複数チケットへの配分を指定し、
正の比率の合計を1とする。開始・各操作のrequest_idで再送を重複保存しない。
終了済み作業の訂正は人が理由を添えて行う。追加作業・再オープン後の作業は新しいタイマーを作る。
切断だけで終了時刻を推定しない。開いたタイマーは欠測として残り、人が終了・不完全を記録できる。
**閉じられないまま残った記録（浮き）は、PB が「不完全として終了」と同じ扱いで閉じる。** 浮きは、
配分先がすべて完了した記録と、実行者の最後の活動から設定 `work_stale_hours` を過ぎた記録である。
最後の活動は、エージェントならトークンの最終使用、人なら記録の最終変更で測る——サブエージェントは
mainのトークンで動くので、mainが動いている委任の記録は浮きにならない。終了時刻は推定せず、
最後の区間を数えずに欠測の印を付ける（推定ではなく、欠測として閉じる）。承認待ちで止まっていた記録は、保留も解いてから閉じる。閉じる口はアプリケーション設定の
「作業記録」タブ（`ApiDesign.md` 11.14、`GuiDesign.md` 5.12.3）と、起動時と24時間ごとに走る日次の処理で、
どちらも結果を監査ログ `work.sweep` に残す。`work_stale_hours` が0なら、時間での判定と日次の処理を止める。
**クライアントが人に承認を求めている間は、クライアントのフックが記録を止める**（`DbDesign.md` 6.34）。承認を求める
直前（`PermissionRequest`）に止め、次のツール実行の後か利用者の入力の後に再開する——承認が済んだこと自体を知らせる
イベントは、Claude Code にも Codex にも無い。止めていた間は待機で、内訳を承認待ちとして残す。エージェント自身は
承認待ちの間に動けないので、pauseを呼べない。**モデルの見積もりや、PB 側の無通信区間からの推定では除かない**——前者は
時計を持たず、後者は長く考えているだけの区間も削る。拒否された承認の後、次のツール実行までの区間は数えられない。

終了時に配分後の作業時間を合計しactual_hoursへ保存する。Pointは運営ノートの
「実績」節に置く `pb-effort-policy` のJSONブロックを正本とし、開始時に文書版とともに固定する。
対応式は変更量ベースのactual-v0である。コード・試験・文書・その他の変更行数、ファイル数、
ブランチ数、教訓数をチケット全体の累積入力として報告する。入力には取得元を付ける。
規模はコード＋試験×0.5＋文書×0.7＋その他×0.3、指標はlog2(1＋規模)＋
0.5log2(1＋ファイル数)＋0.5(ブランチ数−1)＋0.5教訓数。境界4.3/7/9.05/10.85/12.9/15.9未満で
1/2/3/5/8/13、それ以上で21。変更量0、設定不備、入力欠測、異なる契約の混在ではPointを未算出にする。
累積入力の最新の報告を使い、複数セッションの累積変更量やPointを足さない。

コンテキストは既読文書の省略時も計測手順・契約・未終了記録を案内する。規約に登録義務を置き、
状態遷移の応答も計測と運営ノートの章取得へ誘導する。必須契約を適用するAgentのレポートには、
自身の終了した配分済み記録、または時間/Point/両方の計測不能理由が必要である。
手入力・意図的な空欄は保護する。原データ不足を0で補わない。

終了済みチケットの計測明細は管理APIから確認・整理できる。実績属性は変更せず、集計済み累積入力と
参照・再送判定用の最小情報を保持する。共有記録は全配分先が終了済みの場合だけ整理する。
未終了記録は未知の最後の区間を加算せず、欠測として扱う。整理と再オープン・終了を排他し、
整理後の再計算は累積入力と新しい作業を一度ずつ集計する。明細を失った期間の訂正には制約がある。
保持期間と定期実行は設定が定まるまで有効にしない。並列作業の合計はPJの経過時間ではない。

**エージェントの実績は、提出された記録から集計する。** 時間・トークン・ターン数は自己申告であり、未提出の作業は集計に含まれない。欠測は0と区別する。再提出はすべてコストに含め、チケット数は重複を除く。モデルは提出・評価時点の値を使う。

集計と明細の取得は `pb_get_agent_usage` / `pb_list_agent_runs` が行う。明細には本文やコメントを載せず、期間・モデル・件数の情報を保つ。APIは `ApiDesign.md` 9.16、画面は `GuiDesign.md` の「エージェント実績」を参照する。

**見積りは、類似する完了チケットの実績を根拠にする。** 実装・文書について、変更する領域と広がりが近い事例を2〜3件選び、中ほどのポイントを基準に差を調整する。段は1・2・3・5・8・13・21。根拠の版、調整理由、確度を記録し、`pb_update_ticket` で `estimate_point` を保存する。根拠不足または13以上なら、分割や先行調査を提案する。判断や実機確認が主な仕事には、この方式のポイントを付けない。

事後試算は予測精度の証拠と区別する。着手前の見積りと同じ版の実績を段数で比較し、10〜15件で±1段に収まる割合を確かめる。時間・トークンへの換算は同じモデルと版の実測が揃った標本で行う。欠測、複数モデル、按分根拠の無い共同作業を混ぜない。

**依存・優先順・日程は別の情報として扱う。** 計画の材料は `pb_get_planning_data`、依存の操作は `pb_add_link` / `pb_update_link` / `pb_delete_link`、順序の操作は `pb_move_task`、日程の更新は `pb_update_ticket`、タイムラインの連鎖のずらしは `pb_reschedule_task` が担う。読み取りは `ticket.view`、依存・順序・段の更新は `ticket.plan.edit` または `ticket.edit` が必要である。判定はREST側で行う。計画の材料は既存のガント一覧から読み、本文を除く。絞り込みは `pb_list_tasks` と同じ（9.2.1 のうち `view` 以外すべて。8.5.2）で、日時は時差を含む ISO8601 で受けてエポックミリ秒へ直す。ページは持たない。上限5,000件と総件数を保持し、`truncated` で打切りを示す。終日予定には基準タイムゾーンの日付も添える。

**計画専用権限 `ticket.plan.edit` は、依存・順序・段・親を外すこと・開始と終了予定・時間重複チェックとアンカーの変更だけを許す。** `pb_administrator`・`project_owner`・`project_manager` に配り、エージェントには発行時に明示的に追加する。既定には含めない。実行モードや委任範囲の変更、チケットの作成・完了には使えない。既存の予定更新は `ticket.self_edit` でも行える。

`pb_move_task` は順序を変え、`staged` で段を、`unparent` で親を外す（ルートにする。REST の `parent_seq: null`）ことを同時に指定できる（`ApiDesign.md` 9.4）。順序の基準は移動先の親・段のチケットに限る。**オンステージへ上げると進行中のスプリントに入る**（`ApiDesign.md` 9.12.3）。**委任の範囲内のチケットは、エージェントが親を外せない**——承認された計画の範囲から黙って抜けるためで、委任の根だけは外してよい。担当・状態は変更しない。別の親の下へ移すのは `pb_update_ticket` の `parent_seq` である。依存の種類とずらしは `ApiDesign.md` 9.10.1、予定の半開区間は同9.3.1に従う。ずらしは `lag_days`（暦日）と `lag_seconds`（1日未満の秒。pb-336）の2つで、実効のずらしは暦日を足してから秒を足したものである。`pb_update_link` は渡したものだけを変える。SS・FF・SFは、チケットを1件ずつ実行する順序ではない。

**`pb_reschedule_task` は、タイムラインの連鎖のずらし（`ApiDesign.md` 9.17.2）を試算と確定に分けて開ける**（pb-314）。`dry_run` を必須とし、まず `true` で試算する。試算の応答には、確定でそのまま渡す `expect`（きっかけを含む各行の `seq` と `version`）を MCP が添える。確定（`false`）は `expect` を必須とし、MCP がきっかけの版を `If-Match` に、残りを REST の `expect` に振り分ける。試算の後に誰かが動かしていれば `409` を isError で返し、試算からやり直させる。解けない試算（`result: blocked`）には `expect` を添えない。アンカーなどの3つの印（`no_overlap` / `start_pinned` / `due_pinned`）は `pb_get_planning_data` が返す。印を書けるのは `ticket.plan.edit` を持つエージェントだけである（`pb_update_ticket`。`ApiDesign.md` 9.5.2）。

計画には対象、依存の理由、優先順、予定、稼働条件、見積り根拠を添える。稼働条件や実績が不足する場合は仮定と未推定を示し、確定予定へ反映しない。通常の計画は人が承認した差分を適用し、自律実行では承認済みの委任の範囲でmainが適用する（`Delegation.md` 5〜6章）。対象、依存の両端、順序の基準がすべて同じ範囲に含まれる必要がある。承認前・停止中・終了後・確認待ちには適用できない。ヒアリングは適用を止めない。

複数チケットの更新は単件操作の列であり、全体の原子性を保証しない。途中で拒否・競合が起きたら停止し、適用済みと未適用を記録して読み直す。他者の変更を巻き戻さない。人数を増やす試算では、同じ作業と依存を保ち、稼働条件と並列数の違いを示す。人数だけで所要時間を割らない。

## 8.6 まだ決めていないこと

- ~~**公式 Go SDK へ乗り換えるか**~~ **乗り換えた**（pb-258、2026-10-03）。挙げていた再検討の条件のうち2つが同時に起きた——**PB が話す面が増えた**（2026-07-28 の新方式と旧方式の両方、待ち受けツールの進捗の通知）と、**SDK が v1 に達した**（v1.8.0）。判断の材料とした行数も、自前で両方式を話すには +300〜400 行の見積りで、**仕様への追随のために膨らむ**ところだった。代償は依存（SDK と間接の6つ。ライセンスは Apache-2.0 / MIT / BSD）と、`tools/list` の並びを SDK に委ねたこと（8.4）。**再検討の条件は、SDK が PB の必要とする版の仕様に追随しなくなったとき**（例：次の版の仕様が出て半年経っても SDK が対応しない）
- **write 系の冪等キー（`idempotency_key`）を受けるか。** いまは受けない。**本当の冪等性には「キー → 結果」を持つ器が要り**、8.1 が「MCP に独自のビジネスルールを置かない」と定める以上、置き場は REST 層＝全クライアントに効く変更になる。write 系ツールは**再送が安全側に倒れる**——`pb_put_doc` は `If-Match` があるので古い版での再送が `409`、`pb_create_ticket` と `pb_post_note` の重複は画面で見えて人が消せる。**`pb_transition_task` の再送も安全側に倒れる**——2度目は「進行中 → 進行中」を要求することになり、`ck_workflow_transition_diff` により定義が存在しないため `409 invalid_transition` で弾かれる（`ApiDesign.md` 9.6 の検証2）。**次のいずれかが起きたら再検討する**
  - **リース（構想）を起こしたとき**（8.2）
  - **無人実行に踏み込んだとき**（自律実行。`Delegation.md`。**この条件は pb-132 で発火した**——扱いは同 14章の差分一覧）。人が同席していれば重複は目で拾えるが、同席しないなら拾えない
  - **判断の材料は「再送で何が二重になるか」を1つ言えるかである。** 言えないうちは器を作らない

- **ツール description の文面設計**（`Requirements.md` 10.13）。**実質的にこれがエージェントの行動を規定する**ため、プロンプトエンジニアリングの対象になる。**いまは日本語で書いている**——憲章・チケット・文書がすべて日本語であり、description が指示する語彙と、エージェントが読む対象の語彙を揃えるためである（英語より毎セッション数百トークン多く消費する）
- **コンテキストパックをさらに自動選定・切り詰めするか。** 現在は文書ごとの掲載方法を管理者が選び（8.5.5）、応答は Markdown 1枚で `budget` を受けない。掲載しない文書と目次だけの文書は応答に明示する。**全文掲載の文書が合計1万字を超えたら再検討する。** `make docs-size` は PB の文書を測らないので、追加・掲載方法の変更時に `pb_get_context` で測る（`Testing.md` 7.6）。
---

# 9. 画面設計

**正本は `GuiDesign.md`。** 本章は主な画面と必要権限の一覧に留める。

| 画面 | パス | 必要権限 |
|---|---|---|
| ログイン | `/login` | 不要 |
| プロジェクト一覧（ログイン後の初期画面） | `/projects` | `project.view` |
| プロジェクトダッシュボード | `/p/:key` | `project.view` |
| バックログ | `/p/:key/backlog` | `ticket.view` |
| チケット詳細 | `/p/:key/tickets/:seq` | `ticket.view` |
| プロジェクト設定（一般／メンバー／タグ／スプリント） | `/p/:key/settings` | `project.edit` |
| **プロジェクト文書（Docs）** | `/p/:key/docs` | **`doc.view`**（編集は `doc.edit`） |
| アカウント / 権限管理 | `/admin/users` | `user.manage` |
| 監査ログ | `/admin/audit` | `auditlog.view` |
| 自分の設定・トークン | `/me` `/me/tokens` | 本人 |

UI の基本構成として、**アプリ共通ヘッダを持たない**（ノートPCでの縦方向の可用領域を優先）。ナビゲーションはメインメニューペインに集約する。詳細は `GuiDesign.md` 2章。

---

# 10. 非機能・運用設計

DB に関する運用（バックアップ、ログ、データ量見積り）は `DbDesign.md` 9章に記載する。

## 10.1 アプリケーションログ

**構造化JSONを標準出力へ書く。** アプリはログの保存・ローテーション・転送に関与しない（12-factor）。収集はコンテナランタイムに委ねる。

| 項目 | 内容 |
|---|---|
| 出力先 | **標準出力**。`stderr` はロガー初期化前の致命的エラーと、CLI（`pb admin create` 等）の利用者向けメッセージにのみ使う |
| 形式 | `log/slog` の JSONHandler。`PB_LOG_FORMAT=text` で開発時のみ人間向けに切り替える |
| レベル | `PB_LOG_LEVEL`（`debug` / `info` / `warn` / `error`。既定 `info`） |
| `audit_log` との関係 | `request_id` で突き合わせる。**監査ログはDBに残す正式な記録**（`ApiDesign.md` 2.10）であり、アプリログは揮発してよい運用情報とする |

**標準出力に一本化する理由。** Kubernetes / CRI は `stdout` と `stderr` の双方を同じログストリームへ集約するため、どちらでも `kubectl logs` からは見える。それでも一本化するのは、①`stderr` は「異常」の含意を持ち、正常なアクセスログを流すと収集基盤（Fluent Bit / Loki 等）で誤って error 扱いする設定を誘発しやすい、②2ストリームに分けると行の到着順が保証されない、の2点による。

### アクセスログ

**1リクエストにつき1行**を、応答を返し終えた時点で出す。

```json
{"time":"2026-08-12T13:00:10Z","level":"INFO","msg":"request",
 "request_id":"01KZT21BZHZFY55771BQ88JVSE","method":"GET",
 "path":"/api/v1/projects","status":200,"duration_ms":12.3,
 "bytes":1234,"ip":"127.0.0.1"}
```

| 項目 | 方針 |
|---|---|
| `path` | **クエリ文字列は記録しない。** 検索語やメールアドレスがログに残るため |
| `ip` | `audit_log.ip` と同じ値。プロキシ経由の実IP解決は行わない |
| レベル | 5xx は `ERROR`、それ以外は `INFO` |
| クライアントの取り消し | **要求のコンテキストが取り消された（`context.Canceled`）ために 5xx になるものは、`status` を `499` にして `INFO` で出す。** ページを閉じた・遷移したなどで DB の読み出しが打ち切られただけで、サーバの不具合ではない。`499` は HTTP の規格に無く nginx の慣習に倣った値で、応答は相手に届かないので本文を書かない。**サーバ側の期限切れ（`context.DeadlineExceeded`）は不具合の可能性があるので対象外**とし、`500`・`ERROR` のまま出す |
| `/healthcheck` | **成功時のみ** `DEBUG` で出す。既定レベル（`info`）では出ない。probe が1日数千行のノイズになるため。**そのパスへの 4xx / 5xx は通常どおり出す**（メソッド違いや probe の設定誤りに気づけなくなるため） |
| エラーの詳細 | **別行**として出す。`request_id` で突き合わせる（下記） |

### エラーログ

`ApiDesign.md` 2.5 の形式で応答を返す際、**内部原因を持つものだけ**を別行で出す。応答本文には内部原因を含めない。

```json
{"time":"...","level":"ERROR","msg":"リクエスト処理に失敗した",
 "request_id":"01KZT21BZHZFY55771BQ88JVSE","code":"internal_error",
 "status":500,"method":"POST","path":"/api/v1/projects",
 "cause":"pool exhausted"}
```

アクセスログと分けるのは、**1行の意味を「1リクエストの結果」に保つ**ため。原因の有無で項目が増減する行にすると、収集基盤側のスキーマが安定しない。

**クライアントが取り消した要求は、この行を `INFO` で「クライアントが要求を取り消した」として出す**（`status` は `499`。上のアクセスログの表）。原因は残すが、`ERROR` の行には数えない。

## 10.2 ヘルスチェック

`GET /healthcheck`。認証不要・副作用なし・DB非依存の固定応答とする。定義は `ApiDesign.md` 2.11 が正本。

**liveness と readiness を分ける。** 提供するのは liveness（プロセスが応答するか）のみ。DB断はプロセス再起動では復旧しないため、liveness に含めると再起動ループを招く。

## 10.3 設定管理

**方針の正本は PB の憲章「判断の記録」の「設定の扱い」である**——
①**設定は WebGUI を第一の口とする** ②即時反映できるものは即時、再起動が要るものは
そう画面に出す ③**締め出されうるものは確認しないと元に戻す**。
**理由は運用の担い手であり、技術力を前提にしないことを設定機構にも通す。**
本節はその方針の下での**設計**——層の定義・優先順・画面の作り——を書く。

**設定は3層に分ける。層を決めるのは「その値がいつ必要か」と「複数のレプリカが一致していなければならないか」の2点である。**

| 層 | 既定の置き場 | 何を置くか | 画面 |
|---|---|---|---|
| **1. 起動前** | `PB_CONFIG_FILE` の YAML / 環境変数 / `<KEY>_FILE` | 接続文字列（`database_url`）、**第3層の暗号鍵（`secret_key`）** | **表示のみ** |
| **2. 実行時の共有設定** | DB の `app_setting`（`DbDesign.md` 6.14） | ログ形式・ログレベル・ヘルスチェックのバージョン表示・Cookie の `Secure`・作業記録を浮きとみなす時間・機能の有効／無効（自律実行） | 確認と変更 |
| **3. 共有される秘密** | DB（`secret_key` で暗号化） | TLS 証明書と秘密鍵（`DbDesign.md` 6.15） | 確認と変更 |

**「既定の置き場」と書いたのは、第2層もファイルや環境変数で与えられるからである。** 与えた時点でその設定は画面から変更できなくなり、「固定」として表示される（下記の優先順）。**逆に第1層を DB に置くことはできない**——接続文字列は DB の中にあり得ない。

### 第1層に残すのは、DB に到れないものだけである

**接続文字列は DB の中にあり得ない。** これは選択ではなく循環であり、手当ての余地が無い。

**待受（`bind`）は第2層に置く。** 接続文字列は**DB に到るために要る**ので原理的に第2層に置けないが、**待受は「起動の順序をそう決めている」だけ**である。サーバは DB へ繋いだあとに待受を張る。

**行が読めなくても起動する**（この節の方針どおり）。読めなければファイル・環境変数・既定値で待ち受ける。

**K8s では、この層に新しい仕組みを作る必要が無い。** ConfigMap と Secret が**すでに複数のコンテナ間で共有される**ため、第1層の値は全レプリカへ同じものが届く。**`pb.yaml` は ConfigMap として、秘密は Secret として配る**——後者はボリュームにマウントすれば `<KEY>_FILE` の形になり、環境変数として渡せば `${…}` で引ける。

**第1層を画面から編集させないのは、編集させても反映先が無いからである。**

| 書き戻し先 | なぜ無理か |
|---|---|
| **環境変数** | **プロセスは自分の環境変数を次回の起動に残せない。** 他のコンテナの環境変数にも触れない。K8s では ConfigMap 由来の環境変数は**コンテナ起動時にだけ注入される** |
| **ConfigMap のファイル** | **常に読み取り専用でマウントされる** |
| **コンテナ内のローカルファイル** | 書けるが **Pod ごとに分かれる**（`deploy/stg/pb.env` が端末ごとに分岐するのと同じ問題が Pod ごとに起きる） |

**この制約は PB 固有ではない。** 初回アクセスで設定画面を出して自分の設定ファイルを書き換える方式（Gitea・WordPress・Nextcloud）は**単一ノードの方式**であり、**当の OSS はどれも K8s ではこの画面を封じている**（Gitea の Helm chart は `INSTALL_LOCK` を常に真にする）。**PB でこの方式を採るなら、同じ封じ手を最初から持たせること。**

### 第2層を DB に置く理由は3つある

1. **複数のレプリカが一致する。** レプリカ N 台で同じ行を読むので、画面からの変更が全台に効く
2. **変更を `audit_log` に同一トランザクションで残せる。** 既存の監査の仕組み（`DbDesign.md` 6.8）にそのまま乗る。ファイルへの書き戻しでは残せない
3. **設定を1件足すのがスキーマ変更でなくなる。** キーと値の行なので、2件目以降の追加に DDL が要らない

### サーバが自分の設定ファイルを書き換える案は採らない

| 理由 | 内容 |
|---|---|
| **スケールアウトで成立しない** | レプリカ N 台で設定ファイルが N 個に分岐する。画面からの変更は、そのリクエストを受けた1台にしか効かない。**手当てが無い** |
| **読み取り専用ファイルシステムで動かない** | `readOnlyRootFilesystem: true` は堅牢なコンテナの既定である |
| **`_FILE` による秘密の分離が崩れる** | いま秘密は `/run/secrets` から**読むだけ**である（`DbDesign.md` 3.2）。書き換え案では、HTTP を捌くプロセスが接続文字列への書き込み権を持つ |

**再検討の条件は、PB を単一ノードのみで配布すると決めたとき**である。

### 設定ファイルは YAML の1枚で、キーは平らに並べる

**`PB_CONFIG_FILE` が指す YAML ファイルに、設定をキーと値で書く。**

```yaml
# pb.yaml — PB_CONFIG_FILE が指すファイル
log_level: info
log_format: json
health_show_version: false
cookie_secure: false
bind: 127.0.0.1:8080

# 秘密は書かない。環境変数を引く
database_url: ${PB_DATABASE_URL}
```

**キーは `app_setting.key` と同じ平らな名前空間である**（`PB_` 接頭辞を付けない）。**入れ子にしない**——DB の行・API の項目・レジストリのどれも平らな1つの名前空間で、ファイルだけを入れ子にすると**対応表を維持する仕事が生まれる**。構造が要る設定は `tls_cert_path` のようにキー名で表す。

**`${環境変数名}` と書くと、その環境変数を引く。** これは**秘密をこのファイルに書かないための口**である（`DbDesign.md` 3.2）。ファイルは Git やコンテナイメージに入りうるので、接続文字列やトークンを直接書ける形にしない。

| 書き方 | 解釈 |
|---|---|
| `log_level: info` | そのままの値 |
| `database_url: ${PB_DATABASE_URL}` | 環境変数 `PB_DATABASE_URL` の値 |
| `database_url: ${PB_DATABASE_URL}` で環境変数が未設定 | **起動を失敗させる。** 空文字へ倒さない——書いてあるのに効いていない状態を黙って作らないため |
| キーを書かない | 下の層へ落ちる（環境変数 → DB → 既定値） |

**書かれていないキーは固定しない。** ファイルが言及したキーだけを押さえる。これは下の罠を避けるためである。

**`$$` で `$` をそのまま書ける。** 補間を1文字も持たないと、`$` を含む値を書けなくなる。

### 優先順と、それが招く罠

**`<KEY>_FILE` ＞ `PB_CONFIG_FILE` の YAML ＞ 環境変数 `<KEY>` ＞ `app_setting` の行 ＞ 既定値。**

| 層 | 何が入るか | なぜこの順か |
|---|---|---|
| `<KEY>_FILE` | **秘密の1値ファイル**（`/run/secrets/…`） | **プラットフォームが配る秘密**である（compose の `secrets:`、K8s の Secret ボリューム）。リポジトリに入りうる設定ファイルに上書きされてはならない |
| `PB_CONFIG_FILE` の YAML | 運用者が意図して書いた設定 | **運用者の明示的な宣言**である。環境変数より強くてよい——引きたいときは `${…}` で引ける |
| 環境変数 `<KEY>` | 1件だけ差し替えたいとき | ファイルを編集せずに1件を上書きする口 |
| `app_setting` の行 | 画面から変えたもの | 上の3つが言及していないキーについて効く |
| 既定値 | レジストリが持つ | 正本は Go 側の1か所 |

**環境変数を DB より強くするのは、画面からの誤設定を DB を触らずに復旧できる口を残すためである。** `cookie_secure` を誤ると全員がログインできなくなり（6.2.1）、そのとき画面から直す手段も失われている。

**この順は罠を1つ作る。** `deploy/base/compose.yaml` が第2層の4件すべてを `environment:` で明示していると、**環境変数が常に勝つので画面から何も変えられない。** そこで**第2層の既定値を compose と `pb.env` から外す**。外した結果、既定値の正本は Go 側の設定レジストリ1か所になる。**同じ理由で、配布する `pb.yaml` の雛形にも第2層のキーを書かない**——書いた瞬間に画面が読み取り専用になる。

**設定をファイルや環境変数で与えることは禁じない。** 与えたものは「固定」として画面に出す（下記）。

### 値の出どころを画面に出す

**各設定について、実効値がどこから来たか（環境変数 / ファイル / DB / 既定値）を画面に出す。これは付け足しではなく仕組みの本体である。**

これがあることで、**1つの画面が単一ノードと K8s の両方を扱える**——単一ノードでは DB の行を編集でき、K8s では Secret と ConfigMap で固定された値が「固定」と表示される。出どころが見えないと、誤った `cookie_secure` が「設定の誤り」ではなく「ログインの不具合」として読まれる。

### 変更の反映

| 層 | 反映 |
|---|---|
| 第1層 | **再起動が要る。** 接続プールと待受は起動時に張る |
| 第2層 | **即時。** ログの2件とヘルスチェックの1件は次のリクエストから効く。`cookie_secure` は次に発行する Cookie から効き、既存のセッションは切れない |

### この仕組みに載る設定

| 項目 | いまどうなっているか |
|---|---|
| **公開エンドポイント** | **まだ設定として存在しない。** 配置ファイルと接続設定の生成は、リクエストの `Host` ヘッダから組み立てている（`ApiDesign.md` 5.7.1 / 4.5.8）。**着手の条件は「`Host` から導けなくなったとき」**——リバースプロキシの背後に置く、あるいは複数の参加者が別々のアドレスで同じインスタンスを見るようになったとき（`Requirements.md` 10.13） |
| アクセスを許可・拒否するアクセス元 | 無い。第2層に載る形になる |
| TLS | **証明書と秘密鍵は第3層**（6.6.1。DB に置き、`secret_key` で暗号化する）。スケールアウトでは全レプリカが同じ証明書を出す必要があり、更新が全台に届かなければならないため、pod ごとのファイル配布を採らない |

### 成熟途上の機能は、設定で有効にしたときだけ出す

**成熟途上の機能は第2層の bool で切り替え、既定は無効にする。** いま対象は自律実行（`delegation_enabled`。`Delegation.md` 1.3）の1件である。

| 状態 | 画面 | REST | MCP |
|---|---|---|---|
| 有効 | 入口を出す | 受け付ける | ツールを出す |
| 無効 | **入口を出さない**（`GET /me` の `features` で判定。`ApiDesign.md` 4.1） | **書き込みを `403 forbidden` で拒む**。読み取りは通す | **その機能のツールを `tools/list` に出さない** |

**画面で隠すだけにしない。** エージェントは画面を通らず MCP から呼ぶので、隠すだけでは無効にならない。
**使用中のものがあれば、無効化を拒む**（`ApiDesign.md` 11.2）——止まったまま見えない委任を作らない。
ファイルや環境変数で無効を与えたときは拒めないので、使用中のものは書き込みが止まり、有効に戻すと続きから動く。

### 締め出されうる設定は、確認しないと元に戻す

**設定を WebGUI で変えられるようにするほど、「変えたら画面へ戻れなくなる」設定が
増える。** **環境変数で上から押さえる**復旧経路は残すが、これは**利用者に端末と再起動の手段を
要求する**ので、第一の手当てにしない。

**ネットワーク機器の `commit confirmed` と同じ形を採る。**

```
① 設定を変える            → 「未確認」として記録し、期限（既定300秒）を置く
② 新しい設定で画面へ入る   → 「アクセスできました」を押す
③ 押されたら確定          → 未確認の記録を消す。以後は戻らない
③' 期限までに押されなければ → 元の値へ戻す
③'' 再起動した            → 期限を待たずに元の値へ戻す
```

**③'' が要るのは、締め出された人が最初に試すのが
再起動だからである。** そこで戻さないと、**その設定では起動に失敗する場合に永遠に
戻らない**——プロセスが上がらないのでタイマも動かず、何度再起動しても同じ
ところで落ちる（TLS を有効にしたまま暗号鍵の出どころが変わった場合がこれに当たる）。

**ネットワーク機器の `commit confirmed` も同じである。** 再起動すると未確定の
設定は失われ、保存済みの設定で上がる。

**代償は、確認前に別の理由で再起動すると変更が失われることである。** ただし
**確認していないのだから戻って正しい**——やり直せばよい。

#### 対象は「その変更で、その画面へ戻れなくなるか」で決める

| 設定 | 対象か | 理由 |
|---|---|---|
| `tls_enabled` | **対象** | http で入っていた人が https へ移れないと締め出される |
| `cookie_secure` | **対象** | http で有効にすると Cookie が送られず、**ログインが黙って失敗する** |
| `bind` | **対象** | ポートを誤ると画面へ到達できない。**第2層へ移し、張り替えも即時にした**ので同じ仕組みに乗る |
| ログ・ヘルスチェック | 対象外 | 誤っても画面から直せる |

**判定の基準を「重要かどうか」にしない。** 重要さは人によって違う。**「直す手段が
画面の向こうへ行くか」だけを見る。**

#### 待受の差し替えは実装した

**前提だったものが先に入った。** `tls_enabled` は**画面から変えた時点で待受が変わる**
ので、戻す操作もプロセス内で完結する。**プロセスは自分を確実に再起動できない**
（監視プロセスがある保証がない）ため、この仕組みが無いと「戻す」が成立しなかった。

**サーバごと作り直す形を採った**。

```
旧リスナを閉じる → 旧 Server を Shutdown（別スレッド）→ 新リスナを開く → 新 Server で待ち受ける
```

**`Shutdown` を同期で待たない。** 切り替えを指示するのは画面からのリクエストであり、
**その処理中に待つと自分自身を待つ**（処理中のリクエストの完了を `Shutdown` が待ち、
そのリクエストは `Shutdown` の完了を待つ）。

**棄却した案：素のリスナを1つ持ち続け、`tls.Server` で包むかをフラグで決める形。**
待受を閉じないので単純だが、**HTTP/2 が使えなくなる**——`http.Server` が HTTP/2 を
有効にするのは `ServeTLS` を通ったときだけである。**再検討の条件は、切り替え中に
接続が切れることが実際に問題になったとき。**

**同じアドレスなので、旧を閉じてからでないと新しく開けない。** 開けなかったときは
元の設定で開き直す。

#### 確認は新しい設定を通って届かなければ意味がない

**確認の口は「新しい設定で到達したこと」を確かめる。** `tls_enabled` なら
`r.TLS != nil` を見る——**平文で届いた確認を受け取ると、切り替えが失敗していても
確定してしまう。**

**前段にプロキシを置く構成では `r.TLS` が偽になる**（6.6.1 の `cookie_secure` と
同じ事情）。その構成では**この仕組みを無効にできる必要がある**。

#### 確定したら二度と戻さない

確定したあとで、ある時期に突然 HTTP に戻るようなことがあってはならない。
**確定は未確認の記録を消すことで表す**ので、消えたあとに戻す経路は存在しない。

#### 決めたこと

| 論点 | 決めたこと |
|---|---|
| 記録の置き場 | **DB に表を1つ持つ**（`pending_setting_change`。`DbDesign.md` 6.17） |
| 期限を数える主体 | **DB の `expires_at` が正本。** 起動時の点検とプロセス内のタイマが同じ行を見る |
| 複数の変更 | **1回の保存を1件として扱う。** 未確認が残っている間は次を `409` で断る |
| 既定の期限 | **300秒。設定にしない**（その設定自身を誤ると戻せない） |
| プロキシ配下 | **無効化の設定は足さない。** 確認の条件をキーごとに変える（`ApiDesign.md` 11.8） |

**プロセス内に持つ案は、締め出された人の行動で壊れる。** 画面へ入れなくなった人が
まず試すのは再起動であり、**そのとき記録が消えると未確認のまま確定してしまう。**
**戻り道を消すのが復旧の試み自身になる**という、最悪の形である。

**点検の間隔（10秒）も設定にしない。** 期限から最大10秒遅れて戻ることになる。

## 10.4 保守モード

**書庫の取り込み（`DbDesign.md` 9.1.1）のあいだ、PB は要求を受け付けない。** 取り込みは
表を落として作り直すので、**そのあいだに入った書き込みは、戻したデータと辻褄が合わない。**

### フラグはプロセスの中に持つ。DB に置かない

**取り込みは DB そのものを入れ替える。** フラグを `app_setting` に置くと、**落とす表の中に
入っている**ことになり、取り込みの途中でフラグ自身が消える。

**人が切り替える口を持たない。** 保守モードは取り込みの要求が自分で立てて自分で降ろすもので、
**設定ではない**（10.3 の「設定は WebGUI を第一の口とする」の対象外）。

**プロセスが落ちればフラグも消える。** 取り込みが途中で落ちると DB は中途半端なまま残るが、
**同じ書庫をもう一度取り込めば、表を落とすところからやり直す**ので回復できる
（`DbDesign.md` 9.1.1 の段取りが③から始まるため）。

### 応答は、人と機械で分ける

| 宛先 | 応答 |
|---|---|
| `/api` と `/mcp` | **`503`** と `ApiDesign.md` 2.5 のエラー形式（`code` は `maintenance`） |
| それ以外のパス（ブラウザ） | **`503`** と、**単一の静的な HTML**（「メンテナンス中」）。SPA を返さない |
| `/healthcheck` | **対象外。`200` のまま**（2.11） |
| 取り込みの口そのもの | **対象外。** これを止めると取り込みが自分を止めることになる |

**人には読める画面を、機械には読める形を返す**。**ステータスは
どちらも `503`** にする——ブラウザはステータスに関係なく本文を描くので画面は成立し、
**エージェントと監視は `200` を成功と読んでしまう。**

**SPA（`index.html`）を返さない。** SPA を返すと、画面は動き出してから API で失敗する。
**何が起きているかは、その API のエラーからしか読めない。** 保守モードのあいだは、
**Vue を積まない単一の HTML** を返す（`Design.md` 3.4 の SPA フォールバックの例外。`/healthcheck` と同じ扱い）。

**`Retry-After` は返さない。** 取り込みにかかる時間は書庫の大きさで決まり、**PB は見積もれない。**

### 複数のプロセスでは、1つしか止まらない

**フラグはプロセスの中にあるので、同じ DB へ繋ぐ別のプロセスは止まらない。** PB は
単一プロセス・少人数利用を前提としており（`DbDesign.md` 3.5）、**この限界は塞がない。**

**複数プロセスで動かしている環境では、取り込みの前に他のプロセスを止める。**
K8s のサンプルが `replicas: 1` のままなのは、initContainer で migrate を走らせるためだが
（`deploy/prod/k8s/app.yaml`）、**この制約もそこに乗る。**

## 10.5 今後扱うもの

- メトリクス（Prometheus 形式のエクスポート可否を含む）
- コンテナイメージのビルドと配布
- `Requirements.md` 8章の「KEDAでスケール0」構成の可否（PostgreSQL 常駐との兼ね合い）

---

# 11. 開発の進め方と実装順序

**本章の手順一覧にある Phase 1〜3 は、過去の手順を時期で分けた分類である。** 機能の区分ではなく、本書の他の章とほかの設計文書は Phase を使わない（実装済みでないものは「未実装」「構想」と書く）。手順番号はコミットやチケットから参照されるので、一覧は消さない。

## 11.0 ブランチ運用

```
main ← develop ← feature/*
```

| ブランチ | 役割 |
|---|---|
| `main` | リリース可能な状態のみ |
| `develop` | 統合先。ここから feature を切り、ここへ戻す |
| `feature/step-<2桁>-<スラッグ>` | 本章の手順1つ分の作業 |
| `feature/pb-<番号>-<スラッグ>` | 手順に属さない実装 |
| `fix/pb-<番号>-<スラッグ>` | 機能を変えない修正（不具合修正・hotfix）。**マイナーバージョンを上げない**（11.1） |
| `docs/pb-<番号>-<スラッグ>` | 設計文書のみの修正 |

**`<番号>` は PB のチケット番号（`ticket.seq`）である。** 作業はチケットから来るので、
**`git branch` を見るだけでどのチケットの作業か分かる**ようにする。
チケットに紐づかない作業では `pb-<番号>-` を省いてよい。

**接頭辞を残すことが要である。** **マイナーを上げるかビルドを上げるかが接頭辞で決まる**（11.1）ため、
接頭辞を落とすと `make bump-*` のどちらを打つかを git から判断できなくなる。
**チケット番号は接頭辞の後ろに置く**ことで両立する。

**`develop` に直接コミットしない。** 作業ごとに feature ブランチを切り、完了後に `--no-ff` で `develop` へマージする。`--no-ff` を使うのは、**作業の区切りをマージコミットとして履歴に残す**ためである。後から「どの作業でどこまで入ったか」を `git log --first-parent develop` で辿れる。

```bash
git switch develop && git pull
git switch -c feature/step-02-migrations
# 実装・検証
git commit -m "step 2: マイグレーション 0001〜0010 を追加"
git switch develop && git merge --no-ff feature/step-02-migrations
```

**マージ・push・ブランチ削除はエージェントに独断で行わせない**（PB の規約「人の承認が要ること」）。

## 11.1 バージョン番号とリリースタグ

リリースタグは **`vX1.X2.X3`** 形式とする（例：`v1.2.4`）。

| 桁 | 名称 | 意味 | 上がる条件 |
|---|---|---|---|
| X1 | メジャー | 機能のまとまり | **利用者が区切りを決めたときに上げる**（11.1 下記） |
| X2 | マイナー | メジャー内での機能実装数 | `feature/*` のマージ。**メジャーを上げたとき 0 に戻る** |
| X3 | ビルド | `develop` へのマージ回数 | **すべてのマージ**。リセットしない |

**`fix/*` と `docs/*` のマージではマイナーを上げず、ビルド番号だけを上げる。** リリース後の小さな修正は、マイナーを据え置いたままビルド番号の違いで識別する。逆に言えば、**マイナーが同じでビルドが異なる版は「同じ機能セットの別ビルド」を意味する**。

### 正本と検証

**`VERSION`（リポジトリ直下）が正本。** ビルド時は `-X main.version=$(VERSION)` で単一バイナリへ埋め込む（4.5）。

これとは別に、ビルド番号は git からも導出できる。

```bash
git rev-list --count --first-parent --merges develop
```

**マージコミットのみを数える**（`--merges`）。`--first-parent` だけで全コミットを数えると、`develop` 上で `VERSION` を更新するたびにビルド番号が動いてしまい、値が自分自身を追い越して収束しない。マージ回数で数えれば、`develop` への直接コミットがあってもビルド番号は動かない。

`make version-check` がこの実測値と `VERSION` を突き合わせる。ずれていれば失敗する。

### 更新の手順

**`VERSION` の更新は feature ブランチ側で行う。** `develop` へ直接コミットしないという原則（11.0）を保つため、マージの中に含める。

```bash
git switch -c feature/<スラッグ>
# 実装・検証

make bump-minor          # 機能追加のとき。fix/* と docs/* は make bump-build
git add -A && git commit -m "..."

git switch develop && git merge --no-ff feature/<スラッグ>
make version-check       # VERSION と git 実測が一致することを確認する
```

`bump-*` は **これからマージする前提**で、現在のマージ回数に 1 を足した値をビルド番号に書く。したがって feature ブランチ上で実行し、マージ後に `version-check` が通る状態にしておく。

| コマンド | 用途 | 例 |
|---|---|---|
| `make version` | 現在値と git 実測の表示 | |
| `make version-check` | 両者の一致を検証（マージ後に実行） | |
| `make bump-build` | `fix/*`・`docs/*` のマージ | `1.2.4` → `1.2.5` |
| `make bump-minor` | `feature/*` のマージ | `1.2.4` → `1.3.5` |
| `make bump-major` | メジャーを上げる。マイナーは 0 へ | `1.2.4` → `2.0.5` |
| `make release-tag` | `develop` 上で `v<VERSION>` の注釈付きタグを作る。**push は手動** | |

### 区切りを決めたらメジャーを上げる

**メジャーは、利用者が機能のまとまりの区切りを決めたときに上げる。** 区切りの後の最初のマージが `feature/*` なら、
そのブランチ上で `make bump-major` と `make bump-minor` を続けて実行する（例：`1.36.55` → `2.0.56` → `2.1.56`）。
**`bump-*` はどちらもビルド番号に「現在のマージ回数 + 1」を書く**ため、続けて実行してもビルド番号は二重に進まない。

**ただし `make bump-major bump-minor` と1回の呼び出しにまとめてはならない。** `VERSION` は
`VERSION := $(shell cat …)` で**パース時に一度だけ展開される**ので、まとめると `bump-minor` が
`bump-major` の書いた値ではなく元の値を読む。**`make` を2回に分けて叩く。**

最初のマージが `fix/*` や `docs/*` なら `make bump-major` と `make bump-build` になり、マイナーは 0 のままである。
**マイナーは「そのメジャー内での機能実装数」であり**、機能を足していないマージで 1 にはしない。

## Phase 1 — 認証とチケットの基礎（ローカル動作確認まで）

```
 1. deploy/base/compose.yaml と initdb（DBロール分離）  ← DbDesign 3.2, 3.4
 2. server/migrations/ 0001〜0010 の作成と適用       ← DbDesign 6, 7
 3. pb admin create による初期管理者作成            ← DbDesign 7.5
 4. 共通基盤：エラー形式、ページネーション、認証ミドルウェア、監査ログ
 5. POST /auth/login、/auth/logout、GET /me         ← ここでログインが通る
 6. 認可ミドルウェア（RequirePermission）
 7. client 雛形（Vite + Pinia + router + デザイントークン）と embed 疎通
7.5 開発用デモデータ（pb dev seed）と dev-reset / dev-info
      ← 権限の違う4アカウントが揃い、手順8の出し分けを検証できる
 8. ログイン画面・auth ストア・ルーターガード・メニュー出し分け
      ← ブラウザでログインでき、権限でメニューが変わる
 9. GET/POST /projects、check-key
10. プロジェクト一覧画面・新規作成モーダル
      ← ブラウザでプロジェクトを一覧・作成できる
11. GET/PATCH /projects/:key、archive、プロジェクト設定画面
      ← ブラウザでプロジェクトを編集・アーカイブできる
12. GET/POST /admin/users とユーザー管理画面（一覧・追加モーダル）
      ← ブラウザでユーザーを追加でき、初期パスワードが1回だけ出る
13. GET/PATCH/DELETE /admin/users/:id、password-reset、memberships
    とユーザー詳細・編集画面
      ← ブラウザでロール変更・無効化・パスワードリセットができる
14. GET /roles、GET /permissions とロールと権限タブ
      ← ブラウザで権限マトリクスが見える
15. /me 系 API と自分の設定・トークン管理画面
      ← ブラウザでパスワード変更・テーマ切替とCLIトークンの発行ができる
16. チケット一覧・作成API、タグAPI、スプリントAPI とバックログ画面
      ← ブラウザでチケットを一覧・作成・並べ替え・グループ化できる
17. チケット詳細・更新・削除・ステータス遷移API とチケット詳細画面（外部参照を含む）
      ← ブラウザでチケットを編集し、状態を進め、実装したコミットや仕様書を辿れる
18. コメント・DoD・関連リンクのAPI と詳細画面への組み込み
      ← ブラウザでコメントを投稿し、完了条件と関連チケットを管理できる
19. stats / activity API とプロジェクトダッシュボード
      ← ブラウザでプロジェクトの現況が見える
```

**完了した手順も一覧から消さない。** 本一覧は**手順番号の定義の正本**であり、コードのコメントが
手順番号（「手順5a」など）で実装の由来を示しているので、番号を引く先が要る。
手順16〜19 は a〜d に分けて実施した（16a〜16d、17a〜17c、18a/18b、19a/19b。11.2.1）。

### 11.1 API と画面を同じ手順で進める

**API と対応する画面は同じ手順で実装する。** API を積み上げてから画面に取りかかる進め方は採らない。理由は動機づけではなく**フィードバックの遅れ**にある。以下はブラウザを通さないと検証できず、curl では確認できない。

| 対象 | ブラウザでしか分からないこと |
|---|---|
| HttpOnly Cookie | 実際に保存され、次のリクエストで送られるか |
| CSRF 二重送信 | JS が `pb_csrf` を読めて送信できるか |
| Vite プロキシ（:5173 → :8080） | Cookie とプロキシの相性 |
| 実効権限のキャッシュ | ストアに載せた権限で画面が正しく出し分くか |
| `GET /me` の応答形状 | **フロントが必要とする情報に過不足がないか** |

特に最後の項目は、`GET /me` の唯一の消費者が Pinia の `auth` ストアであるため、**ルーターガードとメニュー出し分けを実際に書くまで過不足が判明しない**。API を先に積み上げると、判明した時点で後続の実装がすべて同じ前提の上に載っている。

### 11.2 1ステップ = ブラウザで確認できる単位

**手順の区切りは言語ではなく、「ブラウザで何ができるようになるか」で決める。** 上の一覧で各手順に付けた `←` の行が、その手順の完了条件である。API と対応する画面は同じ手順に入れる。

**言語（API か画面か）で区切らない。** 区切ると次の弊害がある。

| 弊害 | 具体 |
|---|---|
| API の手順が curl でしか検証できない | 11.1 が挙げたとおり、Cookie・CSRF・応答形状の過不足はブラウザを通さないと分からない |
| 応答の設計ミスが次の手順まで顕在化しない | 画面を書いて初めて「この項目が足りない」と気づく |
| 手順の完了が利用者に見えない | 「動くようになったもの」が増えないまま手順番号だけ進む |

**コンテキストの膨張は、手順の分割ではなくセッションの分割で扱う**（11.2.1）。

#### Phase 2 では尺度を1つ足す

**1ステップ = 利用者が実際に使える経路が1本増える単位。**

Phase 2 の成果物には**ブラウザに出ないものがある**——MCP のツール、コンテキストパック、
設定ファイルの生成物。「ブラウザで何ができるようになるか」だけを尺度にすると、
これらの手順に完了条件を書けない。

| 手順 | ブラウザで確認できるか | 何をもって完了とするか |
|---|---|---|
| 22 Docs 画面 | **できる** | 従来どおり |
| 25 MCP の read 系 | できない | **`/pb-onboard` が通しで走る** |
| 27 コンテキストパック | できない | **チケットを指定すると憲章の該当章が返る** |

**どちらの尺度も「利用者が実際にやることが1つ増える」を測っている。** 増えた先が
ブラウザかターミナルかの違いにすぎない。**`curl` で応答が返ることを完了条件にしない**
——エージェントが実際に使えるかは、クライアントを通さないと分からない。

#### 11.2.1 セッションを分けるとき

1つの手順が1セッションに収まらないときは、**a / b に分けてよい**。ただし次を守る。

- **分割は手順一覧で先に決めない。** 着手時に分量を見積もって判断する。設計文書に書いた見積もりは、書いた時点の推定であって実装直前の実測ではない
- **分けたら、a の完了時に検証・記録・コミットまで行って止まる。** そこまでやらないなら分けない。「a で作りかけ、b で仕上げる」は、a の時点で何が動くのかが誰にも分からなくなる
- **手順の完了（上の `←` 行）は b で満たす。** a は途中経過であり、単独では手順を完了させない

**分けること自体に手間がかかる（記録・検証・コミットが2回要る）ため、既定は「分けない」である。**

### 11.3 未実装画面はプレースホルダを置く

**遷移先が未実装・設計未確定の画面には、`GuiDesign.md` 6.5 のプレースホルダページを表示する。** 空白や 404 にしない。

- 実装済みの画面から遷移して動作確認できる
- **プレースホルダ自体が「この画面をどう作るか」を議論するときの参照点になる**。画面名・設計文書の章番号・予定内容が画面上に出ているため、それを見ながら会話できる
- 権限（`meta.permission`）は実画面と同じにする。プレースホルダのうちにルーターガードとメニュー出し分けを検証できる

プレースホルダの一覧は `GuiDesign.md` 3.2 にある。

## Phase 2 — 複数人とエージェントが同じプロジェクトを進められるようにする

**目的は「MCP サーバができること」ではない。** `Requirements.md` 10.0 のとおり、PB が価値を持つのは参加者が複数になってからである。Phase 2 は**その最小構成を通しで動かす**ところまでを担う。

```
20. PB 自身を管理するインスタンス（deploy/stg）          ← Design 4.4
      ← make dev-reset を実行しても stg のデータが残る
21. マイグレーション 0017（document / document_revision / doc 権限） ← DbDesign 8.1
      ← make migrate と make test-db が通る
22. 文書API と Docs 画面（目次・本文・編集・履歴）        ← ApiDesign 10, GuiDesign 5.10
      ← ブラウザで文書を作り、階層に置き、編集して履歴が残る
23. 文書テンプレートの複製（プロジェクト作成時）           ← DbDesign 8.1.2
      ← 新規プロジェクトに型の4文書が並ぶ
24. マイグレーション 0019（agent / task_lease）と
    エージェント登録・トークン発行                       ← DbDesign 8.2, Design 6.5
      ← 自分の設定でエージェントを登録し、参加プロジェクトを選び、
        トークンを1回だけ全文表示できる
      （登録は本人が行う。エージェントは所有者に紐づき、権限を所有者から
        導く＝委譲。24a=0019 と API、24b=画面）
25. MCP サーバと read 系ツール                          ← Design 8
      ← Claude Code から /pb-onboard が通しで走る
26. MCP の write 系ツール                               ← Design 8.2
      ← 議論の結果をチケットとして起票でき、指示で文書を更新でき、
        エージェントが自分の担当ぶんの状態を進められる
      （26a=起票・文書更新・ノート＋エージェントの削除、
        26b=状態遷移＋ticket.working_agent_id、
        26c=完了レポート＋マイグレーション 0022（agent_run / agent_report）。
        8.2 の表が内訳）
27. コンテキストパック（pb_get_context）                 ← Requirements 10.4
      ← チケットを指定すると憲章の該当章とスコープ境界が返る
28. セットアップ画面と設定ファイル生成                    ← Requirements 10.9
      ← 「リポジトリの初回接続」と「メンバーの参画」の2系統が出る
      （28a=系統A：配置ファイルの生成とプロジェクト設定の画面、
        28b=系統B：/me/agents の接続設定・export 行・接続確認
             ＝「MCP が使える状態になるまで」、
        28c=作業材料の取り方を PB の文書で指定する。
        **手順の完了は 28c で満たす**）
```

**手順20 を先頭に置く。** 以降の手順が「PB の開発を PB で管理する」を積み上げるので、**器が先に要る**。

### Phase 2 の完了条件

**受け入れは通しで測る。**

> **新しく clone した作業ディレクトリで `/pb-onboard` → `/pb-implement <id>` が通しで走り、
> チケットが1件消化される。これを Claude Code と VS Code のエージェントの両方で行う。**

両方で行うのは、**セッションどうしが記憶を共有しないため**である。**文脈を共有しない参加者が
同じプロジェクトを触るという構造は、開発者が1人でも成立する。** 内訳として測るのは4点。

| # | 測ること |
|---|---|
| 1 | 議論の結果を PB のチケットとして起票できる（`pb_create_ticket`） |
| 2 | 着手時にコンテキストパックが前提を押し付ける（`pb_get_context`） |
| 3 | 憲章を MCP 経由で読める（`pb_list_docs` / `pb_get_doc`） |
| 4 | clone からセッション開始まで、**PB の画面以外の口頭指示を要しない** |

**Phase 2 で検証されないことを明記しておく。** 意見の対立と合意形成、承認者が別人であることの
負荷、個人の学びが N 人へ広がるか——**いずれも参加者が1人では起きない**。`Requirements.md` 10.0.2 が
挙げた4つのうち、Phase 2 が実地に確かめられるのは「学びの置き場ができたこと」までである。

### Phase 3 で扱うもの

| 項目 | 理由 |
|---|---|
| `knowledge`（プロジェクトメモリ） | まず 8.1 の文書として運用し、押し付けたい粒度が実測で見えてから切り出す（`DbDesign.md` 8.3） |
| **`proposal` と承認キューUI** | 承認の対象になる `knowledge` と文書差分がそろってから作る。それまでは対象がサブタスク提案だけになり、画面を作る理由が薄い |
| DoD の machine 型、`context_pack_log` の書き手 | 人が同席する前提では、`pb_post_note` を既存の `comment.kind` に載せれば足りる（`Requirements.md` 10.3.2）。**`context_pack_log` は 0022 に器だけがある**（`DbDesign.md` 8.2.5） |

## Phase 3 — AI機能・分析と、知識の還流

```
29. Phase 3 のマイグレーション（DbDesign 8章の一覧）     ← DbDesign 8.3, 8.4
30. DoD の machine 型                                  ← DbDesign 6.11
      （context_pack_log の書き手もここで置く）
31. proposal と承認キューUI                            ← Requirements 10.6.3
32. プロジェクトメモリ（knowledge）とコンテキストパックへの供給 ← DbDesign 8.3
33. Readiness 判定、DoD ドラフト生成                    ← Requirements 10.5.1
34. コメント分類・重要度スコアリング
35. ベクトル検索、プロジェクトヒストリー
36. 進捗分析画面（消化状況・残存チケット・ベロシティ）    ← GuiDesign 10章
37. OIDC / SAML 連携                                   ← Design 6.2.3
38. カスタムロールの編集UI                              ← GuiDesign 5.6.3
```

---

## 付録A. 本書に関する未解決の検討事項

各領域固有の検討事項は、それぞれの設計書の末尾に記載している（`DbDesign.md` 10章、`ApiDesign.md` 12.2、`GuiDesign.md` 11章）。本書に残るのは以下。

- `Requirements.md` 8章の「KEDAでスケール0」を PostgreSQL 常駐構成でどう扱うか
- アプリケーションログと `audit_log` の使い分け（何を両方に書き、何を片方に留めるか）
- **`GET /roles?scope=project` の必要権限を再整理する。** 認証済みなら誰でも読める現行方式は暫定である（`project.edit` を要求する案と `role.view` を新設する案がある）。
- **HTTPサーバのタイムアウト値が実装（`serve.go`）にしかない。** 10章を扱うときに文書化する
- **DBを使うテストの作法を本書に書くか**。手順は `Development.md` 6.1 / 6.2 にあるが、設計として持つかは未判断
