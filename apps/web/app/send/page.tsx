'use client'

import { MAX_NOTE_LENGTH, parseTreats, type ParseTreatsFailure } from '@meowpay/shared'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import { Chrome } from '@/components/chrome'
import { ErrorNotice } from '@/components/error-notice'
import { Treats } from '@/components/money'
import type { ApiError } from '@/lib/api'
import { usePaymentAttempt } from '@/lib/idempotency'
import { useAccount, useCats, useSendTreats } from '@/lib/queries'
import { useSession } from '@/lib/session'

const AMOUNT_PROBLEMS: Record<ParseTreatsFailure, string> = {
  EMPTY: 'How many treats?',
  NOT_A_NUMBER: 'Enter an amount like 12.34.',
  TOO_MANY_DECIMAL_PLACES: 'Treats only go to two decimal places.',
  TOO_LARGE: 'That is more treats than exist.',
}

/** Screen 3 - send treats. */
export default function SendPage() {
  const router = useRouter()
  const { cat, ready } = useSession()

  useEffect(() => {
    if (ready && !cat) router.replace('/')
  }, [ready, cat, router])

  const account = useAccount(cat?.id ?? null)
  const cats = useCats(cat?.id ?? null)
  const send = useSendTreats(cat?.id ?? null)

  // The key is created when this screen opens, and kept for every retry of
  // this same payment. See lib/idempotency.ts - the timing is the whole point.
  const { key, startNewAttempt } = usePaymentAttempt()

  const [toHandle, setToHandle] = useState('')
  const [amountText, setAmountText] = useState('')
  const [note, setNote] = useState('')
  const [amountProblem, setAmountProblem] = useState<string | null>(null)

  if (!ready || !cat) return null

  const recipients = (cats.data?.cats ?? []).filter((option) => option.id !== cat.id)
  const parsed = parseTreats(amountText)
  const amountMinor = parsed.ok ? parsed.crumbs : null
  const balance = account.data?.balanceMinor ?? null
  const tooMuch = amountMinor !== null && balance !== null && amountMinor > balance

  const submit = (event: React.FormEvent) => {
    event.preventDefault()

    // Parsed with the same function the server uses, from the shared package -
    // never parseFloat, and never `Number(text) * 100`. Roughly one amount in
    // eleven comes out wrong that way.
    const result = parseTreats(amountText)

    if (!result.ok) {
      setAmountProblem(AMOUNT_PROBLEMS[result.reason])
      return
    }

    if (result.crumbs <= 0) {
      setAmountProblem('Send more than zero.')
      return
    }

    setAmountProblem(null)

    send.mutate(
      {
        toHandle,
        amountMinor: result.crumbs,
        note: note.trim() === '' ? null : note.trim(),
        idempotencyKey: key,
      },
      {
        onSuccess: (transfer) => {
          // This payment is finished, so its key has done its job. The next
          // payment is a new attempt and needs a new name.
          startNewAttempt()
          router.push(`/transfers/${transfer.id}`)
        },
      },
    )
  }

  return (
    <Chrome>
      <h1 className="text-2xl font-semibold tracking-tight">Send treats</h1>

      <p className="mt-1 text-sm text-black/50 dark:text-white/50">
        You have {balance === null ? '…' : <Treats crumbs={balance} />}
      </p>

      <form onSubmit={submit} className="mt-8 space-y-6">
        <div>
          <label htmlFor="toHandle" className="block text-sm font-medium">
            To
          </label>
          <select
            id="toHandle"
            value={toHandle}
            onChange={(event) => setToHandle(event.target.value)}
            required
            className="mt-1.5 w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 dark:border-white/15 dark:bg-neutral-900"
          >
            <option value="">Choose a cat</option>
            {recipients.map((option) => (
              <option key={option.id} value={option.handle}>
                {option.displayName} ({option.handle})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="amount" className="block text-sm font-medium">
            Amount
          </label>
          <input
            id="amount"
            value={amountText}
            onChange={(event) => {
              setAmountText(event.target.value)
              setAmountProblem(null)
            }}
            inputMode="decimal"
            placeholder="12.34"
            required
            className="mt-1.5 w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 dark:bg-neutral-900 tabular-nums dark:border-white/15"
          />

          {amountProblem && <p className="mt-1.5 text-sm text-red-700">{amountProblem}</p>}

          {!amountProblem && tooMuch && (
            <p className="mt-1.5 text-sm text-amber-700 dark:text-amber-400">
              That is more than you have. The server will refuse it — this is only a hint, not the
              decision.
            </p>
          )}
        </div>

        <div>
          <label htmlFor="note" className="block text-sm font-medium">
            Note <span className="font-normal text-black/40 dark:text-white/40">(optional)</span>
          </label>
          <input
            id="note"
            value={note}
            onChange={(event) => setNote(event.target.value.slice(0, MAX_NOTE_LENGTH))}
            placeholder="for the fish"
            className="mt-1.5 w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 dark:border-white/15 dark:bg-neutral-900"
          />
          <p className="mt-1 text-right text-xs text-black/35 dark:text-white/35">
            {note.length}/{MAX_NOTE_LENGTH}
          </p>
        </div>

        {send.isError && <ErrorNotice error={send.error as ApiError} />}

        <div className="flex items-center gap-4">
          <button
            type="submit"
            disabled={send.isPending || !toHandle || amountText === ''}
            className="rounded-lg bg-black px-5 py-2.5 text-sm font-medium text-white transition hover:bg-black/85 disabled:opacity-40 dark:bg-white dark:text-black dark:hover:bg-white/85"
          >
            {send.isPending ? 'Sending…' : 'Send'}
          </button>

          <Link href="/wallet" className="text-sm text-black/50 dark:text-white/50">
            Cancel
          </Link>
        </div>
      </form>

      <p className="mt-8 border-t border-black/10 pt-4 font-mono text-[11px] text-black/35 dark:border-white/10 dark:text-white/35">
        Idempotency-Key for this attempt: {key}
        <span className="mt-1 block font-sans">
          Created when this screen opened, not when you press Send. Pressing Send twice sends the
          same key, so the second one replays the first answer instead of paying again.
        </span>
      </p>
    </Chrome>
  )
}
