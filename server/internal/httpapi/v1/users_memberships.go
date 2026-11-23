// ユーザー管理API（ApiDesign.md 6章）のうち、プロジェクトメンバーシップ。
//
//	PUT    /api/v1/admin/users/:id/memberships/:project_key  6.8
//	DELETE /api/v1/admin/users/:id/memberships/:project_key  6.8
//
// `GuiDesign.md` 5.6.2 の「プロジェクトごとの権限」ブロックに対応する。
//
// **プロジェクト側からも同じ操作ができる**（6.8.1。project_members.go）。6.8 は
// 「同一の状態を2経路で変更することになるため、内部実装は共通の1関数に集約する」と
// 定めるので、両方とも applyMemberRoles（members.go）を呼ぶ。
package v1

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/boyaki-machine/project-backyard/server/internal/audit"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/middleware"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// putUserMembership は PUT /admin/users/:id/memberships/:project_key を
// 処理する（ApiDesign.md 6.8）。
//
// **roles でそのプロジェクトのロールを丸ごと置き換える（冪等）。** 残したロールの
// joined_at は動かない。**付与の上限は掛けない**——pb_operator がプロジェクトの権限を
// 持たずに保守する口である（Design.md 6.4.3）。上限を掛けるのはプロジェクト側の口
// （6.8.1。project_members.go）。**内部は applyMemberRoles を共有する。**
//
// 応答は 6.3 の project_memberships[] の要素と同形（200）。画面が
// 一覧を取り直さずにその行を差し替えられるようにするためである
// （GuiDesign.md 6.4「サーバ応答で画面の値を更新する」）。
func (h *handler) putUserMembership(w http.ResponseWriter, r *http.Request) {
	const route = "PUT /admin/users/{id}/memberships/{key}"

	_, id, ok := h.adminUserContext(w, r, route)
	if !ok {
		return
	}
	key, ok := membershipProjectKey(w, r, route)
	if !ok {
		return
	}

	var req membershipRequest
	if e := decodeJSON(r, &req); e != nil {
		apierr.Write(w, r, e)
		return
	}

	ctx := r.Context()
	rec := audit.FromRequest(r)

	var view userMembershipView
	err := h.tx.RunInTx(ctx, func(q gen.Querier) error {
		cur, err := q.GetAdminUser(ctx, id)
		if err != nil {
			return err
		}
		projectID, err := resolveMembershipProject(ctx, q, key)
		if err != nil {
			return err
		}
		roles, e := parseMemberRoles(ctx, q, req.Roles)
		if e != nil {
			return e
		}
		if _, err := applyMemberRoles(ctx, q, rec, projectID, key, id, cur.Email, roles); err != nil {
			return err
		}

		row, err := q.GetProjectMembership(ctx, gen.GetProjectMembershipParams{
			ProjectID: projectID,
			ActorID:   id,
		})
		if err != nil {
			return fmt.Errorf("メンバーシップを読めない: %w", err)
		}
		view = newUserMembershipView(
			row.ProjectID, row.ProjectKey, row.ProjectName, row.Roles, row.JoinedAt,
		)
		return nil
	})
	if err != nil {
		writeUserUpdateError(w, r, id, nil, err)
		return
	}

	WriteJSON(w, http.StatusOK, view)
}

// deleteUserMembership は DELETE /admin/users/:id/memberships/:project_key を
// 処理する（ApiDesign.md 6.8）。持つロールをすべて外す。
//
// **元から居なくても 204**。削除は冪等な操作であり、何度呼んでも
// 「メンバーではない」状態に収束する。ただし**監査は実際に消えたときだけ
// 書く**（空振りを記録すると本当の剥奪が埋もれる。setProjectStatus と同じ方針）。
func (h *handler) deleteUserMembership(w http.ResponseWriter, r *http.Request) {
	const route = "DELETE /admin/users/{id}/memberships/{key}"

	_, id, ok := h.adminUserContext(w, r, route)
	if !ok {
		return
	}
	key, ok := membershipProjectKey(w, r, route)
	if !ok {
		return
	}

	ctx := r.Context()
	rec := audit.FromRequest(r)

	err := h.tx.RunInTx(ctx, func(q gen.Querier) error {
		cur, err := q.GetAdminUser(ctx, id)
		if err != nil {
			return err
		}
		projectID, err := resolveMembershipProject(ctx, q, key)
		if err != nil {
			return err
		}
		_, err = applyMemberRoles(ctx, q, rec, projectID, key, id, cur.Email, nil)
		return err
	})
	if err != nil {
		writeUserUpdateError(w, r, id, nil, err)
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// resolveMembershipProject はプロジェクトキーを ID に変える。
//
// **存在しないキーは 404**（ApiDesign.md 1.2-5）。ここは user.manage を
// 持つアドミニストレータしか通らないため、5.4 のような「見えないから 404」の
// 判断は要らない——単に無いものが無い。
func resolveMembershipProject(ctx context.Context, q gen.Querier, key string) (string, error) {
	projectID, err := q.FindProjectIDByKey(ctx, key)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", apierr.New(apierr.NotFound).
			WithMessage(fmt.Sprintf("プロジェクト %s が見つかりません", key)).
			WithCause(fmt.Errorf("プロジェクト %q が見つからない", key))
	}
	if err != nil {
		return "", fmt.Errorf("プロジェクト %q を引けない: %w", key, err)
	}
	return projectID, nil
}

// membershipProjectKey は {key} を取り出す。
//
// **プロジェクト系のミドルウェアと同じパラメータ名を使う**
// （middleware.ProjectKeyURLParam）。/admin/users 配下では
// RequireProjectPermission を通さないが、名前を揃えておけば
// 「このセグメントはプロジェクトキーである」と読める。
func membershipProjectKey(w http.ResponseWriter, r *http.Request, route string) (string, bool) {
	key := chi.URLParam(r, middleware.ProjectKeyURLParam)
	if key == "" {
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(fmt.Errorf("%s のルートに {%s} が無い", route, middleware.ProjectKeyURLParam)))
		return "", false
	}
	return key, true
}
