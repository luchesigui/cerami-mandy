import "server-only"

import crypto from "node:crypto"

import {
  BR_STATES,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  maskCpf,
  maskPhone,
} from "@lib/br-documents"
import {
  createCheckoutLink,
  isMockRefused,
  MOCK_REFUSED_HINT,
  PaymentProviderError,
} from "@lib/payments/infinitepay"
import { getFairMode } from "@lib/fair-mode"
import { safeEqual } from "@lib/safe-equal"
import { getOrCreateCustomer } from "@lib/auth/customer"
import {
  sendOrderShippedEmail,
} from "@lib/email"
import { isValidCep, normalizeCep } from "@lib/shipping/cep"
import { afterResponse } from "@lib/util/after-response"
import { getSiteUrl } from "@lib/util/deploy-env"
import {
  quoteShipping,
  ShippingQuoteError,
  type ShippingPackage,
} from "@lib/shipping/melhor-envio"
import {
  isLocalPickupId,
  LOCAL_PICKUP_OPTION,
  type ShippingOption,
} from "@lib/shipping/types"
import {
  BAG_PRODUCTS_QUERY,
  ORDER_BY_ID_QUERY,
  ORDER_BY_NUMBER_QUERY,
} from "@/sanity/queries"
import { serverClient } from "@/sanity/server-client"
import { writeClient } from "@/sanity/write-client"

import { closeOrder } from "./payment"
import {
  existingDrafts,
  getOrder,
  patchOrder,
  retryOnConflict,
  type Order,
} from "./store"

export { closeOrder, confirmPayment } from "./payment"
export type { PaymentHint, PaymentOutcome } from "./payment"
export { generateShipmentForOrder, hasFinishedLabel } from "./shipment"
export { getOrder, RevisionConflictError, type Order } from "./store"

// InfinitePay links never expire, so the reservation window is ours to enforce:
// /pedido/[id]/pagar only redirects to the link while it is valid.
const RESERVATION_MS = 30 * 60 * 1000
const COUNTER_ID = "order.counter"
const FIRST_ORDER_NUMBER = 1001

export class OrderError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

export type CheckoutInput = {
  customer: { name: string; email: string; phone: string; cpf: string }
  address: {
    cep: string
    street: string
    number: string
    complement?: string
    neighborhood: string
    city: string
    state: string
  }
  productIds: string[]
  shippingServiceId: number
}

const str = (value: unknown, max = 200) =>
  typeof value === "string" ? value.trim().slice(0, max) : ""

export function parseCheckoutInput(body: unknown): CheckoutInput {
  const b = (body ?? {}) as Record<string, Record<string, unknown> | unknown>
  const c = (b.customer ?? {}) as Record<string, unknown>
  const a = (b.address ?? {}) as Record<string, unknown>

  const input: CheckoutInput = {
    customer: {
      name: str(c.name, 100),
      email: str(c.email).toLowerCase(),
      phone: str(c.phone, 30),
      cpf: str(c.cpf, 20),
    },
    address: {
      cep: normalizeCep(str(a.cep, 12)),
      street: str(a.street),
      number: str(a.number, 20),
      complement: str(a.complement) || undefined,
      neighborhood: str(a.neighborhood),
      city: str(a.city),
      state: str(a.state, 2).toUpperCase(),
    },
    productIds: Array.isArray(b.productIds)
      ? b.productIds.filter(
          (id, index, all): id is string =>
            typeof id === "string" && all.indexOf(id) === index
        )
      : [],
    shippingServiceId: Number(b.shippingServiceId),
  }

  const problems = [
    input.customer.name.split(/\s+/).length < 2 && "nome completo",
    !isValidEmail(input.customer.email) && "e-mail",
    !isValidPhone(input.customer.phone) && "telefone",
    !isValidCpf(input.customer.cpf) && "CPF",
    !isValidCep(input.address.cep) && "CEP",
    !input.address.street && "rua",
    !input.address.number && "número",
    !input.address.neighborhood && "bairro",
    !input.address.city && "cidade",
    !BR_STATES.includes(input.address.state) && "UF",
    (!input.productIds.length || input.productIds.length > 20) && "peças",
    !Number.isInteger(input.shippingServiceId) && "frete",
  ].filter(Boolean)

  if (problems.length) {
    throw new OrderError(`Confira: ${problems.join(", ")}.`, 400)
  }

  return input
}

const toCents = (value: number) => Math.round(value * 100)

