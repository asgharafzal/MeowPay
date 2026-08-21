'use client'

import type { CatSummary } from '@meowpay/shared'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

/**
 * Who the browser is currently acting as.
 *
 * This is a demo sign-in, and the README says so plainly: the API identifies a
 * cat by a `X-Cat-Id` header with no secret attached, so anyone who knows a
 * cat's id can act as them. It is the shape of a session, not a real one.
 *
 * It is kept deliberately thin - id, handle, name - so replacing it with a real
 * token means changing this file and the one header in lib/api.ts.
 */
const STORAGE_KEY = 'meowpay.currentCat'

interface SessionValue {
  cat: CatSummary | null
  /** False until localStorage has been read, so we do not flash the wrong screen. */
  ready: boolean
  signIn: (cat: CatSummary) => void
  signOut: () => void
}

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [cat, setCat] = useState<CatSummary | null>(null)
  const [ready, setReady] = useState(false)

  // Read on mount, not during render: localStorage does not exist on the
  // server, and reading it during render would make the first client render
  // disagree with the server's HTML.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY)
      if (stored) setCat(JSON.parse(stored) as CatSummary)
    } catch {
      // A corrupted value should log you out, not crash the app.
      window.localStorage.removeItem(STORAGE_KEY)
    }
    setReady(true)
  }, [])

  const signIn = useCallback((next: CatSummary) => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    setCat(next)
  }, [])

  const signOut = useCallback(() => {
    window.localStorage.removeItem(STORAGE_KEY)
    setCat(null)
  }, [])

  const value = useMemo(() => ({ cat, ready, signIn, signOut }), [cat, ready, signIn, signOut])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used inside a SessionProvider.')
  return value
}
