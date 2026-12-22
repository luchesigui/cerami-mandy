import "server-only"

import { afterResponse } from "@lib/util/after-response"
import { PROVIDER_TIMEOUT_MS } from "@lib/util/timeout"

import { alertTokenRefused } from "./token-alert"
import type { ShippingOption } from "./types"

export type ShippingPackage = {
  id: string
  weightGrams: number
  heightCm: number
  widthCm: number
  lengthCm: number
  price: number
}

type MelhorEnvioQuote = {
  id: number
  name: string
  price?: string
  custom_price?: string
  delivery_time?: number
  custom_delivery_time?: number
  error?: string
  company?: { name?: string; picture?: string }
}

export class ShippingQuoteError extends Error {
  name = "ShippingQuoteError"
  // Set for a checkout refused because the label was paid before.
  alreadyPaid = false

  // `status` is set when Melhor Envio answered.
  constructor(message: string, public status?: number) {
    super(message)
  }
}

export class ShippingAuthError extends ShippingQuoteError {
  name = "ShippingAuthError"
}

// Something the shop has to fill in: asking again gives the same result.
export class ShippingDataError extends ShippingQuoteError {
  name = "ShippingDataError"
}

// True when trying again cannot help. Anything else may or may not have happened.
export const isDefiniteFailure = (err: unknown) =>
  err instanceof ShippingDataError ||
  (err instanceof ShippingQuoteError &&
    !!err.status &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429)

const BASE_URLS = {
  sandbox: "https://sandbox.melhorenvio.com.br",
  production: "https://melhorenvio.com.br",
} as const

const getConfig = () => {
  const token = process.env.MELHOR_ENVIO_TOKEN
  const originCep = process.env.SHIPPING_ORIGIN_CEP?.replace(/\D/g, "")
  const userAgent = process.env.MELHOR_ENVIO_USER_AGENT

  if (!token || !originCep || !userAgent) {
    throw new ShippingDataError(
      "MELHOR_ENVIO_TOKEN, MELHOR_ENVIO_USER_AGENT and SHIPPING_ORIGIN_CEP must be set"
    )
  }

  const env =
    process.env.MELHOR_ENVIO_ENV === "production" ? "production" : "sandbox"

  console.info(
    `[shipping] Melhor Envio env: "${env}" (MELHOR_ENVIO_ENV="${process.env.MELHOR_ENVIO_ENV}"), baseUrl: ${BASE_URLS[env]}, originCep: ${originCep.slice(0, 5)}***`
  )

  return { token, originCep, userAgent, baseUrl: BASE_URLS[env] }
}

const requestStrings = (value: unknown): string[] => {
  if (typeof value === "string") return value.length >= 4 ? [value] : []
  if (!value || typeof value !== "object") return []
  return Object.values(value).flatMap(requestStrings)
}

// The provider's own short reason. It may repeat what was sent, so everything
// that was sent, addresses and long numbers are taken out.
function shortReason(text: string, sent: unknown) {
  let data: { message?: unknown; error?: unknown }
  try {
    data = JSON.parse(text) ?? {}
  } catch {
    return ""
  }
  const reason = [data.message, data.error].find(
    (value): value is string => typeof value === "string"
  )
  if (!reason) return ""
  return requestStrings(sent)
    .reduce((out, value) => out.split(value).join("..."), reason)
    .replace(/\S+@\S+/g, "...")
    .replace(/\d[\d .()/-]{3,}\d/g, "...")
    .replace(/\s+/g, " ")
    .slice(0, 160)
}

const ALREADY_PAID = /already[^"]{0,40}paid|j(\u00e1|\\u00e1|a) [^"]{0,30}pag[ao]/i