async function nextOrderNumber() {
  const result = await writeClient
    .transaction()
    .createIfNotExists({
      _id: COUNTER_ID,
      _type: "orderCounter",
      value: FIRST_ORDER_NUMBER - 1,
    })
    .patch(COUNTER_ID, (patch) => patch.inc({ value: 1 }))
    .commit({ returnDocuments: true })

  const counter = result.find((doc) => doc._id === COUNTER_ID) as
    | { value?: number }
    | undefined
  return `CM-${counter?.value ?? FIRST_ORDER_NUMBER}`
}

async function assertCheckoutOpen() {
  if (await getFairMode()) {
    throw new OrderError(
      "Estamos em uma feirinha agora, por isso não é possível finalizar compras pelo site. Fale com a gente pelo WhatsApp.",
      409
    )
  }
}

export async function createOrder(input: CheckoutInput) {
  if (isMockRefused()) {
    console.error(`[checkout] ${MOCK_REFUSED_HINT}`)
    throw new OrderError(
      "O pagamento está indisponível no momento. Tente novamente mais tarde.",
      503
    )
  }
  await assertCheckoutOpen()
  const products = await serverClient.fetch(BAG_PRODUCTS_QUERY, {
    ids: input.productIds,
  })

  const packages: ShippingPackage[] = []
  const items = input.productIds.map((id) => {
    const product = products.find((p) => p._id === id)
    if (!product?.available || !product.price) {
      throw new OrderError(
        product?.reserved
          ? `"${product.title}" acabou de ser reservada por outra pessoa.`
          : "Uma das peças da sacola não está mais disponível.",
        409
      )
    }
    const shipping = product.shipping
    if (
      !shipping?.weightGrams ||
      !shipping.heightCm ||
      !shipping.widthCm ||
      !shipping.lengthCm
    ) {
      throw new OrderError(
        `Não conseguimos calcular o frete de "${product.title}".`,
        422
      )
    }
    packages.push({
      id,
      price: product.price,
      weightGrams: shipping.weightGrams,
      heightCm: shipping.heightCm,
      widthCm: shipping.widthCm,
      lengthCm: shipping.lengthCm,
    })
    return {
      id,
      rev: product._rev,
      title: product.title ?? "",
      price: product.price,
    }
  })

  let shippingOption: ShippingOption | undefined
  if (isLocalPickupId(input.shippingServiceId)) {
    shippingOption = LOCAL_PICKUP_OPTION
  } else {
    try {
      const options = await quoteShipping({
        toCep: input.address.cep,
        packages,
      })
      shippingOption = options.find((o) => o.id === input.shippingServiceId)
    } catch (err) {
      if (err instanceof ShippingQuoteError) {
        console.error("[checkout] shipping quote failed:", err.message)
        throw new OrderError(
          "Não foi possível confirmar o frete. Tente novamente.",
          502
        )
      }
      throw err
    }
  }
  if (!shippingOption) {
    throw new OrderError(
      "O frete mudou. Escolha a opção de entrega de novo.",
      409
    )
  }

  const subtotal = items.reduce((sum, item) => sum + item.price, 0)
  const total = (toCents(subtotal) + toCents(shippingOption.price)) / 100
  const orderId = `order.${crypto.randomUUID()}`
  const accessToken = crypto.randomBytes(24).toString("base64url")
  const number = await nextOrderNumber()
  const now = new Date()
  const reservedUntil = new Date(now.getTime() + RESERVATION_MS).toISOString()

  const drafts = await existingDrafts(items.map((item) => item.id))
  const tx = writeClient.transaction().create({
    _id: orderId,
    _type: "order",
    number,
    status: "aguardando_pagamento",
    accessToken,
    customer: {
      name: input.customer.name,
      email: input.customer.email,
      phone: maskPhone(input.customer.phone),
      cpf: maskCpf(input.customer.cpf),
    },
    address: input.address,
    items: items.map((item) => ({
      _key: crypto.randomUUID().slice(0, 8),
      _type: "orderItem",
      product: { _type: "reference", _ref: item.id, _weak: true },
      title: item.title,
      price: item.price,
    })),
    shipping: {
      serviceId: shippingOption.id,
      company: shippingOption.company,
      name: shippingOption.name,
      price: shippingOption.price,
      deliveryDays: shippingOption.deliveryDays,
    },
    subtotal,
    shippingTotal: shippingOption.price,
    total,
    processedEvents: [],
    createdAt: now.toISOString(),
    // Set with the reservation: every order waiting for payment has an end.
    payment: { provider: "infinitepay", expiresAt: reservedUntil },
  })
  for (const item of items) {
    // ifRevisionId makes a concurrent checkout of the same piece fail the whole transaction.
    tx.patch(item.id, (patch) =>
      patch.ifRevisionId(item.rev).set({ reservedUntil, reservedBy: orderId })
    )
    const draftId = `drafts.${item.id}`
    if (drafts.has(draftId)) {
      tx.patch(draftId, (patch) =>
        patch.set({ reservedUntil, reservedBy: orderId })
      )
    }
  }

  try {
    await tx.commit()
  } catch (err) {
    console.error("[checkout] reservation failed:", (err as Error).message)
    throw new OrderError(
      "Uma das peças acabou de ser reservada por outra pessoa.",
      409
    )
  }

  try {
    // The fair may have started while we quoted shipping or reserved stock.
    // Cancel the hold below before a payment link can be issued.
    await assertCheckoutOpen()
    const baseUrl = getSiteUrl()
    const publicId = orderId.replace(/^order\./, "")
    const webhookSecret = process.env.INFINITEPAY_WEBHOOK_SECRET
    const checkoutUrl = await createCheckoutLink({
      orderNsu: publicId,
      items: [
        ...items.map((item) => ({
          description: item.title,
          priceCents: toCents(item.price),
        })),
        ...(shippingOption.price > 0
          ? [
              {
                description: `Frete ${shippingOption.company} ${shippingOption.name}`,
                priceCents: toCents(shippingOption.price),
              },
            ]
          : []),
      ],
      customer: {
        name: input.customer.name,
        email: input.customer.email,
        phone: maskPhone(input.customer.phone),
      },
      address: {
        cep: input.address.cep,
        street: input.address.street,
        neighborhood: input.address.neighborhood,
        number: input.address.number,
        complement: input.address.complement,
      },
      redirectUrl: `${baseUrl}/pedido/${publicId}?t=${accessToken}`,
      // InfinitePay can only reach a public https URL; locally the return page confirms.
      webhookUrl:
        baseUrl.startsWith("https://") && webhookSecret
          ? `${baseUrl}/api/webhooks/infinitepay?secret=${webhookSecret}`
          : undefined,
    })

    await assertCheckoutOpen()
    await patchOrder(writeClient.transaction(), orderId, (patch) =>
      patch.set({ "payment.checkoutUrl": checkoutUrl })
    ).commit()

    // Ensure customer account is created or updated in Sanity
    await afterResponse(() =>
      getOrCreateCustomer({
        name: input.customer.name,
        email: input.customer.email,
        phone: maskPhone(input.customer.phone),
        cpf: maskCpf(input.customer.cpf),
        address: input.address,
      }).catch((err) =>
        console.error(
          `[checkout] failed to create/update customer (${(err as Error).name})`
        )
      )
    )
  } catch (err) {
    if (!(err instanceof OrderError)) {
      console.error("[checkout] payment link failed:", (err as Error).name)
    }
    // If this fails too, the daily job closes the order once it has expired.
    await closeOrder(orderId, "cancelado").catch((closeError) =>
      console.error("[checkout] order not cancelled:", closeError.message)
    )
    if (err instanceof PaymentProviderError) {
      throw new OrderError(
        "Não foi possível gerar o pagamento agora. Tente novamente.",
        502
      )
    }
    throw err
  }

  return { orderId, accessToken, expiresAt: reservedUntil }
}

