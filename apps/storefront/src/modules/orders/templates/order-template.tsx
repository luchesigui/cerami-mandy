"use client"

import { useSearchParams } from "next/navigation"
import { useEffect, useMemo, useState } from "react"

import type { PublicOrder } from "@lib/orders"
import { isLocalPickupId } from "@lib/shipping/types"
import { useBag } from "@modules/bag/bag-context"
import { browserStorage, followOrder } from "@modules/bag/pending-order"
import Link from "next/link"
import { formatShippingPrice } from "@/sanity/format"

import { initialPollState, pollOrder } from "../order-polling"
import OrderPlaceholder from "./order-placeholder"

const CAPTURE_METHODS: Record<string, string> = {
  pix: "Pix",
  credit_card: "cartão de crédito",
}

type Props = { orderId: string; token: string }

const useCountdown = (expiresAt: string | null | undefined) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  if (!expiresAt) return null
  const remaining = Math.max(0, new Date(expiresAt).getTime() - now)
  const minutes = Math.floor(remaining / 60000)
  const seconds = Math.floor((remaining % 60000) / 1000)
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

const Summary = ({ order }: { order: PublicOrder }) => {
  const isPickup = isLocalPickupId(order.shipping?.serviceId)

  return (
    <section className="space-y-4 rounded-3xl bg-[#FFF6E8] p-6 text-sm">
      <ul className="space-y-1">
        {order.items.map((item, index) => (
          <li key={index} className="flex justify-between gap-4">
            <span>{item.title}</span>
            <span>{formatShippingPrice(item.price ?? 0)}</span>
          </li>
        ))}
        <li className="flex justify-between gap-4">
          <span>
            {isPickup
              ? "Retirada no local"
              : `Frete ${order.shipping?.company} ${order.shipping?.name}`}
          </span>
          <span>
            {order.shippingTotal === 0
              ? "Grátis"
              : formatShippingPrice(order.shippingTotal ?? 0)}
          </span>
        </li>
      </ul>
      <p className="flex justify-between border-t border-[#13110C]/15 pt-3 text-base font-bold">
        <span>Total</span>
        <span>{formatShippingPrice(order.total ?? 0)}</span>
      </p>
      {isPickup ? (
        <p className="text-[#13110C]/70">
          <strong>Retirada no local:</strong> entraremos em contato para combinar a entrega em mãos.
        </p>
      ) : (
        order.address && (
          <p className="text-[#13110C]/70">
            Entrega em {order.address.street}, {order.address.number}
            {order.address.complement ? ` - ${order.address.complement}` : ""},{" "}
            {order.address.neighborhood}, {order.address.city}/{order.address.state}
          </p>
        )
      )}
    </section>
  )
}

