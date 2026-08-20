import { z } from 'zod'

/**
 * Validation rules used by more than one endpoint.
 *
 * Kept together so "what does a valid id look like" has one answer. A UUID
 * check copy-pasted into four controllers is four places to forget it.
 */

/** Any id we hand out: cats, accounts, transfers, ledger entries. */
export const uuidSchema = (what: string) => z.string().uuid(`${what} must be a UUID.`)

export const transferIdSchema = uuidSchema('A transfer id')

/**
 * A pagination cursor is the id of the last row the caller saw.
 *
 * Deliberately not opaque. A real public API would base64 it so the shape can
 * change later without breaking clients that started parsing it - here, being
 * able to read a cursor in a log line is worth more than that flexibility,
 * and the README says so.
 */
export const cursorSchema = z.string().uuid('cursor must be the id of the last row you saw.')
