// プロジェクト側の所属の口（ApiDesign.md 6.8.1）。
//
//	GET    /api/v1/projects/:key/member-candidates?q=  追加できる人を探す
//	PUT    /api/v1/projects/:key/members/:actor_id    ロールを丸ごと置き換える
//	DELETE /api/v1/projects/:key/members/:actor_id    所属から外す
//
// **必要権限は project.membership.manage（プロジェクトの層。オーナーと PM）**で、ルート定義に
// 宣言する。**PUT / DELETE には付与の上限を掛ける**（Design.md 6.4.3）。送った値で決まる
// 判定なのでハンドラが行う（Design.md 6.4.4 の表）。状態の変更そのものは管理者側の口と
// 共通の applyMemberRoles（members.go）である。
package v1

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/boyaki-machine/project-backyard/server/internal/audit"
	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// memberCandidateView は member-candidates の1要素。
type memberCandidateView struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
}

// listMemberCandidates は GET /projects/:key/member-candidates を処理する。
//
// **q は必須。** 名簿を丸ごと引かせない——PM に要るのは「加えたい人を見つける」ことで、
// 全利用者の一覧ではない（ApiDesign.md 6.8.1）。
func (h *handler) listMemberCandidates(w http.ResponseWriter, r *http.Request) {
	a := auth.ProjectAuthzFromContext(r.Context(), chi.URLParam(r, "key"))
	if a == nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(errors.New("member-candidates が認可ミドルウェアを通っていない")))
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		apierr.Write(w, r, apierr.New(apierr.ValidationFailed).WithDetails(apierr.Detail{
			Field: "q", Code: "required", Message: "名前かメールアドレスの一部を入力してください",
		}))
		return
	}
	rows, err := h.q.ListMemberCandidates(r.Context(), gen.ListMemberCandidatesParams{
		QPattern: likePattern(q), ProjectID: a.ProjectID,
	})
	if err != nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(fmt.Errorf("候補を引けない: %w", err)))
		return
	}
	items := make([]memberCandidateView, 0, len(rows))
	for _, row := range rows {
		items = append(items, memberCandidateView{ID: row.ID, DisplayName: row.DisplayName, Email: row.Email})
	}
	WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

// putProjectMember は PUT /projects/:key/members/:actor_id を処理する。
// 応答は 5.4 の members[] の1要素。
func (h *handler) putProjectMember(w http.ResponseWriter, r *http.Request) {
	var req membershipRequest
	if e := decodeJSON(r, &req); e != nil {
		apierr.Write(w, r, e)
		return
	}
	h.changeProjectMember(w, r, &req)
}

// deleteProjectMember は DELETE /projects/:key/members/:actor_id を処理する。
// 持つロールをすべて外す。**元から居なくても 204**（冪等）。
func (h *handler) deleteProjectMember(w http.ResponseWriter, r *http.Request) {
	h.changeProjectMember(w, r, nil)
}

// changeProjectMember は PUT（req あり）と DELETE（req が nil）の共通部分。
func (h *handler) changeProjectMember(w http.ResponseWriter, r *http.Request, req *membershipRequest) {
	key := chi.URLParam(r, "key")
	actorID := chi.URLParam(r, "actor_id")
	caller := auth.ProjectAuthzFromContext(r.Context(), key)
	if caller == nil || h.tx == nil {
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(errors.New("所属の口が認可ミドルウェアかトランザクションを通っていない")))
		return
	}

	ctx := r.Context()
	rec := audit.FromRequest(r)

	var view *projectMemberView
	err := h.tx.RunInTx(ctx, func(q gen.Querier) error {
		// **対象は人間のユーザーだけ**（6.8.1）。エージェント・システムは 404。
		target, err := q.GetAdminUser(ctx, actorID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierr.New(apierr.NotFound).WithMessage("ユーザーが見つかりません")
		}
		if err != nil {
			return fmt.Errorf("ユーザー %q を引けない: %w", actorID, err)
		}

		var roles []string
		if req != nil {
			if roles, err = parseMemberRoles(ctx, q, req.Roles); err != nil {
				return err
			}
		}
		before, err := q.ListProjectMemberRoles(ctx, gen.ListProjectMemberRolesParams{
			ProjectID: caller.ProjectID, ActorID: actorID,
		})
		if err != nil {
			return fmt.Errorf("今のロールを読めない: %w", err)
		}
		if err := checkGrantLimit(ctx, q, caller, before, roles); err != nil {
			return err
		}
		if _, err := applyMemberRoles(ctx, q, rec, caller.ProjectID, key, actorID, target.Email, roles); err != nil {
			return err
		}
		if req == nil {
			return nil
		}

		members, err := q.ListProjectMembers(ctx, caller.ProjectID)
		if err != nil {
			return fmt.Errorf("メンバーを読めない: %w", err)
		}
		for _, m := range members {
			if m.ActorID != actorID {
				continue
			}
			v := projectMemberView{
				ActorID: m.ActorID, Kind: m.Kind, DisplayName: m.DisplayName,
				Email: textPtr(m.Email), Roles: m.Roles, JoinedAt: Time(m.JoinedAt),
			}
			view = &v
		}
		if view == nil {
			return fmt.Errorf("付与したメンバー %q が読み戻せない", actorID)
		}
		return nil
	})
	if err != nil {
		var apiErr *apierr.Error
		if errors.As(err, &apiErr) {
			apierr.Write(w, r, apiErr)
			return
		}
		apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(err))
		return
	}

	if req == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	WriteJSON(w, http.StatusOK, view)
}
