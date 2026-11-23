-- アクターとユーザーに関するクエリ（DbDesign.md 6.2）。
--
-- 手順3で pb admin create が直接書いていたSQLを sqlc へ移したもの。

-- name: CountAdministrators :one
SELECT count(*) FROM app_user WHERE system_role = 'pb_administrator';

-- name: CreateUserActor :exec
INSERT INTO actor (id, kind, display_name) VALUES (@id, 'user', @display_name);

-- name: CreateAdministrator :exec
INSERT INTO app_user (actor_id, email, system_role) VALUES (@actor_id, @email, 'pb_administrator');

-- name: CreateUserIdentity :exec
INSERT INTO user_identity (id, user_id, provider_key, subject)
VALUES (@id, @user_id, @provider_key, @subject);

-- must_change を明示で受ける（DbDesign.md 6.2 の既定は false）。
-- POST /admin/users（ApiDesign.md 6.2）が must_change_password: true を
-- 既定とするため、列の既定値任せにできない。**呼び出し側は Go の
-- ゼロ値に頼らず明示的に書く**こと。どの経路が初回変更を要求するのかを
-- 呼び出し箇所だけで読めるようにするためである。
-- name: CreateLocalCredential :exec
INSERT INTO local_credential (identity_id, password_hash, must_change)
VALUES (@identity_id, @password_hash, @must_change);

-- 以下は pb dev seed（DbDesign.md 7.6）が使う。

-- name: CountAppUsers :one
SELECT count(*) FROM app_user;

-- name: FindActorIDByEmail :one
SELECT actor_id FROM app_user WHERE email = @email;

-- system_role を引数に取る点だけが CreateAdministrator と違う。
-- **NULL を渡せばシステムロールなし**（一般の利用者。DbDesign.md 6.35）。
-- name: CreateAppUser :exec
INSERT INTO app_user (actor_id, email, system_role)
VALUES (@actor_id, @email, sqlc.narg('system_role'));

-- actor を消せば app_user / user_identity / local_credential /
-- project_member / access_token は ON DELETE CASCADE で追従する（DbDesign.md 6.2 / 6.3）。
-- name: DeleteActorByEmail :execrows
DELETE FROM actor WHERE id = (SELECT actor_id FROM app_user WHERE email = @email);

-- ── ユーザー管理（ApiDesign.md 6章、手順12a）─────────────────────

