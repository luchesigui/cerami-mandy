"use client"

import { useEffect, useState } from "react"

import LocalizedClientLink from "@modules/common/components/localized-client-link"

import { useBag } from "../bag-context"
import {
  checkPendingOrder,
  orderPath,
  payPath,
  type PendingOrder,
} from "../pending-order"

const timeLeft = (expiresAt: string, now: number) => {
  const seconds = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

const PendingOrderCard = ({ order }: { order: PendingOrder }) => {
  const { settlePending, extendPending } = useBag()
  const [now, setNow] = useState(() => Date.now())
  const headingId = `pending-order-${order.orderId}`

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  // Asked once per order shown: it may have been paid or ended meanwhile.
  useEffect(() => {
    checkPendingOrder(order).then((result) => {
      if (result.kind === "paid") {
        settlePending(order.orderId, order.productIds)
      } else if (result.kind === "gone") {
        settlePending(order.orderId)
      } else if (result.kind === "waiting" && result.expiresAt) {
        extendPending(order.orderId, result.expiresAt)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.orderId])

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-3xl border border-[#13110C]/15 bg-[#FFF6E8] p-6 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <h2 id={headingId} className="text-base font-bold">
          {order.productIds.length === 1
            ? "Sua peça está esperando o pagamento"
            : "Suas peças estão esperando o pagamento"}
        </h2>
        <p className="mt-1 text-sm text-[#13110C]/70">
          Pague até as{" "}
          {new Date(order.expiresAt).toLocaleTimeString("pt-BR", {
            hour: "2-digit",
            minute: "2-digit",
          })}{" "}
          para não perder a reserva.
          {/* Hidden from screen readers so the ticking is never read out. */}
          <span aria-hidden="true" className="font-bold text-[#13110C]">
            {" "}
            Faltam {timeLeft(order.expiresAt, now)}
          </span>
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-center gap-2">
        <a
          href={payPath(order)}
          className="rounded-full bg-[#FCAB42] px-8 py-3 text-sm font-bold uppercase"
        >
          Continuar pagamento
        </a>
        <LocalizedClientLink
          href={orderPath(order)}
          className="text-xs uppercase underline underline-offset-2"
        >
          Ver pedido
        </LocalizedClientLink>
      </div>
    </section>
  )
}

const PendingOrders = () => {
  const { pending, hydrated } = useBag()
  if (!hydrated || !pending.length) return null

  return (
    <div className="mx-auto max-w-[1100px] space-y-4 px-4 pt-8 text-[#13110C] sm:px-10">
      {pending.map((order) => (
        <PendingOrderCard key={order.orderId} order={order} />
      ))}
    </div>
  )
}

export default PendingOrders
