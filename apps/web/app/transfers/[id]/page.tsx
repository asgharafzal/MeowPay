'use client'

import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useEffect } from 'react'

import { Chrome } from '@/components/chrome'
import { ErrorNotice } from '@/components/error-notice'
import { Treats } from '@/components/money'
import type { ApiError } from '@/lib/api'
import { useTransfer } from '@/lib/queries'
import { useSession } from '@/lib/session'

/**
 * Screen 4 - the receipt.
 *
 * This screen exists to make double-entry visible rather than merely claimed.
 * One transfer, two entries, the same amount in opposite directions, and the
 * balance each account reached. It is the design, on screen, in ten seconds.
 */
export default function TransferPage() {
  const router = useRouter()
  const params = useParams<{ id: string }>()
  const { cat, ready } = useSession()

  useEffect(() => {
    if (ready && !cat) router.replace('/')
  }, [ready, cat, router])

  const transfer = useTransfer(cat?.id ?? null, params.id)

  if (!ready || !cat) return null

  return (
    <Chrome>
      <Link href="/wallet" className="text-sm text-black/50 dark:text-white/50">
        ← Back to wallet
      </Link>

      {transfer.isError && (
        <div className="mt-6">
          <ErrorNotice error={transfer.error as ApiError} />
        </div>
      )}

      {transfer.isLoading && (
        <p className="mt-6 text-sm text-black/40 dark:text-white/40">Loading…</p>
      )}

      {transfer.data && (
        <article className="mt-6">
          <p className="text-sm text-black/50 dark:text-white/50">
            {transfer.data.status === 'COMPLETED' ? 'Sent' : 'Did not go through'}
          </p>

          <p className="mt-1 text-4xl font-semibold tracking-tight">
            <Treats crumbs={transfer.data.amountMinor} />
          </p>

          <p className="mt-2">
            <span className="font-mono">{transfer.data.from.handle}</span>
            <span className="mx-2 text-black/30 dark:text-white/30">→</span>
            <span className="font-mono">{transfer.data.to.handle}</span>
          </p>

          {transfer.data.note && (
            <p className="mt-3 text-sm text-black/60 dark:text-white/60">“{transfer.data.note}”</p>
          )}

          {transfer.data.status === 'FAILED' && (
            <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40">
              This attempt was refused ({transfer.data.failureCode}). No treats moved — which is why
              there are no ledger entries below.
            </p>
          )}

          <section className="mt-10">
            <h2 className="text-sm font-medium text-black/50 dark:text-white/50">
              The ledger entries
            </h2>
            <p className="mt-1 text-xs text-black/40 dark:text-white/40">
              Every completed transfer writes exactly two: one out, one in, the same amount. That is
              what makes the books add up.
            </p>

            <table className="mt-4 w-full text-sm">
              <thead>
                <tr className="border-b border-black/10 text-left text-xs uppercase tracking-wide text-black/40 dark:border-white/10 dark:text-white/40">
                  <th className="pb-2 font-medium">Direction</th>
                  <th className="pb-2 text-right font-medium">Amount</th>
                  <th className="pb-2 text-right font-medium">Balance after</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 dark:divide-white/10">
                {transfer.data.legs.map((leg) => (
                  <tr key={leg.id}>
                    <td className="py-2.5">
                      <span
                        className={
                          leg.direction === 'DEBIT'
                            ? 'font-mono text-xs text-red-700 dark:text-red-400'
                            : 'font-mono text-xs text-emerald-700 dark:text-emerald-400'
                        }
                      >
                        {leg.direction}
                      </span>
                    </td>
                    <td className="py-2.5 text-right">
                      <Treats
                        crumbs={leg.direction === 'DEBIT' ? -leg.amountMinor : leg.amountMinor}
                        showSign
                      />
                    </td>
                    <td className="py-2.5 text-right text-black/60 dark:text-white/60">
                      <Treats crumbs={leg.balanceAfterMinor} />
                    </td>
                  </tr>
                ))}
                {transfer.data.legs.length === 0 && (
                  <tr>
                    <td colSpan={3} className="py-3 text-black/40 dark:text-white/40">
                      None — no treats moved.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>

          <p className="mt-8 border-t border-black/10 pt-4 font-mono text-[11px] text-black/35 dark:border-white/10 dark:text-white/35">
            {transfer.data.id}
          </p>
        </article>
      )}
    </Chrome>
  )
}
