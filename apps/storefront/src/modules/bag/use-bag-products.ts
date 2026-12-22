"use client"

import { useEffect, useState } from "react"

import { getBagProducts, type BagProduct } from "./actions"
import { useBag } from "./bag-context"

export function summarizeBag(
  ids: string[],
  buyIds: string[],
  products: BagProduct[],
  loading: boolean
) {
  // Ids that no longer exist in Sanity (deleted pieces) count as unavailable.
  const missing = ids.filter((id) => !products.some((p) => p.id === id))
  const items = ids.flatMap((id) => products.filter((p) => p.id === id))
  // Only the pieces still to be bought count for this purchase.
  const buyItems = items.filter((item) => buyIds.includes(item.id))
  const buyMissing = missing.filter((id) => buyIds.includes(id))
  const subtotal = buyItems
    .filter((item) => item.available)
    .reduce((sum, item) => sum + item.price, 0)
  const hasUnavailable =
    !loading &&
    (buyItems.some((item) => !item.available) || buyMissing.length > 0)

  return { items, missing, buyItems, buyMissing, subtotal, hasUnavailable }
}

// Resolves the stored ids against Sanity so prices and availability are current.
export function useBagProducts() {
  const { ids, buyIds, pending, hydrated } = useBag()
  const [result, setResult] = useState<{
    key: string | null
    products: BagProduct[]
  }>({ key: null, products: [] })
  const idsKey = ids.join(",")
  // Availability is asked again when a reservation of ours starts or ends.
  const key = `${idsKey}|${pending.flatMap((o) => o.productIds).join(",")}`

  useEffect(() => {
    if (!hydrated) return
    let cancelled = false
    getBagProducts(idsKey ? idsKey.split(",") : [])
      .catch(() => [])
      .then((products) => {
        if (!cancelled) setResult({ key, products })
      })
    return () => {
      cancelled = true
    }
  }, [key, idsKey, hydrated])

  const { products } = result
  const loading = result.key !== key

  return { ...summarizeBag(ids, buyIds, products, loading), loading }
}
