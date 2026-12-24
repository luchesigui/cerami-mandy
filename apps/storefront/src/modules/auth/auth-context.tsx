"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react"
import { usePathname, useRouter } from "next/navigation"

import { CHECKOUT_RESET, discardCheckoutDraft, resetCheckout } from "@modules/bag/checkout-draft"
import { clearPendingOrders } from "@modules/bag/pending-order"

export type CustomerSession = {
  name?: string
  email?: string
}

type AuthContextValue = {
  authenticated: boolean
  customer: CustomerSession | null
  loaded: boolean
  refresh: () => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function notifyAuthChange() {
  if (typeof window !== "undefined") {
    resetCheckout("account")
    window.dispatchEvent(new Event("cm:auth-change"))
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [authenticated, setAuthenticated] = useState(false)
  const [customer, setCustomer] = useState<CustomerSession | null>(null)
  const [loaded, setLoaded] = useState(false)
  const pathname = usePathname()
  const router = useRouter()
  const [, startTransition] = useTransition()

  const request = useRef(0)
  const identity = useRef<string | null | undefined>(undefined)
  const fetchSession = useCallback(async () => {
    const id = ++request.current
    let next: CustomerSession | null = null
    try {
      const res = await fetch("/api/auth/sessao", { cache: "no-store" })
      if (res.ok) {
        const data = await res.json()
        if (data.authenticated) next = data.customer ?? null
      }
    } catch {
      // Session unavailable. Do not retain a previous customer's details.
    }
    if (request.current !== id) return
    const email = next?.email ?? null
    if (identity.current !== undefined && identity.current !== email) resetCheckout("account")
    identity.current = email
    setAuthenticated(!!next)
    setCustomer(next)
    setLoaded(true)
  }, [])

  useEffect(() => {
    fetchSession()
  }, [fetchSession, pathname])

  useEffect(() => {
    const handleAuthChange = () => {
      setLoaded(false)
      setAuthenticated(false)
      setCustomer(null)
      identity.current = undefined
      fetchSession()
    }
    const storage = (event: StorageEvent) => {
      if (event.key !== CHECKOUT_RESET && event.key !== null) return
      if (!event.newValue?.startsWith("paid:")) handleAuthChange()
    }
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) handleAuthChange()
    }
    window.addEventListener("cm:auth-change", handleAuthChange)
    window.addEventListener("storage", storage)
    window.addEventListener("pageshow", restored)
    window.addEventListener("focus", fetchSession)
    return () => {
      window.removeEventListener("cm:auth-change", handleAuthChange)
      window.removeEventListener("storage", storage)
      window.removeEventListener("pageshow", restored)
      window.removeEventListener("focus", fetchSession)
    }
  }, [fetchSession])

  const refresh = useCallback(async () => {
    await fetchSession()
  }, [fetchSession])

  const logout = useCallback(async () => {
    discardCheckoutDraft()
    clearPendingOrders()
    try {
      await fetch("/api/auth/sair", { method: "POST" })
    } catch {
      // ignore network errors on logout
    }
    setAuthenticated(false)
    setCustomer(null)
    notifyAuthChange()
    startTransition(() => {
      router.push("/")
      router.refresh()
    })
  }, [router])

  return (
    <AuthContext.Provider
      value={{
        authenticated,
        customer,
        loaded,
        refresh,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider")
  }
  return context
}
