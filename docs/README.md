# Project Backyard (PB) — 文書一覧

人間とAIエージェントが共同で使うプロジェクト管理ツール **Project Backyard** の文書群。

## 文書構成

```
design/            設計文書
  Requirements.md   要件・構想（何を作るか・なぜ作るか）
        │
        ▼
  Design.md         全体設計 ── システム構成・技術選定・認証認可・開発の進め方
        │
        ├── DbDesign.md    データベース設計   ← スキーマ・マイグレーション・DB実行環境
        ├── ApiDesign.md   REST API 設計     ← エンドポイント仕様（実装の現状は openapi.yaml）
        ├── GuiDesign.md   GUI 設計          ← 画面・遷移・配色
        └── Delegation.md  自律実行の設計    ← 委任・評価・確認待ち・引き継ぎ（各設計書にまたがる）

Development.md     開発環境ガイド ── 上記を実際に動かす手順（設計ではない）
Testing.md         試験の設計と完了の基準（何をどこまで検証したら終わりか）
E2eCoverage.md     e2e の現状表（画面×観点。Testing.md 6.3 の観点で測る）
Security.md        依存・コンテナ・秘密情報の検査と公開前の確認
Delegation-Guide.md 自律実行の使い方（PM が画面とエージェントで回す手順）

history/           開発の記録（いつ何を確定したか、何が問題だったか）
images/            README などに載せる画像
```

| 文書 | 内容 |
|---|---|
| [Requirements.md](design/Requirements.md) | 要件・構想。1〜9章がチケット管理ツールとしての仕様、**10章がAI駆動開発への拡張** |
| [Design.md](design/Design.md) | 全体設計。**6章（認証・認可）が本書の正本**。他領域は各設計書へ委譲 |
| [DbDesign.md](design/DbDesign.md) | DDL・マイグレーション・初期データ・DB の実行環境 |
| [ApiDesign.md](design/ApiDesign.md) | REST API（認証・プロジェクト・ユーザー管理・チケット・プロジェクト文書・設定） |
| [openapi.yaml](design/openapi.yaml) | 実装済みの API の現状 |
| [GuiDesign.md](design/GuiDesign.md) | 画面遷移・ワイヤーフレーム・モノクロマティック配色体系 |
| [Delegation.md](design/Delegation.md) | **自律実行（Delegated）。** 委任範囲・計画の版・評価エージェント・確認待ち・引き継ぎ。DB・API・画面にまたがる設計を1か所にまとめる |
| [Development.md](Development.md) | **開発環境の立ち上げ・デバッグ手順。** 設計ではなく、実装済みの範囲を動かす手順 |
| [Testing.md](Testing.md) | **試験の設計と完了の基準。** 層の使い分け・期待値の作り方・切り分け・あとしまつ |
| [E2eCoverage.md](E2eCoverage.md) | **e2e の現状表。** ルートごとに、10観点（`Testing.md` 6.3）のどこを spec が埋めているか |
| [Security.md](Security.md) | 既知脆弱性、ビルドコンテキスト、Git履歴・配布物の公開前確認 |
| [Delegation-Guide.md](Delegation-Guide.md) | **自律実行の使い方。** 準備・始め方・エージェントの呼び方・回っている間の対応・終え方。設計は `design/Delegation.md` |
| [history/chronicle.md](history/chronicle.md) | 開発の記録。いつ何を確定したか、何が問題だったか |

**記述が食い違った場合は、各領域の正本を優先する。**

**`Development.md` は設計文書ではない。** 設計と食い違ったら設計側が正しく、`Development.md` の側を直す。

## 領域と正本の対応

| 領域 | 正本 |
|---|---|
| 要件・AI駆動開発の構想 | `Requirements.md` |
| システム構成・技術選定 | `Design.md` 2〜4章 |
| データベース（スキーマ・DDL・実行環境） | `DbDesign.md` |
| 認証・認可 | `Design.md` 6章 |
| REST API | `ApiDesign.md` |
| MCPサーバ | `Design.md` 8章 |
| **自律実行（委任・評価・確認待ち）** | **`Delegation.md`**。実装した部分は各設計書へ移し、本書から参照する |
| プロジェクト文書（Docs） | `DbDesign.md` 8.1、`ApiDesign.md` 10章、`GuiDesign.md` 5.10 |
| **アプリケーション設定（設定の3層）** | **`Design.md` 10.3**、`DbDesign.md` 6.14、`ApiDesign.md` 11.1〜11.3、`GuiDesign.md` 5.12 |
| **TLS 終端と証明書** | **`Design.md` 6.6.1**、`DbDesign.md` 6.15、`ApiDesign.md` 11.4〜11.6、`GuiDesign.md` 5.12.1 |
| **バックアップと復元** | **`DbDesign.md` 9.1**、`ApiDesign.md` 11.11〜11.13、`GuiDesign.md` 5.12.2、`Design.md` 10.4（保守モード） |
| **タイムライン（文化祭モード）** | **`GuiDesign.md` 5.15**、`DbDesign.md` 6.6.2・6.32、`ApiDesign.md` 9.2.7・9.17、`Design.md` 4.1（プラグイン） |
| 画面・UI・配色 | `GuiDesign.md` |
| 開発の進め方・実装順序 | `Design.md` 11章 |
| ブランチ運用・バージョン番号 | `Design.md` 11.0〜11.1 |
| 開発環境の立ち上げ・デバッグ手順 | `Development.md` |
| 試験の設計・完了の基準 | `Testing.md` |
| 自律実行の使い方（PM の操作） | `Delegation-Guide.md` |