-- ListAdminUsers は GET /admin/users の1ページ分を返す（ApiDesign.md 6.1）。
--
-- **人間とエージェントを同じ一覧に並べる**（GuiDesign.md 5.6、DbDesign.md 6.2 の
-- actor 統合設計）。したがって起点は app_user ではなく actor で、app_user は
-- LEFT JOIN になる。エージェントは app_user の行を持たないため、email と
-- system_role と last_login_at は NULL で返る（6.1 の「意味を持たない
-- フィールドは null」に一致する）。
--
-- **kind = 'system' の actor は除く。** 6.1 が列挙するのは user / agent / all の
-- 3つで、システムアクター（バッチ等が使う DbDesign.md 6.2 の3種目）は
-- 利用者が管理する対象ではない。シードは system アクターを作らないが、
-- 将来作られても一覧に紛れ込まないようにここで落とす。
--
-- **project_count は project_member の行数**で、アーカイブ済みプロジェクトも
-- 数える。除くと詳細画面（6.3 の memberships）に並ぶ件数と食い違うため。
--
-- q は呼び出し側で LIKE のメタ文字をエスケープ済みのパターンを受け取る
-- （空文字なら絞り込まない）。SQL 側で escape すると入れ子が深くなり、
-- どの層でエスケープしたのかが読めなくなる。
--
-- 並び替えを CASE 式で静的に書く理由は ListProjects と同じ（sqlc は動的な
-- ORDER BY を組み立てられない）。display_name の比較に ICU collation を
-- 指定するのは DbDesign.md 4.4 の規約。
--
-- **system_role は role.sort_order で並べる**（ApiDesign.md 6.1）。表示名の
-- 五十音順ではない——シードが意図して序列を持っており（オペレータ 10 →
-- アドミニストレータ 20。DbDesign.md 7.3）、カスタムロール（構想）が増えたとき
-- 表示名順では意味のない並びになる。**ロールを持たない行（エージェント）は
-- 昇順・降順とも末尾に置く**（NULLS LAST を両方に明示する。Postgres の既定は
-- DESC で NULLS FIRST であり、明示しないと先頭へ来る）。
--
-- **is_active の昇順は無効が先**（false < true をそのまま使う）。状態で並べ替える
-- 動機は「無効な利用者を探す」ことが多いため。
--
-- **q はロールの表示名にも当てる**（同 6.1）。画面に出ている文字列で探せることが
-- 目的なので、画面に出ないキー（administrator）は対象にしない。
--
-- name: ListAdminUsers :many
WITH filtered AS (
  SELECT
    a.id,
    a.kind,
    a.display_name,
    a.is_active,
    a.created_at,
    u.email,
    u.system_role,
    u.last_login_at,
    r.sort_order AS role_sort_order,
    (SELECT count(DISTINCT pm.project_id) FROM project_member pm WHERE pm.actor_id = a.id) AS project_count,
    -- エージェントの属性（ApiDesign.md 6.1 の agent オブジェクト、0019）。
    -- **kind='user' の行では全部 NULL になる**ので、応答側は client_kind の
    -- 有無で「エージェントか」を判定できる。
    ag.client_kind,
    ag.model_name    AS agent_model_name,
    ag.trust_level   AS agent_trust_level,
    ag.capabilities AS agent_capabilities,
    agp.key          AS agent_project_key,
    ag.owner_actor_id,
    owner.display_name AS owner_display_name
  FROM actor a
  LEFT JOIN app_user u ON u.actor_id = a.id
  LEFT JOIN role r ON r.key = u.system_role AND r.scope = 'system'
  LEFT JOIN agent ag ON ag.actor_id = a.id
  LEFT JOIN project agp ON agp.id = ag.project_id
  LEFT JOIN actor owner ON owner.id = ag.owner_actor_id
  WHERE a.kind <> 'system'
    AND (@kind_filter::text = 'all' OR a.kind = @kind_filter::text)
    AND (@active_filter::text = 'all' OR a.is_active = (@active_filter::text = 'true'))
    AND (
      @q_pattern::text = ''
      OR a.display_name ILIKE @q_pattern::text
      OR u.email::text ILIKE @q_pattern::text
      OR r.display_name ILIKE @q_pattern::text
    )
)
SELECT
  f.id, f.kind, f.display_name, f.email, f.system_role,
  f.is_active, f.last_login_at, f.project_count, f.created_at,
  f.client_kind, f.agent_model_name, f.agent_trust_level,
  f.agent_capabilities,f.agent_project_key, f.owner_actor_id, f.owner_display_name
FROM filtered f
ORDER BY
  CASE WHEN @sort::text = 'display_name'  AND @sort_order::text = 'asc'  THEN f.display_name COLLATE "ja-JP-x-icu" END ASC,
  CASE WHEN @sort::text = 'display_name'  AND @sort_order::text = 'desc' THEN f.display_name COLLATE "ja-JP-x-icu" END DESC,
  CASE WHEN @sort::text = 'email'         AND @sort_order::text = 'asc'  THEN f.email END ASC,
  CASE WHEN @sort::text = 'email'         AND @sort_order::text = 'desc' THEN f.email END DESC,
  CASE WHEN @sort::text = 'system_role'   AND @sort_order::text = 'asc'  THEN f.role_sort_order END ASC  NULLS LAST,
  CASE WHEN @sort::text = 'system_role'   AND @sort_order::text = 'desc' THEN f.role_sort_order END DESC NULLS LAST,
  CASE WHEN @sort::text = 'is_active'     AND @sort_order::text = 'asc'  THEN f.is_active END ASC,
  CASE WHEN @sort::text = 'is_active'     AND @sort_order::text = 'desc' THEN f.is_active END DESC,
  CASE WHEN @sort::text = 'last_login_at' AND @sort_order::text = 'asc'  THEN f.last_login_at END ASC,
  CASE WHEN @sort::text = 'last_login_at' AND @sort_order::text = 'desc' THEN f.last_login_at END DESC,
  CASE WHEN @sort::text = 'created_at'    AND @sort_order::text = 'asc'  THEN f.created_at END ASC,
  CASE WHEN @sort::text = 'created_at'    AND @sort_order::text = 'desc' THEN f.created_at END DESC,
  f.id ASC
LIMIT @page_limit OFFSET @page_offset;