// Ends the reservation once its window is over. A payment that still arrives later
// goes through confirmPayment and is checked for conflicts.
export async function expireIfOverdue(order: Order) {
  const expiresAt = order.payment?.expiresAt
  if (order.status !== "aguardando_pagamento" || !expiresAt) return order
  if (new Date(expiresAt) > new Date()) return order
  await closeOrder(order._id, "expirado")
  return (await getOrder(order._id)) ?? order
}

export function canPay(order: Order) {
  return (
    order.status === "aguardando_pagamento" &&
    !!order.payment?.checkoutUrl &&
    !!order.payment.expiresAt &&
    new Date(order.payment.expiresAt) > new Date()
  )
}

export function hasOrderAccess(order: Order, token: string | null) {
  if (!token || !order.accessToken) return false
  return safeEqual(order.accessToken, token)
}

// An order opens with its token, or to the signed in customer who placed it.
export function canAccessOrder(
  order: Order,
  token: string | null,
  session: { email: string } | null
) {
  if (hasOrderAccess(order, token)) return true
  const owner = order.customer?.email
  return (
    !!owner &&
    !!session?.email &&
    session.email.toLowerCase() === owner.toLowerCase()
  )
}

// How the label is going is the shop's business.
function publicShipping(shipping: Order["shipping"]) {
  if (!shipping) return shipping
  const {
    labelStatus: _status,
    labelError: _error,
    labelLockedUntil: _lock,
    labelAlertSentAt: _alert,
    labelPaidAt: _paid,
    ...rest
  } = shipping
  return rest
}

