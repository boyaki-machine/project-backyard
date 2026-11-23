-- データの種類ごとの閲覧権限。正本: DbDesign.md 6.37、Design.md 6.4.6。
-- plan.view / analytics.view / activity.view を新設し、project.view を持つロールと、
-- 分ける前の権限を持つ発行済みトークンに足す（挙動を変えない）。
-- 前進のみ。down は書かない（DbDesign.md 5.3）。
-- +goose Up
INSERT INTO permission (key, category, description, sort_order) VALUES
  ('plan.view',      'view', '予定・計画（依存・ガント・タイムライン・当初計画の版）の閲覧', 37),
  ('analytics.view', 'view', '進捗分析・統計（集計・推移・エージェントの使用量）の閲覧',     38),
  ('activity.view',  'view', '活動履歴の閲覧',                                               39)
ON CONFLICT (key) DO NOTHING;

-- project.view を持つロールすべてに配る。導入の前後で見え方を変えない
INSERT INTO role_permission (role_key, permission_key)
SELECT rp.role_key, p.key
  FROM role_permission rp
  CROSS JOIN permission p
 WHERE rp.permission_key = 'project.view'
   AND p.key IN ('plan.view', 'analytics.view', 'activity.view')
ON CONFLICT DO NOTHING;

-- 発行済みトークンのスコープにも足す（ApiDesign.md 4.5.3「権限を分けたときの運用」）。
-- 空配列（絞り込みなし）は書き換えない。昇順で持つ（発行処理と同じ）
UPDATE access_token t
   SET scopes = (
     SELECT jsonb_agg(k ORDER BY k) FROM (
       SELECT jsonb_array_elements_text(t.scopes) AS k
       UNION SELECT unnest(ARRAY['activity.view', 'analytics.view']) WHERE t.scopes ? 'project.view'
       UNION SELECT unnest(ARRAY['plan.view', 'analytics.view'])     WHERE t.scopes ? 'ticket.view'
     ) s)
 WHERE jsonb_array_length(t.scopes) > 0
   AND (t.scopes ? 'project.view' OR t.scopes ? 'ticket.view');

-- pb_administrator の権限が増えたので、システムロールのキャッシュを捨てる（Design.md 6.4.5）
UPDATE access_token SET cached_permissions = NULL, permissions_cached_at = NULL;
