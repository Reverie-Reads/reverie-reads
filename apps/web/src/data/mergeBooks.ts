import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { applyBookMergePicks, type Book, type MergeFieldPicks } from '@reverie/core'
import { supabase } from '../lib/supabase'
import { toBookRow } from './mappers'
import { booksKey } from './books'
import { listsKey } from './lists'
import { readableWriteError } from '../lib/writeErrors'

export function mergeReviewError(error: unknown): string {
  const message =
    typeof error === 'object' && error && 'message' in error ? String(error.message) : ''
  if (message.startsWith('Keep these records separate. A linked record')) {
    return 'These books have linked records this merge cannot restore. Keep both records.'
  }
  if (
    /^(A book changed|A linked record changed|Both books must|The merged book or|These books have different ISBNs|Keep (both books|these records separate)|Undo or finish|Current library rules|The other book’s catalog link)/.test(
      message,
    )
  ) {
    return message
  }
  if (/fetch|network/i.test(message))
    return 'The result could not be confirmed. Reopen the book to check its merge history.'
  return readableWriteError(error)
}

function refreshMergedBooks(qc: QueryClient) {
  return Promise.all(
    [booksKey, listsKey, ['list-items'], ['reads'], ['merge-receipt']].map((queryKey) =>
      qc.invalidateQueries({ queryKey }),
    ),
  )
}

export function useMergePreview(primary: string, other: string, reviewId: string) {
  return useQuery({
    queryKey: ['merge-preview', primary, other, reviewId],
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('preview_reviewed_book_merge', {
        p_primary: primary,
        p_loser: other,
      })
      if (error) throw error
      return data as { revision: string; reads: number }
    },
  })
}

export function useMergeReceipt(primary: string) {
  return useQuery({
    queryKey: ['merge-receipt', primary],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('reviewed_book_merge_receipt', {
        p_primary: primary,
      })
      if (error) throw error
      return data as string | null
    },
  })
}

export function useResolveMerge(primary: string) {
  const qc = useQueryClient()
  return useMutation({
    meta: { action: 'The merge', errorPresentation: 'inline' },
    mutationFn: async ({ receipt, undo }: { receipt: string; undo: boolean }) => {
      const { error } = await supabase.rpc(
        undo ? 'undo_reviewed_book_merge' : 'finish_reviewed_book_merge',
        {
          p_primary: primary,
          p_receipt: receipt,
        },
      )
      if (error) throw error
    },
    onSettled: () => refreshMergedBooks(qc),
  })
}

export function usePerformMerge() {
  const qc = useQueryClient()
  return useMutation({
    meta: { action: 'The merge', errorPresentation: 'inline' },
    mutationFn: async ({
      primary,
      loser,
      picks,
      revision,
    }: {
      primary: Book
      loser: Book
      revision: string
      picks?: MergeFieldPicks
    }): Promise<void> => {
      const merged = applyBookMergePicks(primary, loser, picks)
      const { error } = await supabase.rpc('merge_reviewed_books', {
        p_primary: primary.id,
        p_loser: loser.id,
        p_fields: toBookRow(merged),
        p_primary_updated: primary.updatedAt,
        p_loser_updated: loser.updatedAt,
        p_revision: revision,
      })
      if (error) throw error
    },
    onSettled: () => refreshMergedBooks(qc),
  })
}
