-- 権限の一覧の整理。正本: DbDesign.md 6.40、Design.md 6.4.2（権限は機能と一緒に作る）。
-- 検査されていない8件を撤去し、agent.register を agent.setup に改める。
-- 前進のみ。down は書かない（DbDesign.md 5.3）。
-- +goose Up

-- 改名：新しいキーを足し、割り当て・表の差分・トークンのスコープを写してから古いキーを消す。
-- permission.key を参照する FK は ON UPDATE を持たないので、キーを直接書き換えない
INSERT INTO permission (key, category, description, sort_order)
SELECT 'agent.setup', category, 'エージェント連携のセットアップ（リポジトリの初回接続）', sort_order
  FROM permission WHERE key = 'agent.register'
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permission (role_key, permission_key)
SELECT role_key, 'agent.setup' FROM role_permission WHERE permission_key = 'agent.register'
ON CONFLICT DO NOTHING;
INSERT INTO project_role_override (project_id, role_key, permission_key, effect, updated_by, updated_at)
SELECT project_id, role_key, 'agent.setup', effect, updated_by, updated_at
  FROM project_role_override WHERE permission_key = 'agent.register'
ON CONFLICT DO NOTHING;
UPDATE access_token
   SET scopes = (SELECT jsonb_agg(CASE WHEN k = 'agent.register' THEN 'agent.setup' ELSE k END ORDER BY k)
                   FROM jsonb_array_elements_text(scopes) AS k)
 WHERE scopes ? 'agent.register';

-- 撤去：role_permission と project_role_override は ON DELETE CASCADE で消える。
-- トークンのスコープ（jsonb）は FK を持たないので、ここで外す
DELETE FROM permission WHERE key IN (
  'agent.register', 'agent.token.issue',
  'knowledge.view', 'knowledge.propose', 'knowledge.approve', 'proposal.review',
  'authprovider.manage', 'export.excel', 'share.publiclink');
UPDATE access_token
   SET scopes = scopes - ARRAY['agent.register', 'agent.token.issue', 'knowledge.view', 'knowledge.propose',
                               'knowledge.approve', 'proposal.review', 'authprovider.manage',
                               'export.excel', 'share.publiclink']
 WHERE scopes ?| ARRAY['agent.register', 'agent.token.issue', 'knowledge.view', 'knowledge.propose',
                       'knowledge.approve', 'proposal.review', 'authprovider.manage',
                       'export.excel', 'share.publiclink'];

-- システムロールの権限が変わったので、キャッシュを捨てる（Design.md 6.4.5）
UPDATE access_token SET cached_permissions = NULL, permissions_cached_at = NULL;
