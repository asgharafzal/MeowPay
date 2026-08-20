import { createParamDecorator, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'

import { AppError } from '../common/errors/app-error'

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key'

/**
 * What we accept as a key.
 *
 * Long enough that two clients cannot collide by accident - a UUID fits
 * comfortably. Short enough to index. Printable characters only, for the same
 * reason as the request id: this string ends up in log lines, and a newline in
 * a log line can be used to forge one.
 */
const ACCEPTABLE_KEY = /^[A-Za-z0-9_.:-]{8,255}$/

/**
 * Reads and checks the `Idempotency-Key` header.
 *
 * The header is **required**, not optional. Making it optional would mean the
 * safe path is the one a client has to remember to opt into, and the unsafe
 * path is the default - which is backwards for an endpoint that moves money.
 * Refusing without it is a one-line fix for the client and removes a whole
 * class of double-payment bug.
 */
export const IdempotencyKey = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const request = context.switchToHttp().getRequest<Request>()
    const key = request.header(IDEMPOTENCY_KEY_HEADER)

    if (!key) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header. Create it once when the send form opens, ' +
          'and reuse it for every retry of that same payment.',
      )
    }

    if (!ACCEPTABLE_KEY.test(key)) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REQUIRED',
        'An Idempotency-Key must be 8 to 255 characters of letters, digits, or _ . : -',
      )
    }

    return key
  },
)
