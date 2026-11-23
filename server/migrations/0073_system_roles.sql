-- システムロールの再編。正本: DbDesign.md 6.35、Design.md 6.4。
-- operator（新規ユーザーの既定＝実態は一般の利用者）を廃止し、PB の運用を担う
-- pb_operator / pb_administrator に作り直す。一般の利用者は system_role を持たない（NULL）。
-- 前進のみ。down は書かない（DbDesign.md 5.3）。
-- +goose Up
INSERT INTO permission (key, category, description, sort_order) VALUES
  ('project.membership.manage', 'project', 'プロジェクトの所属の管理',           18),
  ('user.role.assign',          'admin',   'システムロールの付与と管理者の保守',   75),
  ('system.backup',             'admin',   'バックアップの書き出し',               76)
ON CONFLICT (key) DO NOTHING;

INSERT INTO role (key, scope, display_name, description, is_builtin, sort_order) VALUES
  ('pb_operator',      'system', 'オペレータ',
   'ユーザーの追加と保守・プロジェクトの作成と所属の管理・アーカイブ・監査ログの確認・バックアップの書き出しができます', true, 10),
  ('pb_administrator', 'system', 'アドミニストレータ',
   'システム設定・セキュリティを含め、PB のすべてを操作できます',                                                  true, 20);

INSERT INTO role_permission (role_key, permission_key)
SELECT 'pb_administrator', key FROM permission;

INSERT INTO role_permission (role_key, permission_key)
SELECT 'pb_operator', key FROM permission
 WHERE key IN ('user.manage', 'project.create', 'project.archive', 'project.membership.manage',
               'auditlog.view', 'system.backup');

ALTER TABLE app_user DROP CONSTRAINT app_user_system_role_check;
ALTER TABLE app_user ALTER COLUMN system_role DROP NOT NULL,
                     ALTER COLUMN system_role DROP DEFAULT;
UPDATE app_user
   SET system_role = CASE system_role WHEN 'administrator' THEN 'pb_administrator' END;
ALTER TABLE app_user ADD CONSTRAINT app_user_system_role_check
  CHECK (system_role IN ('pb_operator', 'pb_administrator'));

ALTER TABLE auth_provider ALTER COLUMN default_system_role DROP NOT NULL,
                          ALTER COLUMN default_system_role DROP DEFAULT;
UPDATE auth_provider
   SET default_system_role = CASE default_system_role WHEN 'administrator' THEN 'pb_administrator' END;
ALTER TABLE auth_provider ADD CONSTRAINT auth_provider_default_system_role_check
  CHECK (default_system_role IN ('pb_operator', 'pb_administrator'));

-- role_permission は CASCADE で消える。project_member はプロジェクトロールしか指さない
DELETE FROM role WHERE key IN ('operator', 'administrator');

-- 旧ロール名で計算したキャッシュを捨てる（Design.md 6.4.5）
UPDATE access_token SET cached_permissions = NULL, permissions_cached_at = NULL;
