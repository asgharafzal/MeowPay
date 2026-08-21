'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { useSession } from '@/lib/session'

/** The bar at the top of every signed-in screen. */
export function Chrome({ children }: { children: React.ReactNode }) {
  const { cat, signOut } = useSession()
  const router = useRouter()

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-xl flex-col px-5 py-8">
      <header className="mb-8 flex items-baseline justify-between border-b border-black/10 pb-4 dark:border-white/10">
        <Link href="/wallet" className="text-lg font-semibold tracking-tight">
          MeowPay
        </Link>

        {cat && (
          <div className="flex items-baseline gap-3 text-sm">
            <span className="font-mono text-black/60 dark:text-white/60">{cat.handle}</span>
            <button
              type="button"
              onClick={() => {
                signOut()
                router.push('/')
              }}
              className="text-black/50 underline-offset-2 hover:underline dark:text-white/50"
            >
              switch cat
            </button>
          </div>
        )}
      </header>

      <main className="flex-1">{children}</main>

      <footer className="mt-10 border-t border-black/10 pt-4 text-xs text-black/40 dark:border-white/10 dark:text-white/40">
        A take-home slice. Signing in is a cat picker, not real authentication.
      </footer>
    </div>
  )
}
