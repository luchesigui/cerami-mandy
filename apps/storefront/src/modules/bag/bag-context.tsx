"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { isLocalPickup, type ShippingOption } from "@lib/shipping/types"

import { resetCheckout, watchCheckout } from "./checkout-draft"
import {
  browserStorage,
  forgetPendingOrder,
  savePendingOrder,
  setPendingExpiry,
  splitBag,
  watchPendingOrders,
  type PendingOrder,
} from "./pending-order"

const STORAGE_KEY = "cerami-bag"

type BagState = {
  ids: string[]
  cep: string
  shipping: ShippingOption | null
}

type BagContextValue = BagState & {
  hydrated: boolean
  checkoutVersion: number
  count: number
  has: (id: string) => boolean
  add: (id: string) => void
  remove: (id: string) => void
  setCep: (cep: string) => void
  setShipping: (option: ShippingOption | null) => void
  clear: () => void
  pending: PendingOrder[]
  // Bag pieces that are not already in a pending order.
  buyIds: string[]
  savePending: (order: PendingOrder) => void
  // Forgets the order and takes the pieces it bought out of the bag.
  settlePending: (orderId: string, boughtIds?: string[]) => void
  extendPending: (orderId: string, expiresAt: string) => void
}

const EMPTY: BagState = { ids: [], cep: "", shipping: null }

const BagContext = createContext<BagContextValue | null>(null)

const readStorage = (): BagState => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return EMPTY
    const parsed = JSON.parse(raw) as Partial<BagState>
    return {
      ...EMPTY,
      ids: Array.isArray(parsed.ids) ? parsed.ids.filter((id) => typeof id === "string") : [],
    }
  } catch {
    return EMPTY
  }
}

export function BagProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<BagState>(EMPTY)
  const [hydrated, setHydrated] = useState(false)
  const [checkoutVersion, setCheckoutVersion] = useState(0)
  const [pending, setPending] = useState<PendingOrder[]>([])
  const excluded = useRef<string | null>(null)

  useEffect(
    () =>
      watchPendingOrders({
        storage: browserStorage(),
        target: window,
        onChange: setPending,
      }),
    []
  )

  useEffect(() => {
    setState(readStorage())
    setHydrated(true)
    return watchCheckout((restore) => {
      if (restore) setState(readStorage())
      else setState((prev) => ({ ...EMPTY, ids: prev.ids }))
      setCheckoutVersion((version) => version + 1)
    })
  }, [])

  useEffect(() => {
    if (!hydrated) return
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ids: state.ids }))
    } catch {
      // Storage unavailable (private mode); the bag lives for this visit only.
    }
  }, [state.ids, hydrated])

  const has = useCallback((id: string) => state.ids.includes(id), [state.ids])

  // Any change to the items invalidates carrier quotes, but local pickup remains valid.
  const add = useCallback((id: string) => {
    setState((prev) =>
      prev.ids.includes(id)
        ? prev
        : {
            ...prev,
            ids: [...prev.ids, id],
            shipping: isLocalPickup(prev.shipping) ? prev.shipping : null,
          }
    )
  }, [])

  const remove = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      ids: prev.ids.filter((item) => item !== id),
      shipping: isLocalPickup(prev.shipping) ? prev.shipping : null,
    }))
  }, [])

  const setCep = useCallback((cep: string) => {
    setState((prev) =>
      prev.cep === cep
        ? prev
        : {
            ...prev,
            cep,
            shipping: isLocalPickup(prev.shipping) ? prev.shipping : null,
          }
    )
  }, [])

  const setShipping = useCallback((shipping: ShippingOption | null) => {
    setState((prev) => ({ ...prev, shipping }))
  }, [])

  const clear = useCallback(() => {
    resetCheckout("paid")
    setState(EMPTY)
  }, [])

  const savePending = useCallback((order: PendingOrder) => {
    setPending(savePendingOrder(browserStorage(), order, Date.now()))
  }, [])

  const settlePending = useCallback(
    (orderId: string, boughtIds: string[] = []) => {
      setPending(
        forgetPendingOrder(browserStorage(), orderId, Date.now()).orders
      )
      if (!boughtIds.length) return
      resetCheckout("paid")
      setState((prev) => ({
        ...prev,
        ids: prev.ids.filter((id) => !boughtIds.includes(id)),
      }))
    },
    []
  )

  const extendPending = useCallback((orderId: string, expiresAt: string) => {
    setPending(
      setPendingExpiry(browserStorage(), orderId, expiresAt, Date.now())
    )
  }, [])

  const { pendingIds, buyIds } = useMemo(
    () => splitBag(state.ids, pending),
    [state.ids, pending]
  )

  // A carrier quote is for a set of pieces, which changes with the pending orders.
  useEffect(() => {
    if (!hydrated) return
    const key = pendingIds.join(",")
    const changed = excluded.current !== null && excluded.current !== key
    excluded.current = key
    if (!changed) return
    setState((prev) =>
      isLocalPickup(prev.shipping) ? prev : { ...prev, shipping: null }
    )
  }, [pendingIds, hydrated])

  const value = useMemo(
    () => ({
      ...state,
      hydrated,
      checkoutVersion,
      count: state.ids.length,
      has,
      add,
      remove,
      setCep,
      setShipping,
      clear,
      pending,
      buyIds,
      savePending,
      settlePending,
      extendPending,
    }),
    [
      state,
      hydrated,
      checkoutVersion,
      has,
      add,
      remove,
      setCep,
      setShipping,
      clear,
      pending,
      buyIds,
      savePending,
      settlePending,
      extendPending,
    ]
  )

  return <BagContext.Provider value={value}>{children}</BagContext.Provider>
}

export function useBag() {
  const context = useContext(BagContext)
  if (!context) {
    throw new Error("useBag must be used within a BagProvider")
  }
  return context
}