// Every call to Melhor Envio. Returns the parsed body, or null if it is not JSON.
async function request<T>(path: string, body?: unknown): Promise<T | null> {
  const { token, userAgent, baseUrl } = getConfig()
  const route = `${body ? "POST" : "GET"} ${path.split("/")[0]}`
  let res: Response
  let text: string
  try {
    res = await fetch(`${baseUrl}/api/v2/me${path ? `/${path}` : ""}`, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "User-Agent": userAgent,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    })
    text = await res.text()
  } catch (err) {
    throw new ShippingQuoteError(
      `Melhor Envio did not answer (${route}, ${(err as Error).name})`
    )
  }

  if (!res.ok) {
    const reason = shortReason(text, body)
    const message = `Melhor Envio responded ${res.status} (${route})${
      reason ? `: ${reason}` : ""
    }`
    if (res.status === 401 || res.status === 403) {
      await afterResponse(() => alertTokenRefused(res.status))
      throw new ShippingAuthError(message, res.status)
    }
    const error = new ShippingQuoteError(message, res.status)
    error.alreadyPaid = res.status === 422 && ALREADY_PAID.test(text)
    throw error
  }

  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export async function quoteShipping({
  toCep,
  packages,
}: {
  toCep: string
  packages: ShippingPackage[]
}): Promise<ShippingOption[]> {
  const { originCep } = getConfig()

  const quotes = await request<MelhorEnvioQuote[]>("shipment/calculate", {
    from: { postal_code: originCep },
    to: { postal_code: toCep },
    products: packages.map((pkg) => ({
      id: pkg.id,
      width: pkg.widthCm,
      height: pkg.heightCm,
      length: pkg.lengthCm,
      weight: pkg.weightGrams / 1000,
      insurance_value: pkg.price,
      quantity: 1,
    })),
    options: { receipt: false, own_hand: false },
  })
  if (!Array.isArray(quotes)) {
    throw new ShippingQuoteError("Melhor Envio sent no quotes")
  }

  return quotes
    .filter((quote) => !quote.error && (quote.custom_price ?? quote.price))
    .map((quote) => ({
      id: quote.id,
      name: quote.name,
      company: quote.company?.name ?? "",
      companyLogo: quote.company?.picture ?? null,
      price: Number(quote.custom_price ?? quote.price),
      deliveryDays: quote.custom_delivery_time ?? quote.delivery_time ?? 0,
    }))
    .sort((a, b) => a.price - b.price)
}

export type MelhorEnvioSender = {
  name: string
  phone: string
  email: string
  document: string
  company_document: string | null
  state_register: string
  address: string
  complement: string
  number: string
  district: string
  city: string
  state_abbr: string
  country_id: string
  postal_code: string
}

let cachedSender: MelhorEnvioSender | null = null

// The sender comes from these variables when all of them are set.
const SENDER_VARIABLES = [
  "SHIPPING_SENDER_NAME",
  "SHIPPING_SENDER_DOCUMENT",
  "SHIPPING_SENDER_PHONE",
  "SHIPPING_SENDER_ADDRESS",
  "SHIPPING_SENDER_NUMBER",
  "SHIPPING_SENDER_CITY",
  "SHIPPING_SENDER_STATE",
]

const digits = (value?: string) => value?.replace(/\D/g, "") ?? ""

const senderEmail = (fallback?: string) =>
  process.env.SHIPPING_SENDER_EMAIL ||
  process.env.STORE_NOTIFICATION_EMAIL ||
  fallback ||
  ""