## 主要な設計判断

| 判断 | 記録場所 |
|---|---|
| PBはエージェントを起動せず、エージェントがPBに接続しに来る（pull型） | `Requirements.md` 10.2.2 |
| **人の同席をチケット単位から委任単位へ移す。** 品質は作った者とは別の評価エージェントが支える（自律実行） | `Requirements.md` 10.11、`Delegation.md` 1章 |
| 静的ファイルには手順のみ、内容は実行時にMCPで取得 | `Requirements.md` 10.1.2、10.8 |
| DB は PostgreSQL を使う | `DbDesign.md` 2章 |
| サーバは Go（chi + pgx + sqlc + goose）。マイグレーションが唯一のスキーマ定義になる | `Design.md` 3.1〜3.2 |
| `actor` を人間とエージェントの共通基底にする | `Design.md` 5.3、`DbDesign.md` 6.2 |
| `app_user` と `user_identity` を分離しOIDC/SAMLに備える | `Design.md` 6.2.3 |
| 権限をコードではなくデータ（permissionカタログ）で定義する | `Design.md` 6.4、`DbDesign.md` 7.2 |
| AIの提案はすべて `proposal` テーブルを経由させる（構想。未実装） | `DbDesign.md` 8.3.2 |
| **チケットのグルーピングは2軸**——分解は親子階層、分類はタグ。1軸に混ぜない | `DbDesign.md` 6.10 |
| **設定を3層に分ける**（起動前＝環境変数と設定ファイル／実行時＝DB／共有される秘密＝DB で暗号化） | `Design.md` 10.3 |
| **サーバは自分の設定ファイルを書き換えない**（スケールアウトでレプリカごとに分岐するため） | `Design.md` 10.3 |
| **TLS の証明書は DB に置く。** 出すのは「有効なもののうち `notBefore` が最も新しいもの」 | `Design.md` 6.6.1 |
| **チケットは「視点」（バックログ／カンバン／ガント）で見る。** 同一データを別の描き方で出し、グループ化軸を共有する | `GuiDesign.md` 4.1.1 |
| **バックログはページングしない。** グループ化・階層・並べ替えがページ境界をまたげないため | `ApiDesign.md` 9.2.3 |
| チケットは API でも `seq`（プロジェクト内連番）で指す。ULID は返すが指定には使わない | `ApiDesign.md` 9.1 |
| アプリ共通ヘッダを持たない（縦方向の可用領域を優先） | `GuiDesign.md` 2.1 |
| モノクロマティック配色。有彩色は危険・警告・AIの3つのみ | `GuiDesign.md` 8章 |
| 紫は「AI由来」ではなく「未確認のAI出力」を意味する | `GuiDesign.md` 8.4.2 |
| ビルド番号は `develop` へのマージ回数。ブランチ接頭辞でマイナーを上げるか決まる | `Design.md` 11.1 |
| **PB が要るのは参加者が複数になってから。** 単独開発で足りることを PB に作らない | `Design.md` 1.1 原則8、`Requirements.md` 10.0 |
| **文書の型はテンプレートで配り、データモデルに語彙を持たせない**（ワークフローテンプレートと同じ機構） | `DbDesign.md` 8.1 |
| **文書の章は永続化しない。** 保存する参照は `document.id` のみ | `DbDesign.md` 8.1.3 |
| **バックアップは PB 独自の形式と `pg_dump` を併用する。** 前者は配置に依らず打てるがスキーマを持たず、後者はその逆 | `DbDesign.md` 9.1 |
| **取り込みは、行を消して入れ直すのではなく、表を落として作り直す。** 書き出した時点のスキーマまで戻してから行を入れる | `DbDesign.md` 9.1.1 |
| **PB は `pb_owner` の資格情報を持たない。** 取り込みのときだけ画面で受け取り、終わったら捨てる | `DbDesign.md` 3.4 |