// What the customer's browser is allowed to see.
export function toPublicOrder(order: Order) {
  return {
    id: order._id.replace(/^order\./, ""),
    number: order.number,
    status: order.status,
    trackingCode: order.trackingCode ?? null,
    customerName: order.customer?.name ?? "",
    email: order.customer?.email ?? "",
    address: order.address,
    items: (order.items ?? []).map((item) => ({
      title: item.title,
      price: item.price,
    })),
    shipping: publicShipping(order.shipping),
    subtotal: order.subtotal,
    shippingTotal: order.shippingTotal,
    total: order.total,
    expiresAt:
      order.status === "aguardando_pagamento"
        ? order.payment?.expiresAt ?? null
        : null,
    payment: order.payment?.paidAt
      ? {
          captureMethod: order.payment.captureMethod ?? "",
          installments: order.payment.installments ?? 1,
          receiptUrl: order.payment.receiptUrl ?? null,
        }
      : null,
    createdAt: order.createdAt ?? null,
  }
}

export type PublicOrder = ReturnType<typeof toPublicOrder> & {
  // A failed status check pauses payment without hiding the order.
  fairMode?: boolean | null
}

type ShippedNotice = {
  success: boolean
  // True when an email was due and did not go out: the caller should try again.
  failed?: boolean
  message: string
  order?: Order
}

// Written only after the email went out: a run that stops or fails leaves no
// trace, and the next delivery sends with the same key. A write here before
// that would also fire the Sanity webhook again.
function recordShippedEmail(orderId: string, sentAt: string, force: boolean) {
  return retryOnConflict(`[orders] shipping email ${orderId}`, async () => {
    const order = await getOrder(orderId)
    if (!order || (order.shippedEmailSentAt && !force)) return
    await patchOrder(writeClient.transaction(), orderId, (patch) =>
      patch.ifRevisionId(order._rev).set({ shippedEmailSentAt: sentAt })
    ).commit()
  })
}

export async function notifyOrderShipped(
  orderIdOrNumber: string,
  options?: { force?: boolean; toEmail?: string }
): Promise<ShippedNotice> {
  let order: Order | null = null
  if (orderIdOrNumber.startsWith("order.")) {
    order = await writeClient.fetch(ORDER_BY_ID_QUERY, { id: orderIdOrNumber })
  } else if (orderIdOrNumber.startsWith("CM-")) {
    order = await writeClient.fetch(ORDER_BY_NUMBER_QUERY, {
      number: orderIdOrNumber,
    })
  } else {
    order = await writeClient.fetch(ORDER_BY_ID_QUERY, {
      id: `order.${orderIdOrNumber}`,
    })
  }

  if (!order) {
    return {
      success: false,
      message: `Pedido "${orderIdOrNumber}" não encontrado.`,
    }
  }

  const recipientEmail = options?.toEmail || order.customer?.email
  if (!recipientEmail) {
    return {
      success: false,
      message: `Pedido ${order.number} não possui e-mail de destinatário válido.`,
    }
  }

  if (order.status !== "enviado") {
    return {
      success: false,
      message: `Pedido ${order.number} não está marcado como "enviado" (status atual: ${order.status}).`,
    }
  }

  if (!order.trackingCode) {
    return {
      success: false,
      message: `Pedido ${order.number} não possui código de rastreio preenchido.`,
    }
  }

  if (!options?.toEmail && order.shippedEmailSentAt && !options?.force) {
    return {
      success: false,
      message: `E-mail de envio já foi disparado anteriormente para o pedido ${order.number} em ${order.shippedEmailSentAt}.`,
      order,
    }
  }

  const orderToSend: Order = options?.toEmail
    ? {
        ...order,
        customer: order.customer
          ? { ...order.customer, email: options.toEmail }
          : { name: "Teste", email: options.toEmail, phone: "", cpf: "" },
      }
    : order

  const resend =
    options?.toEmail || options?.force ? String(Date.now()) : undefined
  const sent = await sendOrderShippedEmail(orderToSend, getSiteUrl(), resend)
  if (!sent) {
    return {
      success: false,
      failed: true,
      message: `Falha ao enviar e-mail para ${recipientEmail}. Verifique a configuração do Resend (RESEND_API_KEY).`,
    }
  }

  if (!options?.toEmail) {
    const shippedEmailSentAt = new Date().toISOString()
    await recordShippedEmail(order._id, shippedEmailSentAt, !!options?.force)
    order = { ...order, shippedEmailSentAt }
  }

  console.info(
    `[orders] shipped notification email sent for order ${order.number}${
      options?.toEmail ? " (test email)" : ""
    }`
  )

  return {
    success: true,
    message: options?.toEmail
      ? `E-mail de teste disparado com sucesso para ${options.toEmail}!`
      : `E-mail de envio disparado com sucesso para ${order.customer?.email}!`,
    order,
  }
}
