# e2e の現状表（画面×観点）

画面の e2e（`client/e2e/`）が、`Testing.md` 6.3 の10観点のどこを埋めているかの表。
**spec を足したら、同じ変更でこの表のセルを直す。** 観点の定義と向け先（実サーバかモックか）は `Testing.md` 6.3。

## 読み方

- **行は `client/src/router/routes.ts` のルート**（PC とモバイルは同じルートを使う）
- **セルは次の3つのどれか**
  - spec の名前（`.spec.ts` を省く。`m/` は `e2e/mobile/` の spec）——その観点を埋めている
  - **予定**——まだ無く、足す予定がある（どの作業で足すかは PB のチケットにある）
  - **—（理由）**——その画面には当たらない
- 1つのセルに「spec 名／予定」を並べたものは、**片方の表示（PC かモバイル）だけが埋まっている**ことを示す
- 観点の列：正常＝正常系、準正常＝準正常系、異常＝異常系、境界＝境界値・限界値、文字＝特殊文字・多言語、
  操作＝UI 操作、遷移＝画面遷移、権限＝権限による出し分け、保持＝状態の保持、a11y＝アクセシビリティ

## 数

| 対象 | 数 | 数え方 |
|---|---|---|
| ルート | 29 | `routes.ts` の `path:` の数。うち1件はプラグインのビューで、登録表（`plugins/registry.ts`）から作る。いまは `timeline` の1つ |
| spec（PC） | 105 | `ls client/e2e/*.spec.ts` |
| spec（モバイル） | 13 | `ls client/e2e/mobile/*.spec.ts` |

## 表

### ログインと全体

| ルート | 正常 | 準正常 | 異常 | 境界 | 文字 | 操作 | 遷移 | 権限 | 保持 | a11y |
|---|---|---|---|---|---|---|---|---|---|---|
| `/` | —（`/projects` へ送るだけ） | — | — | — | — | — | route-guards | — | — | — |
| `/login` | auth-flows、m/settings | auth-flows | error-paths-account | auth-flows | auth-flows | error-paths-account、dialog-keys | auth-flows、deep-link-login、route-guards | —（公開の頁） | —（保つ状態が無い） | dialog-keys |
| `/projects` | projects-archived、m/home | project-search-empty | error-paths-account | list-boundaries | project-inputs | projects-archived | m/home | system-roles | route-guards（?new=1）。アーカイブ済みを出すチェックは保たない | dialog-keys |
| `/notifications` | notifications、m/home | notifications | error-paths-account | notifications | ticket-text | notifications | notifications | —（本人の通知だけを出す） | route-guards | dialog-keys |
| `/more` | m/shell、m/admin | —（項目を並べるだけ） | —（API を呼ばない） | — | — | m/home-screen | view-mode、m/shell | m/shell | m/home-screen | —（モバイル専用。キーボードで使わない） |
| `/403` | project-roles、project-members | —（静的な案内） | — | — | — | — | backlog-query-navigation、route-guards | —（公開の頁） | — | — |
| `/404` | system-roles | —（静的な案内） | — | — | — | — | backlog-query-navigation、route-guards、deep-link-login | —（公開の頁） | — | — |
| `/:pathMatch(.*)*` | —（`/404` と同じ頁） | — | — | — | — | — | route-guards | — | — | — |

### プロジェクトの画面

