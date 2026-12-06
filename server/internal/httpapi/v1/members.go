// プロジェクトの所属（ロールの付与・剥奪）の共通部分（ApiDesign.md 6.8 / 6.8.1）。
//
// **同一の状態を2経路で変える**——管理者側の口（users_memberships.go）と、
// プロジェクト側の口（project_members.go）。6.8 が「内部実装は共通の1関数に集約する」と
// 定めるので、ロールの検証・置き換え・キャッシュの無効化・監査はここに1つだけ置く。
// 違いは**付与の上限**（Design.md 6.4.3）を掛けるかどうかだけで、それは呼び出し側が行う。
package v1

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/boyaki-machine/project-backyard/server/internal/audit"
	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// 付与の上限の例外に名前で出てくる2つのロール（Design.md 6.4.3、DbDesign.md 6.36）。
//
// **ロールの権限はデータ（role_permission）で決まる**が、「オーナーは評価者を付けられる」は
// 権限の包含では表せない規則なので、キーを名指しする。
const (
	roleProjectOwner     = "project_owner"
	roleProjectEvaluator = "project_evaluator"
)

// membershipRequest は 6.8 / 6.8.1 の PUT のリクエスト本体。
//
// **roles はそのプロジェクトで持つロールの全体であり、丸ごと置き換える。**
type membershipRequest struct {
	Roles []string `json:"roles"`
}

// parseMemberRoles は roles を検証し、重複を除いて返す。
//
// **1件以上**（外すのは DELETE）。**ロールの妥当性はDBに問い合わせる**（IsProjectScopedRole）
// ——Go 側にロールの一覧を書き写すと、シード（DbDesign.md 7.3 / 6.36）と二重管理になる。
func parseMemberRoles(ctx context.Context, q gen.Querier, in []string) ([]string, error) {
	if len(in) == 0 {
		return nil, apierr.New(apierr.ValidationFailed).WithDetails(apierr.Detail{
			Field: "roles", Code: "required",
			Message: "プロジェクトロールを1つ以上指定してください（外すときは削除します）",
		})
	}
	out := make([]string, 0, len(in))
	for _, role := range in {
		if slices.Contains(out, role) {
			continue
		}
		valid, err := q.IsProjectScopedRole(ctx, role)
		if err != nil {
			return nil, fmt.Errorf("ロール %q を確認できない: %w", role, err)
		}
		if !valid {
			return nil, apierr.New(apierr.ValidationFailed).WithDetails(apierr.Detail{
				Field: "roles", Code: "invalid",
				Message: fmt.Sprintf("プロジェクトロール %q は正しくありません", role),
			})
		}
		out = append(out, role)
	}
	return out, nil
}

// applyMemberRoles は actorID のそのプロジェクトでのロールを roles に置き換える。
// roles が空なら所属から外す。変更前のロールを返す。
//
// **joined_at は最初の参加日のまま動かさない**（行を消して入れ直さず、足す行も最初の参加日に揃える）。変わったときだけ
// 権限キャッシュを捨て（Design.md 6.4.5）、監査 role.change を書く——空振りを記録すると
// 本当の変更が埋もれる。**評価者の付与・剥奪もここで残る**（ApiDesign.md 6.8）。
func applyMemberRoles(
	ctx context.Context, q gen.Querier, rec *audit.Recorder,
	projectID, projectKey, actorID, email string, roles []string,
) ([]string, error) {
	before, err := q.ListProjectMemberRoles(ctx, gen.ListProjectMemberRolesParams{
		ProjectID: projectID, ActorID: actorID,
	})
	if err != nil {
		return nil, fmt.Errorf("今のロールを読めない: %w", err)
	}
	if roles == nil {
		roles = []string{}
	}
	if sameRoleSet(before, roles) {
		return before, nil
	}

	// **足してから外す**（user.sql）。足す行の joined_at を最初の参加日に揃えるため。
	if len(roles) > 0 {
		if err := q.AddProjectMemberRoles(ctx, gen.AddProjectMemberRolesParams{
			ProjectID: projectID, ActorID: actorID, Roles: roles,
		}); err != nil {
			return nil, fmt.Errorf("ロールを足せない: %w", err)
		}
	}
	if err := q.RemoveProjectMemberRolesExcept(ctx, gen.RemoveProjectMemberRolesExceptParams{
		ProjectID: projectID, ActorID: actorID, KeepRoles: roles,
	}); err != nil {
		return nil, fmt.Errorf("ロールを外せない: %w", err)
	}

	// **メンバーシップは実効権限の第2層である**（Design.md 6.4.1）。
	if err := q.InvalidateActorPermissionCache(ctx, actorID); err != nil {
		return nil, fmt.Errorf("権限キャッシュを無効化できない: %w", err)
	}

	after, err := q.ListProjectMemberRoles(ctx, gen.ListProjectMemberRolesParams{
		ProjectID: projectID, ActorID: actorID,
	})
	if err != nil {
		return nil, fmt.Errorf("変更後のロールを読めない: %w", err)
	}
	if err := rec.Record(ctx, q, audit.Entry{
		Action: audit.RoleChange,
		Result: audit.Success,
		// **対象は app_user ではなく project_member。** 変えたのはユーザーの
		// 属性ではなく、ユーザーとプロジェクトの結び付きである。
		TargetType: "project_member",
		TargetID:   actorID,
		Detail: map[string]any{
			"email":       email,
			"project_key": projectKey,
			"roles":       map[string]any{"before": before, "after": after},
		},
	}); err != nil {
		return nil, err
	}
	return before, nil
}

