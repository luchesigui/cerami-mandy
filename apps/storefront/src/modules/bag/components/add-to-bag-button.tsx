"use client"

import { useEffect, useRef, useState } from "react"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import FairModeModal from "./fair-mode-modal"
import { getBagProducts } from "../actions"
import { useBag } from "../bag-context"
import { findPendingOrder, payPath } from "../pending-order"

type Props = {
  productId: string
  soldOut: boolean
  reserved?: boolean
  productTitle?: string
}
const buttonClassName =
  "mt-4 inline-flex items-center justify-center self-start rounded-full bg-[#FCAB42] px-10 py-3 text-sm font-bold uppercase tracking-wider text-[#13110C] hover:opacity-90 transition-opacity disabled:cursor-not-allowed disabled:opacity-50"

const AddToBagButton = ({
  productId,
  soldOut,
  reserved: reservedOnLoad = false,
  productTitle,
}: Props) => {
  const { add, has, hydrated, pending } = useBag()
  const order = findPendingOrder(pending, productId)
  const held = !!order
  const wasHeld = useRef(false)
  const [refreshed, setRefreshed] = useState<boolean | null>(null)
  const reserved = refreshed ?? reservedOnLoad
  const [checking, setChecking] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  // The page was rendered while our own reservation may have been in place.
  useEffect(() => {
    if (held) {
      wasHeld.current = true
      return
    }
    if (!wasHeld.current) return
    wasHeld.current = false
    getBagProducts([productId])
      .then(([product]) => product && setRefreshed(product.reserved))
      .catch(() => undefined)
  }, [held, productId])
  if (soldOut)
    return (
      <button
        type="button"
        disabled
        title="Peça vendida"
        className={buttonClassName}
      >
        Vendida
      </button>
    )
  if (order)
    return (
      <div className="flex flex-col items-start">
        <p className="mt-4 text-sm font-bold text-[#13110C]">
          Reservada para você
        </p>
        <a href={payPath(order)} className={buttonClassName}>
          Continuar pagamento
        </a>
      </div>
    )
  if (reserved && !(hydrated && has(productId)))
    return (
      <button
        type="button"
        disabled
        title="Alguém está finalizando a compra desta peça"
        className={buttonClassName}
      >
        Reservada
      </button>
    )
  if (hydrated && has(productId))
    return (
      <LocalizedClientLink href="/sacola" className={buttonClassName}>
        Na sacola - ver sacola
      </LocalizedClientLink>
    )
  async function click() {
    if (checking) return
    setChecking(true)
    try {
      const response = await fetch("/api/modo-feirinha", { cache: "no-store" })
      const mode = await response.json()
      if (response.ok && mode.active) setModalOpen(true)
      else add(productId)
    } catch {
      add(productId)
    } finally {
      setChecking(false)
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={!hydrated || checking}
        onClick={click}
        className={buttonClassName}
      >
        Comprar
      </button>
      <FairModeModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        productId={productId}
        productTitle={productTitle}
      />
    </>
  )
}
export default AddToBagButton