-- SummarizeAdminUsers は ListAdminUsers と同じ絞り込みに対する総件数と
-- 最終更新日時を返す。total は 2.6、last_updated_at は 2.7 の ETag の材料。
--
-- **WHERE は ListAdminUsers と一字一句そろえる。** 片方だけ直すと、total が
-- items と食い違ったページャが出る。
--
-- **updated_at は actor と app_user の新しいほうを採る。** システムロールの
-- 変更は app_user の行だけを更新し（trg_app_user_updated）、actor.updated_at は
-- 動かない。actor だけを見ると、ロールを変えても ETag が変わらない。
--
-- name: SummarizeAdminUsers :one
SELECT
  count(*)                                                    AS total,
  COALESCE(max(GREATEST(a.updated_at, COALESCE(u.updated_at, a.updated_at))), 'epoch'::timestamptz)::timestamptz AS last_updated_at
FROM actor a
LEFT JOIN app_user u ON u.actor_id = a.id
LEFT JOIN role r ON r.key = u.system_role AND r.scope = 'system'
WHERE a.kind <> 'system'
  AND (@kind_filter::text = 'all' OR a.kind = @kind_filter::text)
  AND (@active_filter::text = 'all' OR a.is_active = (@active_filter::text = 'true'))
  AND (
    @q_pattern::text = ''
    OR a.display_name ILIKE @q_pattern::text
    OR u.email::text ILIKE @q_pattern::text
    OR r.display_name ILIKE @q_pattern::text
  );

-- ── ユーザー詳細・編集（ApiDesign.md 6.3〜6.8、手順13）───────────

-- GetAdminUser は GET /admin/users/:id の本体を引く（ApiDesign.md 6.3）。
--
-- **kind = 'user' に限る**（手順13a の判断）。6.3 の応答は version を持ち、
-- その列は app_user にしかない。app_user の行を持たないアクター
-- （エージェント・システム）を 200 で返すと、PATCH（6.4）の楽観ロックが
-- 成立しないものを画面に開かせることになる。エージェントの詳細は
-- 未実装で、列構成ごと設計する（DbDesign.md 8.2.1）。
--
-- したがって app_user は LEFT ではなく INNER JOIN であり、
-- **行が返らない＝404** となる（ApiDesign.md 1.2-5）。
--
-- name: GetAdminUser :one
SELECT
  a.id,
  a.kind,
  a.display_name,
  a.is_active,
  a.created_at,
  u.email,
  u.system_role,
  u.last_login_at,
  u.version,
  -- 確定済みの第2要素の件数（ApiDesign.md 6.3）。
  -- **件数だけを引く。** 画面が出すのも件数であり（GuiDesign.md 5.6.2）、
  -- 認証器の名前は他人の管理に要らない。**未確定の行は数えない。**
  (SELECT count(*) FROM user_mfa_credential mc
    WHERE mc.user_id = a.id AND mc.confirmed_at IS NOT NULL) AS mfa_credential_count,
  -- 登録済みのパスキーの件数（ApiDesign.md 6.3）。第2要素と同じく件数だけを引く。
  (SELECT count(*) FROM user_passkey pk WHERE pk.user_id = a.id) AS passkey_count
FROM actor a
JOIN app_user u ON u.actor_id = a.id
WHERE a.id = @actor_id AND a.kind = 'user';

-- ListUserIdentities は 6.3 の identities[] を引く。
--
-- **配列であることが IdP 連携（構想）をそのまま受け入れる**（ApiDesign.md 6.3、
-- DbDesign.md 6.2）。OIDC を足しても要素が1つ増えるだけで、応答の形は変わらない。
--
-- password_updated_at は local_credential の列で、ローカル以外のプロバイダでは
-- NULL になる。**LEFT JOIN にするのはそのため**で、INNER にすると
-- OIDC の identity が一覧から消える。
--
-- provider_type は auth_provider.type（DbDesign.md 6.2、7.1 のシード）。
-- 画面が「ローカルパスワード」と出すか IdP 名を出すかをこの値で決める。
--
-- name: ListUserIdentities :many
SELECT
  i.id,
  i.provider_key,
  p.type AS provider_type,
  i.subject,
  i.linked_at,
  i.last_used_at,
  c.password_updated_at
FROM user_identity i
JOIN auth_provider p ON p.key = i.provider_key
LEFT JOIN local_credential c ON c.identity_id = i.id
WHERE i.user_id = @user_id
ORDER BY p.sort_order, i.provider_key, i.id;

