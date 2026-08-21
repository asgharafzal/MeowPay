'use client'

import { useCallback, useState } from 'react'

/**
 * An idempotency key that lives as long as one payment attempt.
 *
 * This hook is small and the timing is the entire point.
 *
 * The key is created ONCE, when the send form opens - not when the button is
 * pressed. If it were minted per click, a cat who double-taps sends two
 * different keys, the server sees two different requests, and the whole
 * mechanism becomes decoration. The server side would be perfect and the money
 * would still go twice.
 *
 * The key changes only after a payment finishes, because the next payment is a
 * new attempt and needs a new name. A refused payment keeps its key: retrying
 * it is still the same attempt, and should get the same answer.
 */
export function usePaymentAttempt(): { key: string; startNewAttempt: () => void } {
  // The initialiser runs once, on mount. `useState(crypto.randomUUID())` would
  // generate a new value on every render and throw it away - which looks
  // identical and is completely wrong.
  const [key, setKey] = useState(() => crypto.randomUUID())

  const startNewAttempt = useCallback(() => {
    setKey(crypto.randomUUID())
  }, [])

  return { key, startNewAttempt }
}