export async function getSenderInfo(): Promise<MelhorEnvioSender> {
  if (cachedSender) return cachedSender

  const { originCep } = getConfig()
  const unset = SENDER_VARIABLES.filter((key) => !process.env[key]?.trim())
  const env = (key: string) => process.env[`SHIPPING_SENDER_${key}`] ?? ""

  if (!unset.length) {
    const sender = {
      name: env("NAME"),
      phone: digits(env("PHONE")),
      email: senderEmail(),
      document: digits(env("DOCUMENT")),
      company_document: digits(env("CNPJ")) || null,
      state_register: env("IE") || "ISENTO",
      address: env("ADDRESS"),
      complement: env("COMPLEMENT"),
      number: env("NUMBER"),
      district: env("NEIGHBORHOOD"),
      city: env("CITY"),
      state_abbr: env("STATE"),
      country_id: "BR",
      postal_code: originCep,
    }
    const missing = [
      !sender.phone && "SHIPPING_SENDER_PHONE",
      !sender.document && "SHIPPING_SENDER_DOCUMENT",
      !sender.email && "SHIPPING_SENDER_EMAIL",
    ].filter(Boolean)
    if (missing.length) {
      throw new ShippingDataError(`Sender data missing: ${missing.join(", ")}`)
    }
    cachedSender = sender
    return cachedSender
  }

  // Account profile and default address from Melhor Envio
  const [me, addresses] = await Promise.all([
    request<{
      firstname?: string
      lastname?: string
      name?: string
      email?: string
      document?: string
      phone?: { area_code?: string; phone?: string }
    }>(""),
    request<{
      data?: Array<{
        address?: string
        number?: string
        complement?: string
        district?: string
        postal_code?: string
        city?: { city?: string; state?: { state_abbr?: string } }
      }>
    }>("addresses"),
  ])
  if (!me || !addresses) {
    throw new ShippingQuoteError("Melhor Envio sent no sender profile")
  }
  const addr = Array.isArray(addresses.data) ? addresses.data[0] : undefined

  const sender = {
    name:
      `${me.firstname || ""} ${me.lastname || ""}`.trim() || me.name || "",
    phone: me.phone?.phone
      ? digits(`${me.phone.area_code || ""}${me.phone.phone}`)
      : "",
    email: senderEmail(me.email),
    document: digits(me.document),
    company_document: null,
    state_register: "ISENTO",
    address: addr?.address || "",
    complement: addr?.complement || "",
    number: addr?.number || "",
    district: addr?.district || "",
    city: addr?.city?.city || "",
    state_abbr: addr?.city?.state?.state_abbr || "",
    country_id: "BR",
    postal_code: digits(addr?.postal_code) || originCep,
  }
  const missing = [
    !sender.name && "name",
    !sender.phone && "phone",
    !sender.email && "email",
    !sender.document && "document",
    !sender.address && "address",
    !sender.number && "address number",
    !sender.city && "city",
    !sender.state_abbr && "state",
  ].filter(Boolean)
  if (missing.length) {
    throw new ShippingDataError(
      `Sender data missing in the Melhor Envio profile: ${missing.join(", ")}. ` +
        `Fill it there, or set every SHIPPING_SENDER_ variable (not set: ${unset.join(", ")})`
    )
  }

  cachedSender = sender
  return cachedSender
}

export type ShipmentRecipient = {
  name: string
  phone: string
  email: string
  document: string
  address: string
  number: string
  complement?: string
  district: string
  city: string
  state: string
  postalCode: string
}

export type CreateShipmentInput = {
  serviceId: number
  recipient: ShipmentRecipient
  packages: ShippingPackage[]
  items: Array<{ title: string; price: number }>
  insuranceValue?: number
}

