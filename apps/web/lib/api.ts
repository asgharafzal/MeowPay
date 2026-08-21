import type { ApiErrorBody, ApiErrorCode } from '@meowpay/shared'

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001'

/**
 * A failure the API told us about, in the shape it promised.
 *
 * `code` is what we branch on. `message` is what we show. `requestId` is what
 * the cat quotes to support. Never branch on the message - it is free to
 * change wording, and an app that reads it would break when it does.
 */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode | 'NETWORK_ERROR',
    message: string,
    readonly requestId: string | null,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST'
  body?: unknown
  catId?: string | null
  idempotencyKey?: string
}

/**
 * Every call to the API goes through here.
 *
 * One place decides how we identify ourselves, how errors become exceptions,
 * and how a request is traced. Scattering `fetch` calls through components is
 * how half of them end up forgetting a header.
 */
export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }

  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.catId) headers['X-Cat-Id'] = options.catId
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey

  // Our own request id, minted in the browser.
  //
  // The API keeps an id we send rather than making its own, so one click can be
  // followed from this line, through the server logs, to the database, as a
  // single story. Without it the browser and the server have two different
  // names for the same event.
  headers['X-Request-Id'] = `web_${crypto.randomUUID().replaceAll('-', '')}`

  let response: Response
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch {
    // The request never arrived, or the answer never came back. We genuinely
    // do not know whether it happened - which is exactly the situation the
    // idempotency key exists for.
    throw new ApiError(
      'NETWORK_ERROR',
      'Could not reach MeowPay. Check your connection and try again.',
      null,
      0,
    )
  }

  const requestId = response.headers.get('X-Request-Id')

  if (response.status === 204) return undefined as T

  const payload: unknown = await response.json().catch(() => null)

  if (!response.ok) {
    const error = (payload ?? {}) as Partial<ApiErrorBody>
    throw new ApiError(
      error.code ?? 'INTERNAL_ERROR',
      error.message ?? 'Something went wrong.',
      error.requestId ?? requestId,
      response.status,
      error.details,
    )
  }

  return payload as T
}