// sameRoleSet は2つのロールの集合が等しいかを返す（並びは問わない）。
func sameRoleSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for _, r := range a {
		if !slices.Contains(b, r) {
			return false
		}
	}
	return true
}

// rolesPermissions は複数のロールのこのプロジェクトでの権限の和集合を返す（Design.md 6.4.1 の
// 左辺第2項。表の調整を反映したもの。6.4.7）。
func rolesPermissions(ctx context.Context, q gen.Querier, projectID string, roles []string) ([]string, error) {
	var out []string
	for _, role := range roles {
		perms, err := q.ListProjectRolePermissions(ctx, gen.ListProjectRolePermissionsParams{
			ProjectID: projectID, RoleKey: role,
		})
		if err != nil {
			return nil, fmt.Errorf("プロジェクトロール %q の権限を読めない: %w", role, err)
		}
		out = append(out, perms...)
	}
	return out, nil
}

// checkGrantLimit は付与の上限を判定する（Design.md 6.4.3、ApiDesign.md 6.8.1）。
//
// **変える前後で増えるロールと減るロールのそれぞれについて、そのロールの権限が呼び出し元の
// このプロジェクトでの実効権限に含まれるか**を見る。**例外：オーナーは評価者を付与・剥奪できる。**
// 付けられないロールがあれば 403 を返し、message にその表示名を出す。
func checkGrantLimit(
	ctx context.Context, q gen.Querier, caller *auth.ProjectAuthz, before, after []string,
) error {
	changed := make([]string, 0)
	for _, r := range before {
		if !slices.Contains(after, r) {
			changed = append(changed, r)
		}
	}
	for _, r := range after {
		if !slices.Contains(before, r) {
			changed = append(changed, r)
		}
	}

	var denied []string
	for _, role := range changed {
		if role == roleProjectEvaluator && slices.Contains(caller.Roles, roleProjectOwner) {
			continue
		}
		// **ロールの権限はこのプロジェクトでのもの**（表の調整を反映したもの。Design.md 6.4.7）。
		perms, err := q.ListProjectRolePermissions(ctx, gen.ListProjectRolePermissionsParams{
			ProjectID: caller.ProjectID, RoleKey: role,
		})
		if err != nil {
			return fmt.Errorf("プロジェクトロール %q の権限を読めない: %w", role, err)
		}
		for _, perm := range perms {
			if !auth.HasPermission(caller.Permissions, perm) {
				denied = append(denied, role)
				break
			}
		}
	}
	if len(denied) == 0 {
		return nil
	}

	names, err := roleDisplayNames(ctx, q, denied)
	if err != nil {
		return err
	}
	return apierr.New(apierr.Forbidden).
		WithMessage(fmt.Sprintf("あなたが持たない権限を含むため、次のロールを付けたり外したりできません: %s",
			strings.Join(names, "・"))).
		WithCause(fmt.Errorf("付与の上限を超える: %v", denied))
}

// roleDisplayNames はロールのキーを表示名に変える（画面に出す message のため）。
func roleDisplayNames(ctx context.Context, q gen.Querier, keys []string) ([]string, error) {
	roles, err := q.ListRoles(ctx, "project")
	if err != nil {
		return nil, fmt.Errorf("ロールの一覧を読めない: %w", err)
	}
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		name := k
		for _, r := range roles {
			if r.Key == k {
				name = r.DisplayName
				break
			}
		}
		out = append(out, name)
	}
	return out, nil
}