const OrderTemplate = ({ orderId, token }: Props) => {
  const { clear, settlePending } = useBag()
  const searchParams = useSearchParams()
  // On the way back from InfinitePay the URL carries transaction_nsu and slug,
  // which the API uses to confirm the payment.
  const returnParams = ["transaction_nsu", "slug", "receipt_url"]
    .flatMap((key) => {
      const value = searchParams.get(key)
      return value ? [`${key}=${encodeURIComponent(value)}`] : []
    })
    .join("&")
  const returning = returnParams !== ""
  const endpoint = `/api/pedidos/${orderId}?t=${encodeURIComponent(token)}${
    returnParams ? `&${returnParams}` : ""
  }`
  const payUrl = `/api/pedidos/${orderId}/pagar?t=${encodeURIComponent(
    token
  )}&back=${encodeURIComponent(`/pedido/${orderId}`)}`

  const [poll, setPoll] = useState(() => initialPollState(returning))
  const { order } = poll
  const countdown = useCountdown(order?.expiresAt)

  useEffect(
    () => pollOrder({ endpoint, returning, onState: setPoll }),
    [endpoint, returning]
  )

  // One effect for the bag and the pending order, so neither undoes the other.
  const follow = useMemo(() => followOrder(orderId, browserStorage), [orderId])
  const status = order?.status
  useEffect(() => {
    const step = follow(status, returning)
    if (step.kind === "wait") return
    settlePending(orderId, step.kind === "remove" ? step.productIds : [])
    if (step.kind === "clear") clear()
  }, [follow, status, returning, orderId, settlePending, clear])

  if (!order) {
    return (
      <OrderPlaceholder
        notFound={poll.notFound}
        failing={poll.failing}
        returning={returning}
      />
    )
  }

  const method = order.payment ? CAPTURE_METHODS[order.payment.captureMethod] : null

  return (
    <div className="mx-auto max-w-[560px] space-y-8 px-4 py-12 text-[#13110C]">
      <p className="text-xs font-bold uppercase tracking-wide text-[#13110C]/60">
        Pedido {order.number}
      </p>

      {order.status === "aguardando_pagamento" && (
        <section className="space-y-5 text-center">
          <h1 className="text-2xl font-bold">Sua peça está reservada</h1>
          {order.fairMode || order.fairMode === null ? (
            <p className="text-sm text-[#13110C]/70">
              {order.fairMode
                ? "Os pagamentos pelo site estão pausados durante a feirinha."
                : "O pagamento está temporariamente indisponível. Tente de novo em instantes."}{" "}
              Sua reserva termina em <strong>{countdown}</strong>.
            </p>
          ) : (
            <>
              <p className="text-sm text-[#13110C]/70">
                Conclua o pagamento em até <strong>{countdown}</strong>. Você pode pagar
                com Pix ou cartão de crédito em até 12x, no ambiente seguro da
                InfinitePay.
              </p>
              <a
                href={payUrl}
                className="inline-block rounded-full bg-[#FCAB42] px-10 py-3.5 text-base font-bold uppercase"
              >
                Ir para pagamento
              </a>
            </>
          )}
          <p className="text-xs text-[#13110C]/60">
            Já pagou? Esta página atualiza sozinha quando o pagamento for confirmado.
          </p>
        </section>
      )}

      {order.status === "pago" && (
        <section className="space-y-3 text-center">
          <h1 className="text-2xl font-bold">Pedido confirmado!</h1>
          <p className="text-sm text-[#13110C]/70">
            Obrigada, {order.customerName.split(" ")[0]}! Recebemos seu pagamento
            {method ? ` via ${method}` : ""}
            {order.payment && order.payment.installments > 1
              ? ` em ${order.payment.installments}x`
              : ""}{" "}
            e sua peça será embalada com carinho.{" "}
            {isLocalPickupId(order.shipping?.serviceId)
              ? "Entraremos em contato pelo WhatsApp/e-mail para combinar a retirada no local."
              : `Prazo de entrega: até ${order.shipping?.deliveryDays} dias úteis após o envio.`}
          </p>
          {order.payment?.receiptUrl && (
            <a
              href={order.payment.receiptUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-sm underline underline-offset-2"
            >
              Ver comprovante
            </a>
          )}
          <p className="text-xs text-[#13110C]/60">
            Guarde o link desta página para acompanhar seu pedido.
          </p>
        </section>
      )}

      {order.status === "enviado" && (
        <section className="space-y-4 text-center">
          <div className="inline-block rounded-full bg-[#FCAB42]/20 px-4 py-1 text-xs font-bold uppercase tracking-wider text-[#13110C]">
            Em trânsito
          </div>
          <h1 className="text-2xl font-bold">Seu pedido foi enviado!</h1>
          <p className="text-sm text-[#13110C]/70">
            Sua peça foi embalada com muito carinho e já está a caminho do endereço de entrega.
          </p>
          {order.trackingCode && (
            <div className="mx-auto max-w-[380px] rounded-2xl border border-[#13110C]/15 bg-[#FFF6E8] p-5 text-left space-y-2">
              <p className="text-xs font-bold uppercase tracking-wide text-[#13110C]/60">
                Código de rastreio
              </p>
              <p className="font-mono text-base font-bold tracking-wider text-[#13110C]">
                {order.trackingCode}
              </p>
              <a
                href={`https://melhorrastreio.com.br/rastreio/${order.trackingCode}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-block rounded-full bg-[#13110C] px-5 py-2 text-xs font-bold uppercase text-white hover:bg-[#13110C]/80 transition-colors"
              >
                Rastrear encomenda ↗
              </a>
            </div>
          )}
        </section>
      )}

      {order.status === "entregue" && (
        <section className="space-y-3 text-center">
          <div className="inline-block rounded-full bg-[#FFF6E8] border border-[#13110C]/15 px-4 py-1 text-xs font-bold uppercase tracking-wider text-[#13110C]">
            Entregue
          </div>
          <h1 className="text-2xl font-bold">Pedido entregue!</h1>
          <p className="text-sm text-[#13110C]/70">
            Esperamos que sua nova peça traga muita alegria e beleza para os seus momentos.
          </p>
        </section>
      )}

      {order.status === "pago_conflito" && (
        <section className="space-y-3 text-center">
          <h1 className="text-2xl font-bold">Recebemos seu pagamento, mas...</h1>
          <p className="text-sm text-[#13110C]/70">
            A reserva tinha expirado e a peça foi vendida para outra pessoa antes da
            confirmação. Vamos estornar o valor integral e entrar em contato pelo
            e-mail {order.email}. Desculpe pelo transtorno.
          </p>
        </section>
      )}

      {(order.status === "expirado" || order.status === "cancelado") && (
        <section className="space-y-5 text-center">
          <h1 className="text-2xl font-bold">A reserva expirou</h1>
          <p className="text-sm text-[#13110C]/70">
            O pagamento não foi concluído a tempo e a peça foi liberada. Se ela ainda
            estiver disponível, é só tentar de novo.
          </p>
          <Link
            href="/sacola"
            className="inline-block rounded-full bg-[#FCAB42] px-10 py-3.5 text-base font-bold uppercase"
          >
            Voltar para a sacola
          </Link>
        </section>
      )}

      <Summary order={order} />
    </div>
  )
}

export default OrderTemplate
