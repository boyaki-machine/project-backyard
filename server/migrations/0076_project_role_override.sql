-- ロール × 情報の種類の表。正本: DbDesign.md 6.38、Design.md 6.4.7。
-- プロジェクトごとのロールの調整を、組み込みロール（role_permission）からの差分で持つ。
-- 計算はビュー project_role_effective_permission の1か所に置く。
-- 前進のみ。down は書かない（DbDesign.md 5.3）。
-- +goose Up
CREATE TABLE project_role_override (
  project_id     char(26) COLLATE "C" NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  role_key       text NOT NULL REFERENCES role(key) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES permission(key) ON DELETE CASCADE,
  effect         text NOT NULL CHECK (effect IN ('grant', 'deny')),
  updated_by     char(26) COLLATE "C" REFERENCES actor(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, role_key, permission_key)
);

-- プロジェクトでのロールの権限 = ( role_permission ∪ grant ) − deny（Design.md 6.4.7）。
-- 計算はこの1か所に置き、実効権限・GET /me・通知の可視・付与の上限がこれを読む
CREATE VIEW project_role_effective_permission AS
SELECT p.id AS project_id, rp.role_key, rp.permission_key
  FROM project p
  JOIN role r ON r.scope = 'project'
  JOIN role_permission rp ON rp.role_key = r.key
 WHERE NOT EXISTS (
         SELECT 1 FROM project_role_override o
          WHERE o.project_id = p.id AND o.role_key = rp.role_key
            AND o.permission_key = rp.permission_key AND o.effect = 'deny')
UNION
SELECT o.project_id, o.role_key, o.permission_key
  FROM project_role_override o
 WHERE o.effect = 'grant';

-- 表の編集はオーナーと PM（Design.md 6.4.7）。pb_administrator は 0010 から持つ
INSERT INTO role_permission (role_key, permission_key) VALUES
  ('project_owner', 'role.manage'), ('project_manager', 'role.manage')
ON CONFLICT DO NOTHING;
