"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"
import LocalizedClientLink from "@modules/common/components/localized-client-link"

import { useBag } from "../bag-context"
import BagItems from "../components/bag-items"
import OrderSummary from "../components/order-summary"
import PendingOrders from "../components/pending-orders"
import ShippingCalculator from "../components/shipping-calculator"
import { findPendingOrder, orderPath, payPath } from "../pending-order"
import { useBagProducts } from "../use-bag-products"

const BagContent = ({ addProductId }: { addProductId?: string }) => {
  const router = useRouter()
  const { count, hydrated, shipping, add, has, pending, buyIds } = useBag()
  const { items, missing, subtotal, hasUnavailable, loading } = useBagProducts()

  useEffect(() => {
    if (!hydrated || !addProductId) return
    if (!has(addProductId)) add(addProductId)
    router.replace("/sacola")
  }, [hydrated, addProductId, add, has, router])

  if (!hydrated || (loading && count > 0)) {
    return (
      <div className="px-6 py-24 text-center text-sm text-[#13110C]/60">
        Carregando sacola...
      </div>
    )
  }

  if (!count) {
    return (
      <div className="flex flex-col items-center px-6 py-24 text-center text-[#13110C]">
        <h1 className="text-2xl font-bold">Sua sacola está vazia</h1>
        <p className="mt-3 text-sm text-[#13110C]/70">
          Cada peça é única. Escolha a sua na vitrine.
        </p>
        <LocalizedClientLink
          href="/"
          className="mt-8 rounded-full bg-[#FCAB42] px-10 py-3.5 text-base font-bold uppercase text-[#13110C]"
        >
          Ver peças
        </LocalizedClientLink>
      </div>
    )
  }

  const canCheckout = !!shipping && !hasUnavailable
  // Set when every piece in the bag already belongs to a pending order.
  const onlyPending = buyIds.length
    ? undefined
    : findPendingOrder(pending, items[0]?.id ?? missing[0])

  return (
    <div className="mx-auto grid max-w-[1100px] grid-cols-1 gap-10 px-4 py-12 text-[#13110C] sm:px-10 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div>
        <h1 className="text-2xl font-bold uppercase tracking-wide">Sacola</h1>
        <div className="mt-6">
          <BagItems items={items} missing={missing} />
        </div>
      </div>

      {onlyPending ? (
        <aside className="h-fit space-y-4 rounded-3xl bg-[#FFF6E8] p-6 text-center">
          <p className="text-sm text-[#13110C]/70">
            Falta só o pagamento para essas peças serem suas.
          </p>
          <a
            href={payPath(onlyPending)}
            className="block rounded-full bg-[#FCAB42] px-10 py-3.5 text-base font-bold uppercase"
          >
            Continuar pagamento
          </a>
          <LocalizedClientLink
            href={orderPath(onlyPending)}
            className="inline-block text-xs uppercase underline underline-offset-2"
          >
            Ver pedido
          </LocalizedClientLink>
        </aside>
      ) : (
        <aside className="h-fit space-y-8 rounded-3xl bg-[#FFF6E8] p-6">
          {buyIds.length < count && (
            <p className="text-sm text-[#13110C]/70">
              As peças reservadas para você ficam fora desta compra: o pagamento
              delas é no pedido em aberto.
            </p>
          )}
          <ShippingCalculator />
          <OrderSummary subtotal={subtotal} />
          {canCheckout ? (
            <LocalizedClientLink
              href="/finalizar"
              className="block rounded-full bg-[#FCAB42] px-10 py-3.5 text-center text-base font-bold uppercase"
            >
              Finalizar compra
            </LocalizedClientLink>
          ) : (
            <div>
              <button
                type="button"
                disabled
                className="w-full cursor-not-allowed rounded-full bg-[#FCAB42]/50 px-10 py-3.5 text-base font-bold uppercase"
              >
                Finalizar compra
              </button>
              <p className="mt-2 text-center text-xs text-[#13110C]/60">
                {hasUnavailable
                  ? "Remova as peças indisponíveis para continuar."
                  : "Escolha a entrega ou retirada para continuar."}
              </p>
            </div>
          )}
        </aside>
      )}
    </div>
  )
}

const BagTemplate = (props: { addProductId?: string }) => (
  <>
    <PendingOrders />
    <BagContent {...props} />
  </>
)

export default BagTemplate
