'use client'

import type { CatSummary } from '@meowpay/shared'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import { ErrorNotice } from '@/components/error-notice'
import { apiFetch, ApiError } from '@/lib/api'
import { useSession } from '@/lib/session'

/**
 * Screen 1 - pick your cat.
 *
 * This stands in for signing in. There is no password, because there is no
 * secret: the API identifies a cat by an id in a header. That is a demo, and
 * saying so on the screen is better than implying otherwise.
 *
 * It reads the cat list from GET /v1/demo/cats - the only unguarded endpoint in
 * the API, named "demo" so nobody has to guess whether it belongs in
 * production. It exists because sign-in is fake, and it goes away the day
 * sign-in becomes real.
 */
export default function PickCatPage() {
  const router = useRouter()
  const { cat, ready, signIn } = useSession()
  const [cats, setCats] = useState<CatSummary[] | null>(null)
  const [error, setError] = useState<ApiError | null>(null)

  useEffect(() => {
    if (cat) router.replace('/wallet')
  }, [cat, router])

  useEffect(() => {
    let cancelled = false

    apiFetch<{ cats: CatSummary[] }>('/v1/demo/cats')
      .then((response) => {
        if (!cancelled) setCats(response.cats)
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(
            caught instanceof ApiError
              ? caught
              : new ApiError('INTERNAL_ERROR', 'Could not load the cats.', null, 0),
          )
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  if (!ready) return null

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center px-5 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">MeowPay</h1>
      <p className="mt-2 text-black/60 dark:text-white/60">Who are you today?</p>

      <div className="mt-8 space-y-2">
        {error && <ErrorNotice error={error} />}

        {!cats && !error && (
          <p className="text-sm text-black/40 dark:text-white/40">Finding the cats…</p>
        )}

        {cats?.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => {
              signIn(option)
              router.push('/wallet')
            }}
            className="flex w-full items-baseline justify-between rounded-lg border border-black/10 px-4 py-3 text-left transition hover:border-black/30 hover:bg-black/[0.02] dark:border-white/10 dark:hover:border-white/30 dark:hover:bg-white/[0.03]"
          >
            <span className="font-medium">{option.displayName}</span>
            <span className="font-mono text-sm text-black/50 dark:text-white/50">
              {option.handle}
            </span>
          </button>
        ))}
      </div>

      <p className="mt-8 text-xs text-black/40 dark:text-white/40">
        This is a cat picker, not authentication. There is no password because there is no secret —
        the API takes an id in a header. Swapping it for a real signed token touches one guard on
        the server and one header here.
      </p>
    </div>
  )
}
