// システムロールの変更（ApiDesign.md 6.4.1）。
//
//	PUT /api/v1/admin/users/:id/system-role  必要権限 user.role.assign・If-Match 必須
//
// **PATCH（6.4）から切り出した口である。** 必要権限が違う——user.manage を持つ
// pb_operator が、自分や他人をアドミニストレータへ上げられないようにするため
// （Design.md 6.4.3）。値は NULL（システムロールなし）へも戻せる。
package v1

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/boyaki-machine/project-backyard/server/internal/audit"
	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/middleware"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// updateSystemRoleRequest は 6.4.1 のリクエスト本体。
//
// **キーの有無と null を区別する。** null は「外す」という明示の値であり、
// 省略（422）と取り違えると、送り忘れでロールが消える。
type updateSystemRoleRequest struct {
	SystemRole json.RawMessage `json:"system_role"`
}

// putUserSystemRole は PUT /api/v1/admin/users/:id/system-role を処理する。
func (h *handler) putUserSystemRole(w http.ResponseWriter, r *http.Request) {
	p, id, ok := h.adminUserContext(w, r, "PUT /admin/users/{id}/system-role")
	if !ok {
		return
	}

	var req updateSystemRoleRequest
	if e := decodeJSON(r, &req); e != nil {
		apierr.Write(w, r, e)
		return
	}
	version, versionErr := parseIfMatch(r)
	role, roleErr := parseSystemRoleField(req.SystemRole)
	if e := mergeValidationErrors(versionErr, roleErr); e != nil {
		apierr.Write(w, r, e)
		return
	}

	ctx := r.Context()
	rec := audit.FromRequest(r)

	var view userDetailView
	err := h.tx.RunInTx(ctx, func(q gen.Querier) error {
		cur, err := q.GetAdminUser(ctx, id)
		if err != nil {
			return err
		}
		before := textPtr(cur.SystemRole)
		changed := !sameRole(before, role)

		if changed {
			// **自分自身のロールは変えない**（6.4.1）。管理者が自分を降格して
			// 誰も管理できなくなるのを防ぐ。
			if cur.ID == p.ActorID {
				return apierr.New(apierr.SelfModificationForbidden).
					WithMessage("自分自身のロールは変更できません。他のアドミニストレータに依頼してください")
			}
			if err := guardLastAdministrator(ctx, q, cur); err != nil {
				return err
			}
		}

		// **値が変わらなければ何も書かない**（6.4.1）。ただし version の照合は
		// 省かない——古い画面から送られた要求を、変化が無いからと通さない。
		if !changed {
			if cur.Version != version {
				return errVersionConflict
			}
			view, err = buildUserDetail(ctx, q, id)
			return err
		}

		rows, err := q.UpdateAdminUserSystemRole(ctx, gen.UpdateAdminUserSystemRoleParams{
			SystemRole: nargText(role),
			ActorID:    id,
			Version:    version,
		})
		if err != nil {
			return fmt.Errorf("システムロールを更新できない: %w", err)
		}
		if rows == 0 {
			return classifyUserUpdateMiss(ctx, q, id)
		}

		// **ロールを変えたら権限キャッシュを捨てる**（Design.md 6.4.5）。
		// 消せなかったまま成功を返すと、降格したはずの利用者が TTL の間だけ
		// 旧権限で動く。したがって失敗は業務処理ごと失敗させる。
		if err := q.InvalidateActorPermissionCache(ctx, id); err != nil {
			return fmt.Errorf("権限キャッシュを無効化できない: %w", err)
		}

		if err := rec.Record(ctx, q, audit.Entry{
			Action:     audit.RoleChange,
			Result:     audit.Success,
			TargetType: "app_user",
			TargetID:   id,
			Detail: map[string]any{
				"system_role": map[string]any{"before": before, "after": role},
			},
		}); err != nil {
			return err
		}

		view, err = buildUserDetail(ctx, q, id)
		return err
	})
	if err != nil {
		writeUserUpdateError(w, r, id, nil, err)
		return
	}

	WriteJSON(w, http.StatusOK, view)
}

// parseSystemRoleField は 6.4.1 の system_role を読む。null は nil（外す）を返す。
func parseSystemRoleField(raw json.RawMessage) (*string, *apierr.Error) {
	if len(raw) == 0 {
		return nil, apierr.New(apierr.ValidationFailed).WithDetails(apierr.Detail{
			Field: "system_role", Code: "required",
			Message: "system_role を指定してください（外すときは null）",
		})
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, nil
	}
	var role string
	if err := json.Unmarshal(raw, &role); err != nil {
		return nil, apierr.New(apierr.ValidationFailed).WithDetails(apierr.Detail{
			Field: "system_role", Code: "invalid",
			Message: "system_role は文字列か null で指定してください",
		})
	}
	if d := validateSystemRole(role); d != nil {
		return nil, apierr.New(apierr.ValidationFailed).WithDetails(*d)
	}
	return &role, nil
}

// validateSystemRole はシステムロールのキーを検証する（DbDesign.md 6.35 の CHECK 制約と同じ値域）。
func validateSystemRole(role string) *apierr.Detail {
	switch role {
	case systemRoleOperator, systemRoleAdministrator:
		return nil
	}
	return &apierr.Detail{
		Field: "system_role", Code: "invalid",
		Message: "system_role は pb_operator・pb_administrator・null のいずれかで指定してください",
	}
}

// sameRole は2つのシステムロール（nil はロールなし）が同じかを返す。
func sameRole(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// hasSystemPermission は呼び出し元がシステムロールの層で permission を持つかを返す。
//
// **本文の値で必要権限が変わるときだけ使う**（ApiDesign.md 6.2 の system_role）。
// それ以外はルート定義に宣言する（Design.md 6.4.4）。
func (h *handler) hasSystemPermission(r *http.Request, permission string) (bool, context.Context, error) {
	p := auth.PrincipalFromContext(r.Context())
	if p == nil {
		return false, r.Context(), fmt.Errorf("認証ミドルウェアを通っていない")
	}
	perms, ctx, err := middleware.SystemPermissions(r.Context(), h.q, p)
	if err != nil {
		return false, r.Context(), err
	}
	return auth.HasPermission(perms, permission), ctx, nil
}