-- ListUserProjectMemberships は 6.3 の project_memberships[] を引く。
--
-- **アーカイブ済みプロジェクトも返す。** 除くと 6.1 の project_count
-- （project_member の行数）と件数が食い違う。
--
-- 並びは project.key の昇順。画面（GuiDesign.md 5.6.2）が縦に並べるだけで、
-- 利用者が並べ替える手段を持たないため、安定した順序を1つ決めておく。
--
-- name: ListUserProjectMemberships :many
SELECT
  p.id   AS project_id,
  p.key  AS project_key,
  p.name AS project_name,
  array_agg(pm.role_key ORDER BY r.sort_order, pm.role_key)::text[] AS roles,
  min(pm.joined_at)::timestamptz AS joined_at
FROM project_member pm
JOIN project p ON p.id = pm.project_id
JOIN role r ON r.key = pm.role_key
WHERE pm.actor_id = @actor_id
GROUP BY p.id, p.key, p.name
ORDER BY p.key;

-- ListUserSessions は 6.3 の sessions[]（**有効なセッション**）を引く。
--
-- 「有効」の条件は認証側（FindAccessTokenByHash を使う Authenticate）と
-- 揃える——失効しておらず、期限切れでもないもの。**token_type = 'session' に
-- 限る**のは、6.3 のブロックが GuiDesign.md 5.6.2 の「有効なセッション」で
-- あり、APIトークン（4.4）は別の話だからである。**4.4 の一覧は本人が
-- 自分で引くもの**で、条件も違う（あちらは期限切れを残す）。
--
-- expires_at が NULL のトークンは期限なし（4.5）。セッションには必ず入るが、
-- 条件から落ちないよう明示的に許す。
--
-- name: ListUserSessions :many
SELECT
  t.id,
  t.client_info,
  t.issued_at,
  t.last_used_at,
  t.expires_at
FROM access_token t
WHERE t.actor_id = @actor_id
  AND t.token_type = 'session'
  AND t.revoked_at IS NULL
  AND (t.expires_at IS NULL OR t.expires_at > now())
ORDER BY t.issued_at DESC;

-- CountActiveAdministrators は「最後のアドミニストレータ」の判定に使う
-- （ApiDesign.md 6.4 / 6.5 の last_administrator）。
--
-- **無効なアドミニストレータは数えない。** actor.is_active が false の
-- アクターは認証を通れず（Authenticate が is_active を見る）、管理者として
-- 「残っている」ことにならない。**6.4 と 6.5 はどちらもこの数え方である**
-- （手順13a で 6.5 の表現を 6.4 に揃えた。Design.md 6章の写しも同時に直した）。
--
-- 既存の CountAdministrators（pb admin create が「管理者が1人も居ないこと」の
-- 確認に使う）とは別に置く。あちらは is_active を見ない——初期化の判定では
-- 無効な管理者も「居る」に数えるべきであり、条件が違う。
--
-- name: CountActiveAdministrators :one
SELECT count(*)
FROM app_user u
JOIN actor a ON a.id = u.actor_id
WHERE u.system_role = 'pb_administrator' AND a.is_active;

-- ── 更新（ApiDesign.md 6.4）─────────────────────────────────

-- UpdateAdminUserProfile は PATCH /admin/users/:id の app_user 側を更新する。
--
-- **楽観ロックはこの1文だけが持つ**（2.8）。version は app_user にしかない列で
-- あり、actor 側（display_name / is_active）を変えただけでも version を +1 する。
-- **ユーザー1人につき version は1つ**という約束にしないと、actor だけを変えた
-- 直後に古い version でもう一度 PATCH が通ってしまう。したがって呼び出し側は
-- **どのフィールドを変えるときも必ずこの文を通す**こと。
--
-- 部分更新は sqlc.narg + COALESCE（UpdateProject と同じ）。email は
-- NOT NULL 列で NULL への更新は無く、「送られたか」を別に受ける必要はない。
-- **system_role はここでは変えない**——NULL（ロールなし）へ戻せる必要があり、
-- 必要権限も違う（ApiDesign.md 6.4.1。UpdateAdminUserSystemRole）。
--
-- 不一致・不在はどちらも 0 行になる。呼び出し側が行の有無を引いて
-- 409（conflict）と 404（not_found）を分ける。
--
-- name: UpdateAdminUserProfile :execrows
UPDATE app_user SET
  email       = COALESCE(sqlc.narg('email')::citext, email),
  version     = version + 1
WHERE actor_id = @actor_id AND version = @version;

-- UpdateAdminUserSystemRole は PUT /admin/users/:id/system-role の更新である
-- （ApiDesign.md 6.4.1）。**NULL を書ける**（システムロールを外す）ので COALESCE を使わない。
-- 楽観ロックは UpdateAdminUserProfile と同じ version で取る。
--
-- name: UpdateAdminUserSystemRole :execrows
UPDATE app_user SET
  system_role = sqlc.narg('system_role'),
  version     = version + 1
