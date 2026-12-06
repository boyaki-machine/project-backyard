-- PM を支援するエージェントに渡せる権限。Design.md 6.5、DbDesign.md 7.2。
-- **project.edit の内側から、エージェントに渡してよい操作だけを切り出す。** project.edit は
-- プロジェクト設定・暦・削除まで含み、エージェントに渡せない広さを持つ。
-- 削除（タグ・スプリント・当初計画の版）は project.edit のまま残す。
-- +goose Up
INSERT INTO permission (key,category,description,sort_order)
VALUES ('tag.edit','project','タグの作成・変更',15),
       ('sprint.manage','project','スプリントの作成・変更・開始・終了',16),
       ('schedule_baseline.create','project','当初計画の版の保存',17)
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permission (role_key,permission_key)
VALUES ('administrator','tag.edit'),('project_admin','tag.edit'),
       ('administrator','sprint.manage'),('project_admin','sprint.manage'),
       ('administrator','schedule_baseline.create'),('project_admin','schedule_baseline.create')
ON CONFLICT DO NOTHING;
