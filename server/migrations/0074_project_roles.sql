-- プロジェクトロールの再編。正本: DbDesign.md 6.36、Design.md 6.4.3。
-- project_admin を project_owner へ移し、project_manager と project_evaluator を新設する。
-- project_member の主キーに role_key を加え、1人に複数のロールを持たせる。
-- 前進のみ。down は書かない（DbDesign.md 5.3）。
-- +goose Up
INSERT INTO permission (key, category, description, sort_order) VALUES
  ('project.planning.manage', 'project',      '暦の変更と、タグ・スプリント・当初計画の削除', 19),
  ('ticket.execution.edit',   'ticket',       '実行モード・readiness・スコープ境界の変更',     29),
  ('contribution.view',       'contribution', '貢献の評価の閲覧',                               90)
ON CONFLICT (key) DO NOTHING;

INSERT INTO role (key, scope, display_name, description, is_builtin, sort_order) VALUES
  ('project_owner',     'project', 'プロジェクトオーナー',
   'プロジェクトの設定と維持管理を含め、評価を除くすべての操作ができます', true, 30),
  ('project_manager',   'project', 'プロジェクトマネージャ',
   'メンバー・計画・文書・チケットを管理できます（プロジェクト設定とアーカイブを除く）', true, 35),
  ('project_evaluator', 'project', '評価者',
   '貢献の評価を見られます。ほかのロールと重ねて付けます', true, 60);

-- オーナー：project_admin の権限に、所属の管理・計画の土台・実行の縛りを足す
INSERT INTO role_permission (role_key, permission_key)
SELECT 'project_owner', permission_key FROM role_permission WHERE role_key = 'project_admin';
INSERT INTO role_permission (role_key, permission_key)
SELECT 'project_owner', key FROM permission
 WHERE key IN ('project.membership.manage', 'project.planning.manage', 'ticket.execution.edit')
ON CONFLICT DO NOTHING;

-- PM：オーナーから、プロジェクト設定とアーカイブを除いたもの
INSERT INTO role_permission (role_key, permission_key)
SELECT 'project_manager', permission_key FROM role_permission
 WHERE role_key = 'project_owner' AND permission_key NOT IN ('project.edit', 'project.archive');

-- メンバーは文書を編集できる。閲覧者はエージェントを使えない
INSERT INTO role_permission (role_key, permission_key) VALUES ('project_member', 'doc.edit')
ON CONFLICT DO NOTHING;
DELETE FROM role_permission WHERE role_key = 'project_viewer' AND permission_key = 'agent.run';

-- 評価者は評価だけ。pb_administrator にも配らない
INSERT INTO role_permission (role_key, permission_key) VALUES ('project_evaluator', 'contribution.view');
INSERT INTO role_permission (role_key, permission_key)
SELECT 'pb_administrator', key FROM permission
 WHERE key IN ('project.planning.manage', 'ticket.execution.edit');

-- 1人に複数のロール。project_admin の行はオーナーへ移してから消す（FK は RESTRICT）
ALTER TABLE project_member DROP CONSTRAINT project_member_pkey;
UPDATE project_member SET role_key = 'project_owner' WHERE role_key = 'project_admin';
ALTER TABLE project_member ADD PRIMARY KEY (project_id, actor_id, role_key);
DELETE FROM role WHERE key = 'project_admin';

-- pb_administrator の権限が増えたので、システムロールのキャッシュを捨てる（Design.md 6.4.5）
UPDATE access_token SET cached_permissions = NULL, permissions_cached_at = NULL;
