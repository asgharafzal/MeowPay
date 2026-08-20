import { type ArgumentMetadata, Injectable, type PipeTransform } from '@nestjs/common'
import type { ZodIssue, ZodSchema } from 'zod'

import { AppError } from '../errors/app-error'

export interface ValidationProblem {
  /** Dotted path to the field, e.g. `amountMinor`. Empty string means the whole body. */
  field: string
  message: string
}

/**
 * Checks an incoming body or query against a zod schema before a controller
 * ever sees it.
 *
 * We already use zod for the environment settings, so this is one library, not
 * two. The Nest default (class-validator plus class-transformer) would mean a
 * second validation library, decorators on DTO classes, and a separate error
 * shape to map back into ours.
 *
 * What comes out is typed, trimmed of unknown keys, and safe to trust. What
 * goes back on failure is our normal error shape, with a `details` list a form
 * can attach to the right input:
 *
 *     {
 *       "code": "VALIDATION_FAILED",
 *       "message": "The request is not valid.",
 *       "requestId": "req_...",
 *       "details": [{ "field": "amountMinor", "message": "Expected number, received string" }]
 *     }
 */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: ZodSchema) {}

  transform(value: unknown, _metadata: ArgumentMetadata): unknown {
    const result = this.schema.safeParse(value)

    if (result.success) {
      return result.data
    }

    throw new AppError(
      'VALIDATION_FAILED',
      'The request is not valid.',
      result.error.issues.map(toProblem),
    )
  }
}

/**
 * Turn a zod issue into something safe to send back.
 *
 * Note what is NOT copied across: zod's `received` field, which contains the
 * value the caller sent. Echoing input back is how a validation message
 * becomes a way to bounce content off your API - and if the value was a
 * password or a token, it is now in the caller's browser console and in any
 * error reporting tool they use.
 *
 * The field name and the reason are enough to fix a form. The value is not
 * needed, so it does not travel.
 */
function toProblem(issue: ZodIssue): ValidationProblem {
  return {
    field: issue.path.join('.'),
    message: issue.message,
  }
}
