// 対象のユーザーによって必要権限が変わるルートの認可（Design.md 6.4.4、ApiDesign.md 6章の前書き）。
package middleware

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/boyaki-machine/project-backyard/server/internal/auth"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// UserIDURLParam はユーザー個別のルートが対象を受け取る URL パラメータの名前である。
const UserIDURLParam = "id"

// RequireUserMaintainable は、対象のユーザー（URL の {id}）が pb_administrator のとき
// permission（user.role.assign）を併せて求める。
//
//	r.With(middleware.RequirePermission(q, "user.manage"),
//	       middleware.RequireUserMaintainable(q, "user.role.assign")).
//	  Post("/admin/users/{id}/password-reset", h.resetUserPassword)
//
// **昇格の経路を断つためのものである**（Design.md 6.4.3）。pb_operator は user.manage を
// 持つが、管理者のパスワードや第2要素を作り替えられれば、その管理者としてログインできる。
//
// **判定をハンドラへ置かない。** 対象の1行を読めば決まり、routes.go を眺めて
// 「管理者を触るには何が要るか」が読めるようにしておく（Design.md 6.4.4）。
//
// **対象が見つからなければ素通しする。** 404 はハンドラが返す（存在しない・
// エージェントを区別しない。ApiDesign.md 6.3）。ここで 404 を返すと、
// ルートごとに応答の作り方が二重になる。
//
// **RequirePermission の後に置くこと。** user.manage を持たない呼び出し元に、
// 対象が管理者かどうかで応答を変えて見せない。
func RequireUserMaintainable(q gen.Querier, permission string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p := requirePrincipal(w, r, fmt.Sprintf("RequireUserMaintainable(%s)", permission))
			if p == nil {
				return
			}

			id := chi.URLParam(r, UserIDURLParam)
			if id == "" {
				apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(
					fmt.Errorf("RequireUserMaintainable(%s) のルートに {%s} が無い", permission, UserIDURLParam)))
				return
			}

			target, err := q.GetAdminUser(r.Context(), id)
			if errors.Is(err, pgx.ErrNoRows) {
				next.ServeHTTP(w, r)
				return
			}
			if err != nil {
				apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(
					fmt.Errorf("対象のユーザー %q を読めない: %w", id, err)))
				return
			}
			if target.SystemRole.String != auth.SystemRoleAdministrator {
				next.ServeHTTP(w, r)
				return
			}

			permissions, ctx, err := SystemPermissions(r.Context(), q, p)
			if err != nil {
				apierr.Write(w, r, apierr.New(apierr.InternalError).WithCause(err))
				return
			}
			r = r.WithContext(ctx)

			if !auth.HasPermission(permissions, permission) {
				recordPermissionDenied(r, q, permission, "", "", "対象がアドミニストレータである")
				apierr.Write(w, r, apierr.New(apierr.Forbidden).
					WithMessage("アドミニストレータの保守はアドミニストレータが行います").
					WithCause(fmt.Errorf("対象 %q は pb_administrator で、%q を持たない", id, permission)))
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// DenyForbidden は 403 forbidden を返し、permission.denied を記録する。
//
// ハンドラが本文の値で必要権限を判定するとき（ApiDesign.md 6.2 の system_role）に使う。
// ミドルウェアと同じ記録を残し、拒否の監査が経路によって欠けないようにする（Design.md 6.4.5）。
func DenyForbidden(w http.ResponseWriter, r *http.Request, q gen.Querier, permission, message string) {
	recordPermissionDenied(r, q, permission, "", "", "権限が足りない")
	apierr.Write(w, r, apierr.New(apierr.Forbidden).WithMessage(message).
		WithCause(fmt.Errorf("必要な権限 %q を持たない", permission)))
}