| ルート | 正常 | 準正常 | 異常 | 境界 | 文字 | 操作 | 遷移 | 権限 | 保持 | a11y |
|---|---|---|---|---|---|---|---|---|---|---|
| `/p/:key` | dashboard-onstage、dashboard-trends、m/home | dashboard-onstage、dashboard-trends | dashboard-onstage、dashboard-trends | dashboard-trends | ticket-text | dashboard-trends | dashboard-onstage、m/home | role-gating | —（保つ状態を持たない） | dashboard-trends |
| `/p/:key/backlog` | backlog-server、backlog-create-sprint、m/backlog | backlog-create-sprint、backlog-drag-bounds | backlog-query-navigation、error-paths-project | backlog-drag-bounds、list-boundaries、list-volume | ticket-text | backlog-drag-bounds、backlog-stage-actions、m/backlog | backlog-query-navigation | backlog-create-sprint、backlog-stage-actions、m/backlog、role-gating | backlog-query-navigation、backlog-server、route-guards（戻る／進むのスクロール位置） | backlog-query-navigation、dialog-keys |
| `/p/:key/tickets` | —（バックログへ送るだけ） | — | — | — | — | — | route-guards | — | — | — |
| `/p/:key/tickets/:seq` | ticket-detail-server、ticket-detail-sections、m/ticket-detail | ticket-detail-sections | ticket-detail-sections、ticket-detail-navigation、error-paths-project | ticket-detail-sections、ticket-detail-server、ticket-text、list-volume | ticket-text | description-autosave、editor-keys、ticket-delete-subtree | ticket-detail-navigation、deep-link-login、route-guards | ticket-detail-sections、m/ticket-detail、role-gating | ticket-detail-navigation | ticket-detail-navigation、dialog-keys |
| `/p/:key/search` | search-tree、filters-two-rows、m/home | ticket-text（記号を含む検索語）、project-search-empty | error-paths-project | list-boundaries | ticket-text | search-tree | search-detail-links、m/home、route-guards | role-gating | search-tree、m/home（戻る／進むのスクロール位置） | dialog-keys |
| `/p/:key/gantt` | gantt、gantt-edit、agent-planning、m/gantt | gantt-edit、link-lag | error-paths-project | gantt、link-lag | ticket-text | gantt-edit、gantt-excel、focus-mode | gantt、m/gantt、route-guards | gantt-edit、m/gantt、role-gating | gantt | gantt-edit |
| `/p/:key/timeline` | timeline-page、timeline-server、m/timeline | timeline-menu-nav、timeline-deps-ripple | timeline-menu-nav、timeline-deps-ripple、error-paths-project | timeline-time-bounds、list-volume | ticket-text | timeline-page、timeline-deps-ripple | timeline-menu-nav | timeline-menu-nav、timeline-deps-ripple | timeline-time-bounds | timeline-deps-ripple |
| `/p/:key/insights` | agent-usage、m/settings | agent-usage、insights-page | agent-usage | agent-usage | insights-page | insights-page、m/settings | route-guards、insights-page | m/settings、role-gating | —（期間を保たない） | 予定 |
| `/p/:key/docs` | doc-classification、docs-flows、m/docs | docs-flows | error-paths-project | docs-flows | docs-flows | docs-flows | route-guards | doc-classification、docs-flows、m/docs、role-gating | docs-flows | 予定 |
| `/p/:key/docs/:path` | docs-flows、m/docs | docs-flows、m/docs | error-paths-project | docs-flows | docs-flows | docs-flows | deep-link-login、docs-flows | doc-classification、docs-flows、m/docs、role-gating | docs-flows、m/docs（書きかけは保たず、離れる前に確かめる） | 予定 |
| `/p/:key/settings` | project-settings-views、project-role-table、m/project-settings | project-settings-views、project-members | error-paths-project | project-inputs | project-inputs | project-delete、project-role-table | deep-link-login、route-guards | project-members、project-roles、project-role-table、project-delete、role-gating | m/project-settings（PC はタブを保たない） | dialog-keys |
| `/p/:key/settings/agents` | agent-setup-page | agent-setup-page | error-paths-project | agent-setup-page | —（利用者の入力が出ない。キーは英数字だけで、系統A の生成物にプロジェクト名は入らない） | agent-setup-page | route-guards | agents-setup、route-guards、role-gating | —（保つ状態が無い） | 予定 |
| `/p/:key/board` | —（未実装のプレースホルダ。文言は user-guidance と i18n-pages が見る） | — | — | — | — | — | —（未実装のプレースホルダ） | — | — | — |
| `/p/:key/history` | —（未実装のプレースホルダ。文言は i18n-pages が見る） | — | — | — | — | — | —（未実装のプレースホルダ） | — | — | — |

### 管理と自分の設定

