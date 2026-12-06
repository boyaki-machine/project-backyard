// DELETE /api/v1/projects/{key}/tickets/{seq}（ApiDesign.md 9.5.3）。
//
// **物理削除である**（DbDesign.md 4.6 の既定）。204 No Content。
//
// **部分木ごと消す**（9.5.3）。そのチケットと全子孫を、1つのトランザクションで
// 1文で消す。ticket.parent_id は ON DELETE SET NULL のままで（DDL を変えない）、
// 子孫は削除の前にここで引く——消えるチケットごとに activity を書くため、id が要る。
// 確認ダイアログ（GuiDesign.md 6.3）が配下の件数を出し、配下があれば ID の入力を
// 求める。件数は 9.2.1 の parent で数える——そのための API は別に置かない。
//
// **activity は消さず、消えたチケットごとに action='delete' を1行足す**（9.5.3）。activity.entity_id は
// 多相参照で FK を持てず（DbDesign.md 6.8）、9.13.2 は「削除されたチケットの行は
// entity_seq / entity_title が null になる」と定めている。**残る前提の設計**であり、
// 消すと手順19 のダッシュボード「最近の動き」から削除が読めなくなる。
//
// **If-Match を要求しない。** 2.8 が求めるのは「編集内容が失われる更新」であり、
// 削除には失われる編集内容が無い。9.5.3 も要求していない。
package v1

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/boyaki-machine/project-backyard/server/internal/activity"
	"github.com/boyaki-machine/project-backyard/server/internal/httpapi/apierr"
	"github.com/boyaki-machine/project-backyard/server/internal/store/gen"
)

// deleteTicket はチケットを部分木ごと物理削除する（9.5.3）。
func (h *handler) deleteTicket(w http.ResponseWriter, r *http.Request) {
	_, _, projectID, ok := projectScopeContext(w, r, h.q,
		"DELETE /projects/{key}/tickets/{seq}")
	if !ok {
		return
	}

	seq, seqErr := ticketSeqParam(r)
	if seqErr != nil {
		apierr.Write(w, r, seqErr)
		return
	}

	ctx := r.Context()
	rec := activity.FromRequest(r)
	var notFound *apierr.Error

	err := h.tx.RunInTx(ctx, func(q gen.Querier) error {
		if err := q.LockWorkProject(ctx, projectID); err != nil {
			return err
		}
		// **削除の前に id を引く。** activity.entity_id はチケットの ULID で
		// あり（seq ではない）、行が消えた後では引けない。
		ticketID, err := q.FindTicketIDBySeq(ctx, gen.FindTicketIDBySeqParams{
			ProjectID: projectID, Seq: seq,
		})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				notFound = ticketNotFound(seq)
				return errTicketReference
			}
			return fmt.Errorf("チケット %d を読めない: %w", seq, err)
		}

		// 消える範囲（自分と全子孫）。**根を先頭に置く**——activity は根から書く。
		subtree, err := q.ListTicketSubtreeIDs(ctx, ticketID)
		if err != nil {
			return fmt.Errorf("チケット %d の配下を読めない: %w", seq, err)
		}
		ids := rootFirst(ticketID, subtree)

		// **履歴を先に書く。** activity.actor_id は actor への FK を持つが
		// entity_id は持たないので順序の制約は無い。ただし削除を先に行うと、
		// 記録に失敗したときロールバックで戻すものが増える。
		for _, id := range ids {
			if err := rec.Record(ctx, q, activity.Entry{
				ProjectID:  projectID,
				EntityType: activity.EntityTicket,
				EntityID:   id,
				Action:     activity.Delete,
			}); err != nil {
				return err
			}
		}

		// 作業記録の配分先のうち、**部分木の外に残るもの**だけを計算し直す。
		// 消えるチケットを計算し直しても、行ごと消えるので意味が無い。
		affected, err := workDeletionAffected(ctx, q, ids)
		if err != nil {
			return err
		}
		rows, err := q.DeleteTickets(ctx, gen.DeleteTicketsParams{
			ProjectID: projectID, Ids: ids,
		})
		if err != nil {
			return fmt.Errorf("チケット %d を削除できない: %w", seq, err)
		}
		if rows == 0 {
			// 直前に id を引けているので、ここへ来るのは同時削除だけである。
			notFound = ticketNotFound(seq)
			return errTicketReference
		}
		for _, id := range affected {
			if err := recalculateEffort(ctx, q, id); err != nil {
				return err
			}
		}
		return nil
	})

	switch {
	case notFound != nil:
		apierr.Write(w, r, notFound)
		return
	case err != nil:
		apierr.Write(w, r, apierr.New(apierr.InternalError).
			WithCause(fmt.Errorf("チケット %d を削除できない: %w", seq, err)))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// rootFirst は部分木の id を、根を先頭にして返す（ListTicketSubtreeIDs は id 順）。
// 根が含まれていなければ（引いた直後に消された等）先頭に足す——削除の文が
// 0件を返し、404 で終わる。
func rootFirst(root string, subtree []string) []string {
	out := make([]string, 0, len(subtree)+1)
	out = append(out, root)
	for _, id := range subtree {
		if id != root {
			out = append(out, id)
		}
	}
	return out
}

// workDeletionAffected は、消えるチケットの作業記録が配分していた相手のうち、
// 消えずに残るチケットの id を返す（重複を除き、見つけた順）。
func workDeletionAffected(ctx context.Context, q gen.Querier, ids []string) ([]string, error) {
	gone := make(map[string]bool, len(ids))
	for _, id := range ids {
		gone[id] = true
	}
	var out []string
	seen := map[string]bool{}
	for _, id := range ids {
		affected, err := q.ListWorkDeletionAffectedTickets(ctx, id)
		if err != nil {
			return nil, err
		}
		for _, a := range affected {
			if gone[a] || seen[a] {
				continue
			}
			seen[a] = true
			out = append(out, a)
		}
	}
	return out, nil
}
