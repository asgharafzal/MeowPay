'use client'

import type { TransactionResponse } from '@meowpay/shared'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

import { Chrome } from '@/components/chrome'
import { ErrorNotice } from '@/components/error-notice'
import { Treats } from '@/components/money'
import type { ApiError } from '@/lib/api'
import { useAccount, useTransactions } from '@/lib/queries'
import { useSession } from '@/lib/session'

/** Screen 2 - what you have, and what has happened to it. */
export default function WalletPage() {
  const router = useRouter()
  const { cat, ready } = useSession()

  useEffect(() => {
    if (ready && !cat) router.replace('/')
  }, [ready, cat, router])

  const account = useAccount(cat?.id ?? null)
  const history = useTransactions(cat?.id ?? null)

  if (!ready || !cat) return null

  return (
    <Chrome>
      <section>
        <p className="text-sm text-black/50 dark:text-white/50">Your treats</p>

        <p className="mt-1 text-5xl font-semibold tracking-tight">
          {account.data ? (
            <Treats crumbs={account.data.balanceMinor} />
          ) : account.isError ? (
            <span className="text-black/30 dark:text-white/30">—</span>
          ) : (
            <span className="text-black/20 dark:text-white/20">····</span>
          )}
        </p>

        {account.isError && (
          <div className="mt-4">
            <ErrorNotice error={account.error as ApiError} />
          </div>
        )}

        <Link
          href="/send"
          className="mt-6 inline-flex rounded-lg bg-black px-5 py-2.5 text-sm font-medium text-white transition hover:bg-black/85 dark:bg-white dark:text-black dark:hover:bg-white/85"
        >
          Send treats
        </Link>
      </section>

      <section className="mt-12">
        <h2 className="text-sm font-medium text-black/50 dark:text-white/50">Recent</h2>

        {history.isError && (
          <div className="mt-3">
            <ErrorNotice error={history.error as ApiError} />
          </div>
        )}

        {history.data?.transactions.length === 0 && (
          <p className="mt-3 text-sm text-black/40 dark:text-white/40">
            Nothing yet. Send some treats and they will show up here.
          </p>
        )}

        <ul className="mt-3 divide-y divide-black/5 dark:divide-white/10">
          {history.data?.transactions.map((entry) => (
            <HistoryRow key={entry.id} entry={entry} />
          ))}
        </ul>

        {history.data?.nextCursor && (
          <p className="mt-4 text-xs text-black/40 dark:text-white/40">
            Showing the {history.data.transactions.length} most recent. Paging further is wired in
            the API but not in this screen.
          </p>
        )}
      </section>
    </Chrome>
  )
}

function HistoryRow({ entry }: { entry: TransactionResponse }) {
  const isCredit = entry.direction === 'CREDIT'

  return (
    <li>
      <Link
        href={`/transfers/${entry.transferId}`}
        className="flex items-center justify-between gap-4 py-3 transition hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
      >
        <span className="min-w-0">
          <span className="block truncate text-sm">
            {isCredit ? 'From' : 'To'}{' '}
            <span className="font-mono">{entry.counterparty.handle}</span>
          </span>
          {entry.note && (
            <span className="block truncate text-xs text-black/40 dark:text-white/40">
              {entry.note}
            </span>
          )}
        </span>

        <span className="shrink-0 text-right">
          <Treats
            crumbs={isCredit ? entry.amountMinor : -entry.amountMinor}
            showSign
            className={
              isCredit
                ? 'text-sm font-medium text-emerald-700 dark:text-emerald-400'
                : 'text-sm font-medium'
            }
          />
          <span className="block text-xs text-black/35 dark:text-white/35">
            balance <Treats crumbs={entry.balanceAfterMinor} />
          </span>
        </span>
      </Link>
    </li>
  )
}
