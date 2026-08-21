import type { ApiError } from '@/lib/api'

/**
 * How a failure looks to a cat.
 *
 * Three things, in order of how much they matter to the person reading:
 *   1. what happened, in words
 *   2. the machine-readable code, small
 *   3. the request id, smaller
 *
 * That last line is the whole reason phase 4 threaded a request id through
 * every log line. A cat can read it out to support, and support finds every
 * log line for exactly that request. Without it, "it failed this morning" is
 * the entire bug report.
 */
export function ErrorNotice({ error }: { error: ApiError }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm dark:border-red-900 dark:bg-red-950/40"
    >
      <p className="font-medium text-red-900 dark:text-red-200">{error.message}</p>

      {Array.isArray(error.details) && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-red-800 dark:text-red-300">
          {(error.details as Array<{ field: string; message: string }>).map((detail) => (
            <li key={detail.field}>
              <span className="font-mono text-xs">{detail.field}</span> — {detail.message}
            </li>
          ))}
        </ul>
      )}

      <p className="mt-2 font-mono text-xs text-red-700/80 dark:text-red-400/80">{error.code}</p>

      {error.requestId && (
        <p className="mt-1 font-mono text-[11px] text-red-700/60 dark:text-red-400/60">
          Quote this to support: {error.requestId}
        </p>
      )}
    </div>
  )
}
