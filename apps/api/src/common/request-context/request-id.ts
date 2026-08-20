import { randomBytes } from 'node:crypto'

/**
 * Every request gets an id, and that id is the thread you pull to see what
 * happened.
 *
 * It goes three places:
 *   - on every log line the request produces
 *   - in the `X-Request-Id` response header
 *   - in the body of every error we return
 *
 * So a cat can say "it failed, req_8f3a2c1d4e5b6a70" and support can pull the
 * whole story out of a million log lines with one filter.
 */

/**
 * Short enough to read aloud or type on a phone, long enough that two requests
 * will not collide. 8 random bytes is 18 million million million options.
 */
export function generateRequestId(): string {
  return `req_${randomBytes(8).toString('hex')}`
}

/**
 * What we are willing to accept from a caller.
 *
 * We DO accept an id the caller sends, because that is how one click gets
 * followed from the browser, through the API, to the database as a single
 * story.
 *
 * We do NOT accept it unchecked. A request id is written into log files word
 * for word. A caller sending a header with a newline in it could write fake
 * lines into our logs - a real technique called log injection, used to bury a
 * real event inside noise. So: printable, no spaces, no control characters,
 * bounded length. Anything else is quietly replaced with one of ours.
 */
const ACCEPTABLE_REQUEST_ID = /^[A-Za-z0-9_.:-]{8,128}$/

export function resolveRequestId(incoming: unknown): string {
  if (typeof incoming === 'string' && ACCEPTABLE_REQUEST_ID.test(incoming)) {
    return incoming
  }

  return generateRequestId()
}

export const REQUEST_ID_HEADER = 'x-request-id'
