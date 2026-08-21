'use client'

import type {
  AccountResponse,
  CatListResponse,
  TransactionListResponse,
  TransferResponse,
} from '@meowpay/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiFetch, type ApiError } from './api'

export const queryKeys = {
  cats: ['cats'] as const,
  account: (catId: string) => ['account', catId] as const,
  transactions: (catId: string) => ['transactions', catId] as const,
  transfer: (catId: string, transferId: string) => ['transfer', catId, transferId] as const,
}

export function useCats(catId: string | null) {
  return useQuery({
    queryKey: queryKeys.cats,
    queryFn: () => apiFetch<CatListResponse>('/v1/cats', { catId }),
    enabled: Boolean(catId),
  })
}

export function useAccount(catId: string | null) {
  return useQuery({
    queryKey: queryKeys.account(catId ?? ''),
    queryFn: () => apiFetch<AccountResponse>('/v1/me/account', { catId }),
    enabled: Boolean(catId),
  })
}

export function useTransactions(catId: string | null, limit = 20) {
  return useQuery({
    queryKey: queryKeys.transactions(catId ?? ''),
    queryFn: () =>
      apiFetch<TransactionListResponse>(`/v1/me/transactions?limit=${limit}`, { catId }),
    enabled: Boolean(catId),
  })
}

export function useTransfer(catId: string | null, transferId: string) {
  return useQuery({
    queryKey: queryKeys.transfer(catId ?? '', transferId),
    queryFn: () => apiFetch<TransferResponse>(`/v1/transfers/${transferId}`, { catId }),
    enabled: Boolean(catId),
    retry: false,
  })
}

export interface SendTreatsInput {
  toHandle: string
  amountMinor: number
  note: string | null
  idempotencyKey: string
}

/**
 * Sending treats.
 *
 * Note what is NOT here: an `onMutate` that adds the transfer to the list
 * before the server has agreed to it.
 *
 * Optimistic updates are lovely for a "like" button. On money they are a lie
 * with a rollback attached - the screen says sent, the request fails, and the
 * number jumps backwards. A cat who saw "sent" and closed the app never learns
 * it did not happen.
 *
 * So: nothing changes on screen until the server has committed and told us so.
 */
export function useSendTreats(catId: string | null) {
  const queryClient = useQueryClient()

  return useMutation<TransferResponse, ApiError, SendTreatsInput>({
    mutationFn: (input) =>
      apiFetch<TransferResponse>('/v1/transfers', {
        method: 'POST',
        catId,
        idempotencyKey: input.idempotencyKey,
        body: {
          toHandle: input.toHandle,
          amountMinor: input.amountMinor,
          note: input.note,
        },
      }),
    // Only after the server has confirmed do we go and re-read the truth.
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.account(catId ?? '') })
      await queryClient.invalidateQueries({ queryKey: queryKeys.transactions(catId ?? '') })
    },
    // A failed payment must not be retried automatically. The cat decides
    // whether to try again - and when they do, the same idempotency key makes
    // it safe.
    retry: false,
  })
}
