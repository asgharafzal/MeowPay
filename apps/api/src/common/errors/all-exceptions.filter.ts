import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common'
import { type ApiErrorBody, type ApiErrorCode, httpStatusForErrorCode } from '@meowpay/shared'
import type { Request, Response } from 'express'
import { PinoLogger } from 'nestjs-pino'

import { AppError } from './app-error'
import { describePostgresError, postgresErrorToAppError } from './postgres-error'

/**
 * One place where every failure becomes a response.
 *
 * Without this, error shapes leak out of whatever threw them: a Nest
 * ValidationPipe returns one shape, a TypeORM failure another, an unhandled
 * TypeError a stack trace. A client would have to handle all of them.
 *
 * With it, there is exactly one shape, always:
 *
 *     { code, message, requestId }
 *
 * Two rules this filter never breaks:
 *
 *   1. **Nothing internal leaks.** A 500 says "something went wrong on our
 *      side" and nothing else. Stack traces, SQL, table names and constraint
 *      names go to the log - where we can read them and a stranger cannot.
 *      A leaked SQL error tells an attacker your schema for free.
 *
 *   2. **The requestId in the body is the same one in the logs.** If those two
 *      ever differ, the whole feature is decoration - a user quotes an id that
 *      matches nothing.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp()
    const request = http.getRequest<Request & { id?: string }>()
    const response = http.getResponse<Response>()

    // pino-http put the id on the request. It is also already on the response
    // header, set when the id was minted.
    const requestId = typeof request.id === 'string' ? request.id : 'unknown'

    const { status, body, logLevel, logContext } = this.describe(exception, requestId)

    // Log BEFORE responding, so a crash while writing the response still
    // leaves us a record of why.
    //
    // Stack traces go on 5xx only. A 404 or a "not enough treats" is a normal
    // day, and attaching a full stack to it wrote about 2KB per line - noise
    // that buries the lines worth reading and shows up on the log bill. For a
    // 4xx the error's name and message are all anyone ever needs.
    this.logger[logLevel](
      {
        // Repeated here on purpose. This line is written by our own logger,
        // not by pino-http, so it does not get the request's own bindings.
        // The id must be on EVERY line or the search misses the one that
        // explains the failure.
        requestId,
        statusCode: status,
        errorCode: body.code,
        ...(logLevel === 'error'
          ? { err: exception }
          : { errorName: nameOf(exception), errorMessage: messageOf(exception) }),
        ...logContext,
      },
      `${request.method} ${request.url} failed: ${body.code}`,
    )

    response.status(status).json(body)
  }

  private describe(
    exception: unknown,
    requestId: string,
  ): {
    status: number
    body: ApiErrorBody
    logLevel: 'warn' | 'error'
    logContext: Record<string, unknown>
  } {
    // 1. Our own errors. These are decisions we made on purpose, so they say
    //    exactly what they mean and are logged as warnings, not errors -
    //    "a cat had no treats" is not a system failure.
    if (exception instanceof AppError) {
      return {
        status: exception.status,
        body: {
          code: exception.code,
          message: exception.message,
          requestId,
          ...(exception.details === undefined ? {} : { details: exception.details }),
        },
        logLevel: exception.status >= 500 ? 'error' : 'warn',
        logContext: {},
      }
    }

    // 2. A Postgres failure we recognise: a deadlock, a lock timeout. These
    //    are honest "try again" answers rather than bugs.
    const fromPostgres = postgresErrorToAppError(exception)
    if (fromPostgres) {
      return {
        status: fromPostgres.status,
        body: { code: fromPostgres.code, message: fromPostgres.message, requestId },
        logLevel: 'warn',
        logContext: describePostgresError(exception) ?? {},
      }
    }

    // 3. Nest's own exceptions - mostly a 404 for an unknown route.
    if (exception instanceof HttpException) {
      const status = exception.getStatus()

      return {
        status,
        body: {
          code: codeForHttpStatus(status),
          message:
            status === 404
              ? 'No such endpoint.'
              : status >= 500
                ? // Never repeat a framework 5xx message back to the caller.
                  'Something went wrong on our side.'
                : exception.message,
          requestId,
        },
        logLevel: status >= 500 ? 'error' : 'warn',
        logContext: {},
      }
    }

    // 4. Anything else. We did not plan for this, so we say nothing about it.
    //
    //    Note especially: a Postgres CHECK violation lands here, on purpose.
    //    `ck_accounts_balance_not_negative` firing does not mean the client
    //    did anything wrong - it means our service let through a transfer it
    //    should have refused, and the database caught a bug we did not.
    //    Blaming the client with a 400 would hide our own failure. It is a
    //    500, it is logged at error level with the constraint name, and it
    //    should wake somebody up.
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong on our side.',
        requestId,
      },
      logLevel: 'error',
      logContext: describePostgresError(exception) ?? {},
    }
  }
}

/**
 * Nest raises its own HttpExceptions - most often a 404 for an unknown route.
 * Give each one a code from our contract, so a caller sees the same shape
 * whether the failure came from us or from the framework.
 */
const CODE_BY_STATUS: Readonly<Record<number, ApiErrorCode>> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  404: 'ROUTE_NOT_FOUND',
  503: 'LOCK_TIMEOUT',
}

function codeForHttpStatus(status: number): ApiErrorCode {
  return CODE_BY_STATUS[status] ?? 'INTERNAL_ERROR'
}

function nameOf(exception: unknown): string {
  return exception instanceof Error ? exception.name : typeof exception
}

function messageOf(exception: unknown): string {
  return exception instanceof Error ? exception.message : String(exception)
}

/** Exported for a test that proves code and status never drift apart. */
export const statusForCode = httpStatusForErrorCode