| ルート | 正常 | 準正常 | 異常 | 境界 | 文字 | 操作 | 遷移 | 権限 | 保持 | a11y |
|---|---|---|---|---|---|---|---|---|---|---|
| `/admin/users` | avatar、system-roles、agent-controls、admin-users、m/admin | admin-users | error-paths-account | admin-users | admin-users | admin-users | m/admin、route-guards | system-roles、m/admin | —（絞り込みを保たない） | dialog-keys |
| `/admin/users/:id` | system-roles、m/admin | admin-users（自分自身の無効化・削除の拒否） | error-paths-account | admin-user-detail | admin-users | admin-user-detail | system-roles（一覧から開く・直に開く） | system-roles | — | 予定 |
| `/admin/settings` | work-sweep、delegation-feature-toggle、m/admin | server-error-message、me-and-settings | error-paths-account | me-and-settings（値域の外・空・知らないキー） | admin-settings-text（モック。自由な文字列は待受アドレスだけで、実サーバで変えると待受が張り替わる） | work-sweep、me-and-settings | route-guards | system-roles、m/admin | —（タブを保たない） | 予定 |
| `/admin/audit` | audit-page、m/admin | audit-inputs（絞り込みで0件）、audit-page（全体が0件） | error-paths-account | list-boundaries | audit-inputs | audit-page | route-guards | m/admin | —（絞り込みを保たない） | dialog-keys |
| `/me` | avatar、i18n-menu、m/settings | auth-flows | error-paths-account | me-and-settings | me-and-settings | avatar、view-mode | auth-flows、route-guards | —（本人だけの頁） | view-mode、m/settings | dialog-keys |
| `/me/tokens` | me-tokens | me-tokens | error-paths-account | me-tokens | me-names-text | me-tokens、m/settings | route-guards | —（本人だけの頁） | — | dialog-keys |
| `/me/agents` | agent-controls、agent-evaluate-grant、agent-planning、agents-setup、m/agents | agent-connect-guidance、agent-wait-platform | error-paths-account | agents-setup | me-names-text | agent-bridge-platform、agents-setup、m/agents | route-guards | —（本人だけの頁） | — | dialog-keys |

### 画面をまたぐもの

ルートに載らない観点。**どの画面でも起こりうる**ので、代表の画面で1回ずつ見る。

| 観点 | 何を見るか | spec |
|---|---|---|
| 異常（セッション切れ） | 操作中に 401 を受けたらログインへ送り、ログイン後に元の頁へ戻る | auth-flows |
| 正常（ログアウト） | ログアウトの後、戻るで前の頁の中身が出ない | auth-flows |
| 異常（前のログインの応答） | ログインし直した後に、前のログインの定期取得の応答を捨てる | polling-races |
| 異常（定期取得の失敗） | 未読数の取得が失敗しても止まらず、画面に出さずに前の数を出し続ける | error-paths-account |
| 文字（英語表示） | 実装済みの全画面が英語の設定で英語になる | i18n-pages、i18n-menu、server-error-message |
| 操作（集中モード） | メニューを畳む・全画面との行き来 | focus-mode |
| 表示（見出しとメニュー） | 狭い幅で見出しと浮遊メニューが重ならない・メニューの出し分け | page-header、menu-icons |
| 表示（袖章・バッジ） | バックログとガントの行の印 | backlog-badges、backlog-delegation-marks、backlog-title-width、gantt-sleeves、search-narrow |
| 遷移（プロジェクトの切り替え） | 同じ画面のまま切り替わる | backlog-project-switch、m/shell |
| 自律実行（チケット詳細の中） | 委任の開始・一時停止・受け入れの文言 | delegation-accept、delegation-busy-agent、delegation-confirmation-anchor、delegation-main-idle、delegation-pause-notice、delegation-token-usage |
| a11y（ダイアログ） | フォーカスの扱いは `Modal.vue` に集まる。土台の約束（最初の入力・Tab の循環・Esc・戻り先）と Enter／IME を名指しの5種で、Modal を通らないものは個別に見る。**Modal を通らないダイアログが増えたら単体テスト（`tests/unit/dialogs.test.ts`）が落ちる** | dialog-keys、m/parts、m/ticket-detail、m/docs |
| 文字（Markdown の無害化） | 信頼しない Markdown が動かない | markdown-security |
| 正常（チケットの操作） | 複製・新規の終日・作業実績・グループ化 | ticket-copy、new-ticket-all-day、ticket-work、ticket-groups、ticket-detail-metrics、backlog-columns-drag、backlog-stage-split、backlog-filters |
| 表示（モバイルのシェルと部品） | 下部タブ・戻る・ホーム画面に追加・シートとスワイプ | m/shell、m/home-screen、m/parts |

### 画面に載らない spec

画面を開かない、または製品の画面でないものを見る spec。上の表の数に入れない。

| spec | 何を見るか |
|---|---|
| timeline-model、timeline-mobile-model | タイムラインの描き方の規則（関数） |
| timeline-mock-security | タイムラインのモックの頁の安全 |
| code-scanning | Vue のソースの検査の道具 |
| gitignore-secrets | 秘密のファイルが Git に入らない |
| release-artifacts | リリースの成果物に要るイメージ |
| vuln-check | 依存の脆弱性検査が全モジュールを回る |