export async function createShipmentCart(input: CreateShipmentInput) {
  const from = await getSenderInfo()

  const cleanDoc = input.recipient.document.replace(/\D/g, "")
  const isCnpj = cleanDoc.length > 11

  const payload = {
    service: input.serviceId,
    from,
    to: {
      name: input.recipient.name.trim(),
      phone: input.recipient.phone.replace(/\D/g, ""),
      email: input.recipient.email.trim(),
      document: isCnpj ? "" : cleanDoc,
      company_document: isCnpj ? cleanDoc : null,
      state_register: "ISENTO",
      address: input.recipient.address.trim(),
      complement: input.recipient.complement?.trim() || "",
      number: input.recipient.number.trim(),
      district: input.recipient.district.trim(),
      city: input.recipient.city.trim(),
      state_abbr: input.recipient.state.trim().toUpperCase(),
      country_id: "BR",
      postal_code: input.recipient.postalCode.replace(/\D/g, ""),
    },
    products: input.items.map((item) => ({
      name:
        item.title.replace(/[^\w\sÀ-ÿ.,'-]/gi, "").trim().slice(0, 100) ||
        "Peca de ceramica",
      quantity: 1,
      unitary_value: item.price,
    })),
    volumes: input.packages.map((pkg) => ({
      height: pkg.heightCm,
      width: pkg.widthCm,
      length: pkg.lengthCm,
      weight: pkg.weightGrams / 1000,
    })),
    options: {
      insurance_value: input.insuranceValue ?? input.items.reduce((acc, i) => acc + i.price, 0),
      receipt: false,
      own_hand: false,
      reverse: false,
      non_commercial: true,
    },
  }

  const data = await request<{ id?: unknown }>("cart", payload)
  const id = data?.id
  if (typeof id !== "string" || !id) {
    throw new ShippingQuoteError("Melhor Envio sent no cart id")
  }
  return { id }
}

export type ShipmentState = {
  paid: boolean
  canceled: boolean
  generated: boolean
}

type ShipmentData = {
  id?: string
  paid_at?: string | null
  generated_at?: string | null
  canceled_at?: string | null
  tracking?: string | null
  self_tracking?: string | null
}

// Null when Melhor Envio does not know the id (it answers 400 or 404).
async function find(path: string) {
  try {
    return await request<ShipmentData>(path)
  } catch (err) {
    const status = err instanceof ShippingQuoteError ? err.status : undefined
    if (status === 400 || status === 404) return null
    throw err
  }
}

// What happened to a cart item, or null if nothing says so.
export async function readShipment(id: string): Promise<ShipmentState | null> {
  const order = await find(`orders/${encodeURIComponent(id)}`)
  if (order && "paid_at" in order) {
    return {
      paid: !!order.paid_at,
      canceled: !!order.canceled_at,
      generated: !!order.generated_at,
    }
  }
  // Still in the cart: not bought.
  const item = await find(`cart/${encodeURIComponent(id)}`)
  if (item?.id !== id) return null
  return {
    paid: !!item.paid_at,
    canceled: !!item.canceled_at,
    generated: !!item.generated_at,
  }
}

export type PaymentAnswer = { paid: true } | { paid: false; reason: string }

// Pays with the account balance. Throws when it is not known whether it was paid.
export async function payShipment(id: string): Promise<PaymentAnswer> {
  let data: { purchase?: { status?: unknown } } | null
  try {
    data = await request("shipment/checkout", { orders: [id] })
  } catch (err) {
    if (!(err instanceof ShippingQuoteError)) throw err
    if (err.alreadyPaid) return { paid: true }
    if (err instanceof ShippingAuthError || !isDefiniteFailure(err)) throw err
    return { paid: false, reason: err.message }
  }
  const status = data?.purchase?.status
  if (status === "paid") return { paid: true }
  if (typeof status !== "string") {
    throw new ShippingQuoteError("Melhor Envio did not say if it was paid")
  }
  return { paid: false, reason: `Purchase status: ${status.slice(0, 40)}` }
}

export async function generateLabel(id: string) {
  const data = await request<Record<string, { status?: unknown } | undefined>>(
    "shipment/generate",
    { orders: [id] }
  )
  if (data?.[id]?.status !== false) return
  if ((await readShipment(id))?.generated) return
  throw new ShippingDataError("Melhor Envio did not generate the label")
}

export async function printLabel(id: string) {
  const data = await request<{ url?: unknown }>("shipment/print", {
    mode: "private",
    orders: [id],
  })
  if (typeof data?.url !== "string" || !data.url) {
    throw new ShippingQuoteError("Melhor Envio sent no label link")
  }
  return data.url
}

// The code often appears only later, so none is not an error.
export async function getTracking(id: string) {
  const order = await find(`orders/${encodeURIComponent(id)}`)
  return order?.self_tracking || order?.tracking || undefined
}

export type ShipmentResult = {
  cartId: string
  status: "paid" | "pending"
  labelUrl?: string
  trackingCode?: string
}
