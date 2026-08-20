import { MAX_NOTE_LENGTH, MAX_TRANSFER_CRUMBS } from '@meowpay/shared'
import { z } from 'zod'

/**
 * What a client may send to POST /v1/transfers.
 *
 * The amount is in **crumbs**, as a whole number - never `"12.34"` and never
 * `12.34`. That is the same choice Stripe makes (`amount: 2000` means $20.00),
 * and for the same reason: a decimal that crosses a JSON boundary is a decimal
 * that can arrive slightly wrong. Turning what a human typed into crumbs is
 * the browser's job, using `parseTreats` from the shared package, so there is
 * one implementation of that maths in the whole system.
 */
export const createTransferSchema = z.object({
  /** Who to pay, by public handle. */
  toHandle: z
    .string()
    .trim()
    .regex(/^@[a-z0-9_]{2,20}$/, 'A handle looks like @whiskers.'),

  amountMinor: z
    .number()
    .int('Amount must be a whole number of crumbs.')
    .positive('Amount must be more than zero.')
    .max(MAX_TRANSFER_CRUMBS, 'That is more than a single transfer may move.'),

  // Optional, because there is only one currency today. Still accepted
  // explicitly so a client that means TREAT can say so - and so a client that
  // means something else gets told no rather than silently sending treats.
  currency: z.string().default('TREAT'),

  note: z
    .string()
    .trim()
    .max(MAX_NOTE_LENGTH, `A note may be at most ${MAX_NOTE_LENGTH} characters.`)
    // An empty box in a form arrives as "". That is not a note.
    .transform((value) => (value === '' ? null : value))
    .nullish()
    .transform((value) => value ?? null),
})

export type CreateTransferBody = z.infer<typeof createTransferSchema>
