-- 文書の区分。正本: DbDesign.md 6.39、Design.md 6.4.8。
-- 文書に区分を1つ持たせ、区分ごとの閲覧・編集をロールの権限で決める。
-- 一般の区分は doc.view / doc.edit を兼ねる（文書の口の入口のため）。
-- 前進のみ。down は書かない（DbDesign.md 5.3）。
-- +goose Up
ALTER TABLE document
  ADD COLUMN classification text NOT NULL DEFAULT 'general'
    CHECK (classification IN ('general', 'internal', 'restricted'));

ALTER TABLE project
  ADD COLUMN default_doc_classification text NOT NULL DEFAULT 'general'
    CHECK (default_doc_classification IN ('general', 'internal', 'restricted'));

INSERT INTO permission (key, category, description, sort_order) VALUES
  ('doc.internal.view',   'doc', '区分「内部」の文書の閲覧', 40),
  ('doc.internal.edit',   'doc', '区分「内部」の文書の編集', 41),
  ('doc.restricted.view', 'doc', '区分「限定」の文書の閲覧', 42),
  ('doc.restricted.edit', 'doc', '区分「限定」の文書の編集', 43)
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permission (role_key, permission_key)
SELECT r.role_key, p.key
  FROM (VALUES ('pb_administrator'), ('project_owner'), ('project_manager')) AS r(role_key)
  CROSS JOIN permission p
 WHERE p.key IN ('doc.internal.view', 'doc.internal.edit', 'doc.restricted.view', 'doc.restricted.edit')
UNION ALL
SELECT 'project_member', k FROM unnest(ARRAY['doc.internal.view', 'doc.internal.edit']) AS k
ON CONFLICT DO NOTHING;

-- 発行済みトークンのスコープにも足す（ApiDesign.md 4.5.3「権限を分けたときの運用」）。
-- 分ける前は doc.view / doc.edit で全部の文書が読み書きできた。空配列は書き換えない
UPDATE access_token t
   SET scopes = (
     SELECT jsonb_agg(k ORDER BY k) FROM (
       SELECT jsonb_array_elements_text(t.scopes) AS k
       UNION SELECT unnest(ARRAY['doc.internal.view', 'doc.restricted.view']) WHERE t.scopes ? 'doc.view'
       UNION SELECT unnest(ARRAY['doc.internal.edit', 'doc.restricted.edit']) WHERE t.scopes ? 'doc.edit'
     ) s)
 WHERE jsonb_array_length(t.scopes) > 0
   AND (t.scopes ? 'doc.view' OR t.scopes ? 'doc.edit');

-- pb_administrator の権限が増えたので、システムロールのキャッシュを捨てる（Design.md 6.4.5）
UPDATE access_token SET cached_permissions = NULL, permissions_cached_at = NULL;