WHERE actor_id = @actor_id AND version = @version;

-- UpdateAdminUserActor は PATCH /admin/users/:id の actor 側を更新する。
--
-- display_name と is_active は actor の列である（DbDesign.md 6.2）。
-- **UpdateAdminUserProfile と同じトランザクションで呼ぶ**こと。片方だけ
-- 成功すると、表示名は変わったのに version が進んでいない状態が残る。
--
-- name: UpdateAdminUserActor :exec
UPDATE actor SET
  display_name = COALESCE(sqlc.narg('display_name'), display_name),
  is_active    = COALESCE(sqlc.narg('is_active'), is_active)
WHERE id = @actor_id;

-- UpdateLocalIdentitySubject はメール変更に user_identity.subject を追随させる。
--
-- **設計文書に無い操作だが、無いと当人がログインできなくなる**（手順13a の判断。
-- ApiDesign.md 6.4 へ追記する提案を出す）。ログインは
-- FindLocalLoginByEmail が `i.subject = u.email` で突き合わせており
-- （Design.md 6.2.1 手順2〜3）、app_user.email だけを変えるとこの結合が外れる。
--
-- **local プロバイダに限る。** OIDC/SAML の subject は IdP が払い出す識別子で
-- あり（DbDesign.md 6.2）、メールとは無関係に不変であるべきものである。
--
-- name: UpdateLocalIdentitySubject :exec
UPDATE user_identity
SET subject = @subject
WHERE user_id = @user_id AND provider_key = 'local';

-- AppUserExists は UpdateAdminUserProfile が 0 行だった理由を切り分ける。
--
-- 行が在れば version 不一致（409 conflict）、無ければ削除済み（404）。
-- 一律に 409 と返すと、消えたユーザーに「競合している」という誤った説明を返す。
--
-- name: AppUserExists :one
SELECT EXISTS (SELECT 1 FROM app_user WHERE actor_id = @actor_id);

-- ── 削除（ApiDesign.md 6.5）─────────────────────────────────

-- CountCommentsByAuthor は付け替えが要るかを判定する（DbDesign.md 6.7）。
--
-- comment.author_id は NOT NULL かつ ON DELETE RESTRICT である。**DBが
-- 「システムアクターへ付け替えてからでないと消せない」という順序を強制する。**
--
-- name: CountCommentsByAuthor :one
SELECT count(*) FROM comment WHERE author_id = @author_id;

-- FindDeletedUserActor は「削除されたユーザー」のシステムアクターを引く。
--
-- **display_name で引いている。** kind='system' のアクターに一意なキー列が
-- 無いためである（DbDesign.md 6.2 の actor には key に相当する列がない）。
-- システムアクターはこの1件しか作られないので成り立つが、
-- **システムアクターが増えるなら識別子を決める必要がある**
-- （DbDesign.md 10章「未解決の検討事項」）。
--
-- name: FindDeletedUserActor :one
SELECT id FROM actor
WHERE kind = 'system' AND display_name = @display_name
ORDER BY created_at, id
LIMIT 1;

-- CreateSystemActor はシステムアクターを1件作る。
--
-- **シードで先に置かず、最初に必要になった削除で作る**（手順13a の判断）。
-- コメントを持たない環境では、置いても一度も参照されないため。
--
-- name: CreateSystemActor :exec
INSERT INTO actor (id, kind, display_name) VALUES (@id, 'system', @display_name);

-- ReassignComments は投稿者を付け替える（DbDesign.md 6.7、ApiDesign.md 6.5）。
--
-- name: ReassignComments :execrows
UPDATE comment SET author_id = @new_author_id WHERE author_id = @old_author_id;

-- DeleteActorByID は物理削除（ApiDesign.md 6.5、DbDesign.md 4.6）。
--
-- app_user / user_identity / local_credential / access_token / project_member は
-- ON DELETE CASCADE で追従する。ticket.assignee_id は ON DELETE SET NULL の
-- ため**チケットは残る**（担当者不在のチケットは意味を持つ）。
--
-- **kind = 'user' に限る。** 6章が扱うのは人間のアカウントであり、
-- 万一システムアクターの ID を渡されても消さない。
--
-- name: DeleteActorByID :execrows
DELETE FROM actor WHERE id = @actor_id AND kind = 'user';

