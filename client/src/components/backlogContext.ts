import type { Ref } from 'vue'

import type { ApiError } from '../api/client'

/**
 * `BacklogPage` が操作の部品（`BacklogNewTicket` / `BacklogSprintControls`）へ渡す文脈（pb-430）。
 *
 * **書き込み中の印（`busy`）と結果の欄は画面と共有する。** 作成・スプリントの操作・並べ替えは
 * 同じ `busy` で二重送信を防ぎ、結果は操作した場所の1つの欄（`result`）に出す（6.4）。
 * 欄に紐づかない失敗は画面上部（`error`）へ出す。
 */
export interface BacklogContext {
  busy: Ref<boolean>
  /** 操作の結果（`role="status"`） */
  result: Ref<string>
  /** 画面上部に出す失敗 */
  error: Ref<ApiError | null>
  toApiError: (e: unknown) => ApiError
  loadTickets: () => Promise<void>
  /** 語彙（タグ・スプリント・エピック）を取り直す */
  loadVocabulary: () => Promise<void>
  /** エピックの語彙だけを取り直す */
  reloadEpics: () => Promise<void>
}
