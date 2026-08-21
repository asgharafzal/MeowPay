import { formatTreats } from '@meowpay/shared'

/**
 * Treats on screen.
 *
 * The value handed in is always a whole number of crumbs. The decimal point
 * appears here and nowhere else - it is a display choice, like a date format,
 * and it never travels back to the server.
 *
 * `formatTreats` comes from the shared package, so the browser and the API
 * agree on what 12345 crumbs looks like without either one owning a copy of
 * the maths.
 */
export function Treats({
  crumbs,
  className = '',
  showSign = false,
}: {
  crumbs: number
  className?: string
  showSign?: boolean
}) {
  const sign = showSign && crumbs > 0 ? '+' : ''

  return (
    // tabular-nums keeps the digits in fixed-width columns, so a list of
    // amounts lines up at the decimal point instead of wobbling.
    <span className={`tabular-nums ${className}`}>
      {sign}
      {formatTreats(crumbs)}
    </span>
  )
}