-- ── パスワードリセットとセッション失効（ApiDesign.md 6.6 / 6.7）──

-- FindLocalCredentialByActor はリセット対象の資格情報を引く。
--
-- 行が無い＝local_credential を持たない（IdP のみ。構想）で、
-- 6.6 はこれを 409 conflict と定める。
--
-- name: FindLocalCredentialByActor :one
SELECT c.identity_id
FROM user_identity i
JOIN local_credential c ON c.identity_id = i.id
WHERE i.user_id = @user_id AND i.provider_key = 'local';

-- ResetLocalCredential は 6.6 の更新を1文で行う。
--
-- **failed_attempts と locked_until も戻す**（6.6）。ロックされた利用者を
-- 救うのがこの操作の主な用途であり、パスワードだけ変えてロックが残ると
-- 目的を果たさない。password_updated_at を now() にするのは、6.3 の
-- identities[].password_updated_at が「最終更新」として画面に出るためである。
--
-- name: ResetLocalCredential :exec
UPDATE local_credential SET
  password_hash       = @password_hash,
  password_updated_at = now(),
  must_change         = @must_change,
  failed_attempts     = 0,
  locked_until        = NULL
WHERE identity_id = @identity_id;

-- RevokeActorSessions は 6.6 の「全セッションを失効」と 6.7 の本体。
--
-- **token_type で絞らない。** 6.7 が「エージェントのトークンにも適用される」と
-- 定めており、セッションだけを消すとAPIトークンで入り続けられる。
-- 失効済みの行は WHERE で落ちるので、revoked_at を上書きしない
-- （RevokeAccessToken と同じ扱い）。
--
-- 返す行数が「何本切ったか」で、監査ログの detail に入れる。
--
-- name: RevokeActorSessions :execrows
UPDATE access_token
SET revoked_at = now()
WHERE actor_id = @actor_id AND revoked_at IS NULL;

-- ── プロジェクトメンバーシップ（ApiDesign.md 6.8）───────────────

-- ── 所属のロールを丸ごと置き換える（ApiDesign.md 6.8 / 6.8.1）──
--
-- **2文で置き換える。** 足りないロールの行を足し（AddProjectMemberRoles）、外すロールの行を
-- 消す（RemoveProjectMemberRolesExcept）。**この順で呼ぶ**——足す行の joined_at を、既に居る
-- 人の最初の参加日に揃えるためである。先に消すと、ロールを全部入れ替えたときに参加日が
-- 今日へ動く（6.3 の joined_at が意味を失う）。同じトランザクションで呼ぶ。

-- name: RemoveProjectMemberRolesExcept :exec
DELETE FROM project_member
WHERE project_id = @project_id AND actor_id = @actor_id
  AND NOT (role_key = ANY(@keep_roles::text[]));

-- name: AddProjectMemberRoles :exec
INSERT INTO project_member (project_id, actor_id, role_key, joined_at)
SELECT @project_id, @actor_id, r.role_key,
       COALESCE((SELECT min(pm.joined_at) FROM project_member pm
                  WHERE pm.project_id = @project_id AND pm.actor_id = @actor_id), now())
FROM unnest(@roles::text[]) AS r(role_key)
ON CONFLICT (project_id, actor_id, role_key) DO NOTHING;

-- ListProjectMemberRoles は1人が1プロジェクトで持つロール（変更前の値と、付与の上限の判定に使う）。
--
-- name: ListProjectMemberRoles :many
SELECT pm.role_key
FROM project_member pm
JOIN role r ON r.key = pm.role_key
WHERE pm.project_id = @project_id AND pm.actor_id = @actor_id
ORDER BY r.sort_order, pm.role_key;

-- GetProjectMembership は PUT の 200 応答（6.3 の要素と同形）を引く。
--
-- 更新と同じトランザクションから読む。別トランザクションで読むと、
-- 返した roles が既に古いことがありうる（UpdateProject と同じ考え方）。
--
-- name: GetProjectMembership :one
SELECT
  p.id   AS project_id,
  p.key  AS project_key,
  p.name AS project_name,
  array_agg(pm.role_key ORDER BY r.sort_order, pm.role_key)::text[] AS roles,
  min(pm.joined_at)::timestamptz AS joined_at
FROM project_member pm
JOIN project p ON p.id = pm.project_id
JOIN role r ON r.key = pm.role_key
WHERE pm.project_id = @project_id AND pm.actor_id = @actor_id
GROUP BY p.id, p.key, p.name;

