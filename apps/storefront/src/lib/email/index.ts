import "server-only"

import type { Order } from "@lib/orders/store"
import { isLocalPickupId, LOCAL_PICKUP_OPTION } from "@lib/shipping/types"
import { PROVIDER_TIMEOUT_MS } from "@lib/util/timeout"
import { formatShippingPrice } from "@/sanity/format"
import { html, type SafeHtml } from "./html"

type SendEmailPayload = {
  to: string
  subject: string
  html: SafeHtml
  // Resend sends one email for requests that share a key.
  idempotencyKey?: string
}

// Subjects are plain text: not escaped, only kept on one line.
const oneLine = (text: string) =>
  text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")

async function sendEmail({
  to,
  subject,
  html,
  idempotencyKey,
}: SendEmailPayload): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    console.error("[email] RESEND_API_KEY not set; email skipped")
    return false
  }

  const from =
    process.env.EMAIL_FROM || "Cerami Mandy <pedidos@ceramimandy.com.br>"

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: oneLine(subject),
        html: html.toString(),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    })

    if (!res.ok) {
      console.error(`[email] Resend API error (${res.status})`)
      return false
    }

    console.info("[email] Sent email")
    return true
  } catch (err) {
    console.error(
      `[email] Failed to send email (${
        err instanceof Error ? err.name : "unknown error"
      })`
    )
    return false
  }
}

export async function sendFairPieceAvailableEmail(
  to: string,
  product: { id: string; title: string; slug: string },
  baseUrl: string,
  idempotencyKey?: string
) {
  const url = `${baseUrl.replace(/\/$/, "")}/sacola?adicionar=${encodeURIComponent(
    product.id
  )}`
  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="margin: 0; padding: 30px 15px; background-color: #F8F5EE; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
      <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 520px; background-color: #FFFDF9; border-radius: 24px; border: 1px solid #010204; overflow: hidden;">
        <tr>
          <td style="background-color: #13110C; padding: 24px 32px; text-align: center;">
            <span style="color: #FCAB42; font-size: 20px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase;">CERAMI MANDY</span>
          </td>
        </tr>
        <tr>
          <td style="padding: 32px; text-align: center;">
            <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.5px; color: #6b655b;">
              A feirinha finalizou
            </p>
            <h1 style="margin: 0 0 16px 0; font-size: 22px; font-weight: bold; color: #13110C;">
              A peça ainda está disponível!
            </h1>
            <p style="margin: 0 0 28px 0; font-size: 15px; line-height: 1.6; color: #13110C;">
              Muito obrigado pelo seu interesse em <strong>${product.title}</strong>! A feirinha finalizou e a peça que você demonstrou interesse ainda está disponível.
            </p>
            <div style="margin-bottom: 24px;">
              <a href="${url}" target="_blank" style="display: inline-block; background-color: #FCAB42; color: #13110C; padding: 14px 32px; border-radius: 999px; font-weight: bold; font-size: 14px; text-transform: uppercase; text-decoration: none; border: 1px solid #010204;">
                Clique aqui para finalizar sua compra
              </a>
            </div>
            <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #8a8275;">
              Cada peça é única, moldada e esmaltada à mão.
            </p>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `
  return sendEmail({
    to,
    idempotencyKey,
    subject: `A peça "${product.title}" ainda está disponível · Cerami Mandy`,
    html: body,
  })
}

export async function sendAuthCodeEmail(to: string, code: string) {
  const formattedCode = `${code.slice(0, 3)} ${code.slice(3)}`

  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="margin: 0; padding: 30px 15px; background-color: #F8F5EE; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
      <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 520px; background-color: #FFFDF9; border-radius: 24px; border: 1px solid #010204; overflow: hidden;">
        <tr>
          <td style="background-color: #13110C; padding: 24px 32px; text-align: center;">
            <span style="color: #FCAB42; font-size: 20px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase;">CERAMI MANDY</span>
          </td>
        </tr>
        <tr>
          <td style="padding: 32px; text-align: center;">
            <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.5px; color: #6b655b;">
              Acesso à sua conta
            </p>
            <h1 style="margin: 0 0 16px 0; font-size: 22px; font-weight: bold; color: #13110C;">
              Seu código de acesso
            </h1>
            <p style="margin: 0 0 28px 0; font-size: 15px; line-height: 1.6; color: #13110C;">
              Use o código abaixo para entrar na sua conta da Cerami Mandy e ver seus pedidos.
            </p>

            <div style="background-color: #FFF6E8; border: 1px solid #010204; border-radius: 16px; padding: 20px; margin-bottom: 24px; display: inline-block; min-width: 220px;">
              <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #13110C; font-family: monospace;">
                ${formattedCode}
              </span>
            </div>

            <p style="margin: 0 0 24px 0; font-size: 13px; color: #6b655b; line-height: 1.5;">
              Este código é válido por <strong>15 minutos</strong>.<br>
              Se você não solicitou este acesso, ignore esta mensagem com segurança.
            </p>

            <hr style="border: none; border-top: 1px solid #ede8df; margin: 24px 0;">

            <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #8a8275;">
              Cada peça é única, moldada e esmaltada à mão.
            </p>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `

  return sendEmail({
    to,
    subject: `Seu código de acesso: ${code} · Cerami Mandy`,
    html: body,
  })
}

// Mail apps turn some plain text into links, so only something that looks like a
// name is repeated back. Built with RegExp because the TS target predates \p{}.
const NAME_PATTERN = new RegExp("^\\p{L}[\\p{L}\\p{M}'\u2019-]{0,39}$", "u")

function greetingName(name?: string) {
  const first = name?.trim().split(/\s+/)[0] ?? ""
  return NAME_PATTERN.test(first) ? first : ""
}

export async function sendSignupVerificationEmail(
  to: string,
  code: string,
  name?: string
) {
  const formattedCode = `${code.slice(0, 3)} ${code.slice(3)}`
  const firstName = greetingName(name)

  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="margin: 0; padding: 30px 15px; background-color: #F8F5EE; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
      <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 520px; background-color: #FFFDF9; border-radius: 24px; border: 1px solid #010204; overflow: hidden;">
        <tr>
          <td style="background-color: #13110C; padding: 24px 32px; text-align: center;">
            <span style="color: #FCAB42; font-size: 20px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase;">CERAMI MANDY</span>
          </td>
        </tr>
        <tr>
          <td style="padding: 32px; text-align: center;">
            <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.5px; color: #6b655b;">
              Validação de Cadastro
            </p>
            <h1 style="margin: 0 0 16px 0; font-size: 22px; font-weight: bold; color: #13110C;">
              Confirme seu e-mail
            </h1>
            <p style="margin: 0 0 28px 0; font-size: 15px; line-height: 1.6; color: #13110C;">
              Olá${
                firstName && html`, <strong>${firstName}</strong>`
              }! Use o código abaixo para confirmar seu e-mail e ativar sua conta na Cerami Mandy.
            </p>

            <div style="background-color: #FFF6E8; border: 1px solid #010204; border-radius: 16px; padding: 20px; margin-bottom: 24px; display: inline-block; min-width: 220px;">
              <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #13110C; font-family: monospace;">
                ${formattedCode}
              </span>
            </div>

            <p style="margin: 0 0 24px 0; font-size: 13px; color: #6b655b; line-height: 1.5;">
              Este código é válido por <strong>15 minutos</strong>.<br>
              Se você não solicitou a criação desta conta, ignore esta mensagem com segurança.
            </p>

            <hr style="border: none; border-top: 1px solid #ede8df; margin: 24px 0;">

            <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #8a8275;">
              Cada peça é única, moldada e esmaltada à mão.
            </p>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `

  return sendEmail({
    to,
    subject: `Seu código de ativação: ${code} · Cerami Mandy`,
    html: body,
  })
}

// One key per order and kind of email.
const orderEmailKey = (kind: string, order: Order) => `${kind}/${order._id}`

export async function sendOrderConfirmationEmail(
  order: Order,
  baseUrl: string
) {
  const email = order.customer?.email
  if (!email) return false

  const publicId = order._id.replace(/^order\./, "")
  const orderUrl = `${baseUrl}/pedido/${encodeURIComponent(
    publicId
  )}?t=${encodeURIComponent(order.accessToken ?? "")}`
  const firstName = order.customer?.name?.split(/\s+/)[0] || "Cliente"
  const isPickup = isLocalPickupId(order.shipping?.serviceId)

  const itemsHtml = (order.items ?? [])
    .map(
      (item) => html`
      <tr>
        <td style="padding: 10px 0; border-bottom: 1px solid #ede8df; color: #13110C; font-size: 14px;">
          ${item.title}
        </td>
        <td style="padding: 10px 0; border-bottom: 1px solid #ede8df; text-align: right; color: #13110C; font-size: 14px; font-weight: bold;">
          ${formatShippingPrice(item.price ?? 0)}
        </td>
      </tr>
    `
    )

  const shippingRow = isPickup
    ? ""
    : html`
      <tr>
        <td style="padding: 8px 0; color: #6b655b; font-size: 13px;">Frete (${
          order.shipping?.company || "Entrega"
        })</td>
        <td style="padding: 8px 0; text-align: right; color: #13110C; font-size: 13px;">${formatShippingPrice(
          order.shippingTotal ?? 0
        )}</td>
      </tr>
    `

  const addressHtml = isPickup
    ? html`<p style="margin: 0; color: #6b655b; font-size: 13px;">Vamos entrar em contato por WhatsApp ou e-mail para combinar a retirada.</p>`
    : order.address
    ? html`
      <p style="margin: 0; color: #6b655b; font-size: 13px;">
        ${order.address.street}, ${order.address.number}${
        order.address.complement ? html` - ${order.address.complement}` : ""
      }<br>
        ${order.address.neighborhood} · ${order.address.city}/${
        order.address.state
      } · CEP ${order.address.cep}
      </p>
    `
    : ""

  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="margin: 0; padding: 30px 15px; background-color: #F8F5EE; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
      <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background-color: #FFFDF9; border-radius: 24px; border: 1px solid #010204; overflow: hidden;">
        <tr>
          <td style="background-color: #13110C; padding: 24px 32px; text-align: center;">
            <span style="color: #FCAB42; font-size: 20px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase;">CERAMI MANDY</span>
          </td>
        </tr>
        <tr>
          <td style="padding: 32px;">
            <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.5px; color: #6b655b;">
              Pedido ${order.number}
            </p>
            <h1 style="margin: 0 0 16px 0; font-size: 24px; font-weight: bold; color: #13110C;">
              Pagamento confirmado!
            </h1>
            <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #13110C;">
              Olá, <strong>${firstName}</strong>! ${
                isPickup
                  ? "Vamos preparar seu pedido com todo o cuidado."
                  : "Recebemos a confirmação do seu pagamento e sua peça exclusiva será embalada com todo o cuidado para que chegue perfeita até você."
              }
            </p>

            <table border="0" cellpadding="0" cellspacing="0" width="100%" style="margin-bottom: 20px; border-top: 1px solid #010204;">
              ${itemsHtml}
              ${shippingRow}
              <tr>
                <td style="padding: 12px 0; border-top: 1px solid #010204; font-size: 16px; font-weight: bold; color: #13110C;">Total</td>
                <td style="padding: 12px 0; border-top: 1px solid #010204; text-align: right; font-size: 18px; font-weight: bold; color: #13110C;">${formatShippingPrice(
                  order.total ?? 0
                )}</td>
              </tr>
            </table>

            <div style="background-color: #FFF6E8; border-radius: 16px; padding: 16px 20px; margin-bottom: 28px;">
              <p style="margin: 0 0 6px 0; font-size: 11px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; color: #13110C;">${
                isPickup ? LOCAL_PICKUP_OPTION.name : "Destino da Entrega"
              }</p>
              ${addressHtml}
            </div>

            <div style="text-align: center; margin-bottom: 24px;">
              <a href="${orderUrl}" target="_blank" style="display: inline-block; background-color: #FCAB42; color: #13110C; padding: 14px 32px; border-radius: 999px; font-weight: bold; font-size: 14px; text-transform: uppercase; text-decoration: none; border: 1px solid #010204;">
                Acompanhar meu pedido
              </a>
            </div>

            <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #8a8275; text-align: center;">
              Cada peça é única, moldada e esmaltada à mão.${
                !isPickup && html`<br>Guarde este e-mail para acompanhar as atualizações de rastreamento.`
              }
            </p>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `

  return sendEmail({
    to: email,
    subject: `Pedido ${order.number} confirmado! · Cerami Mandy`,
    html: body,
    idempotencyKey: orderEmailKey("confirmation", order),
  })
}

export async function sendOrderShippedEmail(
  order: Order,
  baseUrl: string,
  // For a deliberate second email: a new key, or Resend sends nothing.
  resend?: string
) {
  const email = order.customer?.email
  if (!email) return false

  const publicId = order._id.replace(/^order\./, "")
  const orderUrl = `${baseUrl}/pedido/${encodeURIComponent(
    publicId
  )}?t=${encodeURIComponent(order.accessToken ?? "")}`
  const firstName = order.customer?.name?.split(/\s+/)[0] || "Cliente"
  const trackingUrl = order.trackingCode
    ? `https://melhorrastreio.com.br/rastreio/${encodeURIComponent(
        order.trackingCode
      )}`
    : null

  const itemsHtml = (order.items ?? [])
    .map(
      (item) => html`
      <tr>
        <td style="padding: 10px 0; border-bottom: 1px solid #ede8df; color: #13110C; font-size: 14px;">
          ${item.title}
        </td>
      </tr>
    `
    )

  const addressHtml = order.address
    ? html`
      <p style="margin: 0; color: #6b655b; font-size: 13px;">
        ${order.address.street}, ${order.address.number}${
        order.address.complement ? html` - ${order.address.complement}` : ""
      }<br>
        ${order.address.neighborhood} · ${order.address.city}/${
        order.address.state
      } · CEP ${order.address.cep}
      </p>
    `
    : ""

  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="margin: 0; padding: 30px 15px; background-color: #F8F5EE; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
      <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background-color: #FFFDF9; border-radius: 24px; border: 1px solid #010204; overflow: hidden;">
        <tr>
          <td style="background-color: #13110C; padding: 24px 32px; text-align: center;">
            <span style="color: #FCAB42; font-size: 20px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase;">CERAMI MANDY</span>
          </td>
        </tr>
        <tr>
          <td style="padding: 32px;">
            <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.5px; color: #6b655b;">
              Pedido ${order.number}
            </p>
            <h1 style="margin: 0 0 16px 0; font-size: 24px; font-weight: bold; color: #13110C;">
              Sua cerâmica foi enviada! 📦
            </h1>
            <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #13110C;">
              Olá, <strong>${firstName}</strong>! Sua peça exclusiva foi embalada com todo o carinho e já está a caminho do seu endereço.
            </p>

            ${
              order.trackingCode
                ? html`
            <div style="background-color: #FFF6E8; border: 1px solid #010204; border-radius: 16px; padding: 20px; margin-bottom: 24px; text-align: center;">
              <p style="margin: 0 0 6px 0; font-size: 11px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.5px; color: #6b655b;">
                Código de Rastreio (${
                  order.shipping?.company || "Correios"
                } - ${order.shipping?.name || "Entrega"})
              </p>
              <p style="margin: 0 0 16px 0; font-size: 22px; font-weight: bold; font-family: monospace; letter-spacing: 2px; color: #13110C;">
                ${order.trackingCode}
              </p>
              ${
                trackingUrl
                  ? html`
              <a href="${trackingUrl}" target="_blank" style="display: inline-block; background-color: #13110C; color: #FFFDF9; padding: 12px 28px; border-radius: 999px; font-weight: bold; font-size: 13px; text-transform: uppercase; text-decoration: none;">
                Rastrear encomenda ↗
              </a>
              `
                  : ""
              }
            </div>
            `
                : ""
            }

            <table border="0" cellpadding="0" cellspacing="0" width="100%" style="margin-bottom: 20px; border-top: 1px solid #010204;">
              ${itemsHtml}
            </table>

            ${
              addressHtml
                ? html`
            <div style="background-color: #F8F5EE; border-radius: 16px; padding: 16px 20px; margin-bottom: 24px;">
              <p style="margin: 0 0 6px 0; font-size: 11px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; color: #13110C;">Destino da Entrega</p>
              ${addressHtml}
            </div>
            `
                : ""
            }

            <div style="text-align: center; margin-bottom: 24px;">
              <a href="${orderUrl}" target="_blank" style="display: inline-block; background-color: #FCAB42; color: #13110C; padding: 14px 32px; border-radius: 999px; font-weight: bold; font-size: 14px; text-transform: uppercase; text-decoration: none; border: 1px solid #010204;">
                Acompanhar na loja
              </a>
            </div>

            <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #8a8275; text-align: center;">
              Cada peça é única, moldada e esmaltada à mão.<br>Ficamos muito felizes em fazer parte do seu espaço!
            </p>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `

  const key = orderEmailKey("shipped", order)
  return sendEmail({
    to: email,
    subject: `Sua cerâmica foi enviada! 📦 · Pedido ${order.number}`,
    html: body,
    idempotencyKey: resend ? `${key}/${resend}` : key,
  })
}

export async function sendStoreSaleNotificationEmail(order: Order) {
  const storeEmail = process.env.STORE_NOTIFICATION_EMAIL
  if (!storeEmail) {
    console.error(
      "[email] STORE_NOTIFICATION_EMAIL not set; sale notification skipped"
    )
    return false
  }

  const itemsList = (order.items ?? []).map(
    (item, i) =>
      html`${i > 0 && html`<br>`}• ${item.title} — ${formatShippingPrice(
        item.price ?? 0
      )}`
  )

  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="font-family: sans-serif; padding: 20px; color: #13110C;">
      <h2>✨ Nova venda realizada!</h2>
      <p><strong>Pedido:</strong> ${order.number}</p>
      <p><strong>Total:</strong> ${formatShippingPrice(order.total ?? 0)}</p>
      <hr>
      <h3>Cliente</h3>
      <p>
        <strong>Nome:</strong> ${order.customer?.name}<br>
        <strong>E-mail:</strong> ${order.customer?.email}<br>
        <strong>Telefone / WhatsApp:</strong> ${order.customer?.phone}<br>
        <strong>CPF:</strong> ${order.customer?.cpf}
      </p>
      <hr>
      <h3>Entrega</h3>
      <p>
        <strong>Opção:</strong> ${order.shipping?.company} (${
    order.shipping?.name
  })<br>
        <strong>Valor:</strong> ${formatShippingPrice(
          order.shippingTotal ?? 0
        )}<br>
        <strong>Endereço:</strong> ${order.address?.street}, ${
    order.address?.number
  } ${order.address?.complement || ""}, ${order.address?.neighborhood}, ${
    order.address?.city
  }/${order.address?.state} - CEP ${order.address?.cep}
      </p>
      <hr>
      <h3>Peças Vendidas</h3>
      <p>${itemsList}</p>
      <p style="margin-top: 24px;">
        <a href="https://ceramimandy.sanity.studio/structure/order;${encodeURIComponent(
          order._id
        )}" style="background-color: #13110C; color: #fff; padding: 10px 20px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Abrir Pedido no Sanity Studio ↗
        </a>
      </p>
    </body>
    </html>
  `

  return sendEmail({
    to: storeEmail,
    subject: `✨ Nova venda! Pedido ${order.number} (${formatShippingPrice(
      order.total ?? 0
    )})`,
    html: body,
    idempotencyKey: orderEmailKey("sale", order),
  })
}

// Alerts about a payment, closed by hand on its record in the Studio.
const PAYMENT_ALERTS = {
  conflict: {
    subject: "Pagamento com conflito",
    what: "O pagamento entrou, mas a peça já tinha sido vendida ou reservada para outra pessoa.",
    todo: "Faça o estorno integral no app da InfinitePay e avise o cliente.",
  },
  not_payable: {
    subject: "Pagamento em pedido que não podia receber",
    what: "Entrou um pagamento para um pedido cancelado, já enviado ou já pago por outra transação.",
    todo: "Confira a transação no app da InfinitePay e faça o estorno ao cliente.",
  },
  underpaid: {
    subject: "Pagamento menor que o total",
    what: "O valor pago é menor que o total do pedido, por isso o pedido não foi marcado como pago.",
    todo: "Confira o valor no app da InfinitePay e faça o estorno ou combine a diferença com o cliente.",
  },
  other_order: {
    subject: "Transação repetida em dois pedidos",
    what: "Uma transação já ligada a outro pedido foi informada para este. O pedido não foi alterado.",
    todo: "Antes de enviar ou estornar, confira no app da InfinitePay se entrou um ou dois pagamentos.",
  },
  inconclusive: {
    subject: "Pagamento não confirmado",
    what: "A InfinitePay avisou de um pagamento que a loja não conseguiu confirmar.",
    todo: "Confira no app da InfinitePay se o dinheiro entrou.",
  },
  incomplete: {
    subject: "Aviso de pagamento incompleto",
    what: "Chegou um aviso de pagamento sem todos os dados, por isso a loja não conseguiu confirmá-lo.",
    todo: "Confira no app da InfinitePay se o dinheiro entrou e atualize o pedido.",
  },
  unknown_order: {
    subject: "Pagamento de pedido não encontrado",
    what: "Chegou um aviso de pagamento para um pedido que a loja não encontrou.",
    todo: "Confira no app da InfinitePay se o dinheiro entrou e, se entrou, faça o estorno ou combine com o cliente.",
  },
}

const SHOP_ALERTS = {
  label_failed: {
    subject: "Etiqueta não gerada",
    what: "O pedido está pago, mas a loja não conseguiu gerar a etiqueta.",
    todo: "Confira no Melhor Envio se a etiqueta já foi comprada. Se não foi, compre manualmente ou rode npm run shipment -- <número do pedido>.",
  },
  label_unpaid: {
    subject: "Etiqueta não paga",
    what: "O Melhor Envio não aceitou o pagamento da etiqueta. O mais comum é falta de saldo.",
    todo: "Confira o saldo no Melhor Envio e rode npm run shipment -- <número do pedido>, ou pague o item que está no carrinho.",
  },
  token_refused: {
    subject: "Melhor Envio recusou o acesso",
    what: "O token do Melhor Envio foi recusado. Enquanto isso, o site oferece só retirada no local e nenhuma etiqueta é comprada.",
    todo: "Gere um novo token no Melhor Envio, com todas as permissões, e atualize MELHOR_ENVIO_TOKEN no Vercel.",
  },
  email_failed: {
    subject: "E-mail do pedido não enviado",
    what: "Há 7 dias a loja não consegue enviar um e-mail deste pedido e desistiu de tentar.",
    todo: "Confira a conta do Resend.",
  },
}

const OWNER_ALERTS = { ...PAYMENT_ALERTS, ...SHOP_ALERTS }

export type OwnerAlertReason = keyof typeof OWNER_ALERTS

// A second label would be paid for again.
const PAID_LABEL_TODO =
  "A etiqueta já está paga: abra o pedido no Melhor Envio e imprima por lá. Não compre outra."

function missingEmailTodo(order: Order) {
  const customer =
    !!order.customer?.email && !order.confirmationEmailSentAt
  if (!customer) {
    return "Não saiu o aviso de venda para a loja; o cliente não foi afetado. Confira o pedido no Studio e a conta do Resend."
  }
  const store = order.storeNotifiedAt
    ? ""
    : " O aviso de venda para a loja também não saiu."
  return `Não saiu a confirmação para o cliente. Fale com o cliente para confirmar o pedido e confira a conta do Resend.${store}`
}

// Everything that needs the owner's attention. Repeating an alert has to produce
// the same content, or Resend refuses the idempotency key.
export async function sendOwnerAlertEmail(
  alert: {
    reason: OwnerAlertReason
    order: Order | null
    orderNumber?: string | null
    transactionNsu?: string | null
    detail?: string | null
  },
  idempotencyKey?: string
) {
  const storeEmail = process.env.STORE_NOTIFICATION_EMAIL
  if (!storeEmail) {
    console.error("[email] STORE_NOTIFICATION_EMAIL not set; alert skipped")
    return false
  }

  const { subject, what, ...alertText } = OWNER_ALERTS[alert.reason]
  const { order } = alert
  const paidLabel =
    alert.reason === "label_failed" && !!order?.shipping?.labelPaidAt
  const todo = paidLabel
    ? PAID_LABEL_TODO
    : alert.reason === "email_failed" && order
      ? missingEmailTodo(order)
      : alertText.todo
  const number = order?.number ?? alert.orderNumber
  const aboutPayment = alert.reason in PAYMENT_ALERTS
  // Some carriers take one volume in each cart request.
  const manyPieces =
    alert.reason === "label_failed" &&
    !paidLabel &&
    (order?.items?.length ?? 0) > 1

  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="font-family: sans-serif; padding: 20px; color: #13110C; background-color: #FFF5F5;">
      <h2 style="color: #C53030;">⚠️ AÇÃO NECESSÁRIA: ${subject}</h2>
      <p>${what}</p>
      <div style="background: #fff; border-left: 4px solid #C53030; padding: 15px; margin: 15px 0;">
        ${
          (aboutPayment || number) &&
          html`<p><strong>Pedido:</strong> ${number || "não identificado"}</p>`
        }
        ${
          aboutPayment &&
          html`<p><strong>Id da transação:</strong> ${
            alert.transactionNsu || "não informado"
          }</p>`
        }
        ${alert.detail && html`<p><strong>Motivo:</strong> ${alert.detail}</p>`}
        ${
          manyPieces &&
          html`<p>Este pedido tem mais de uma peça, e algumas transportadoras aceitam só um volume por etiqueta.</p>`
        }
        ${
          order &&
          html`<p><strong>Total do pedido:</strong> ${formatShippingPrice(
              order.total ?? 0
            )}</p>
        <p><strong>Cliente:</strong> ${order.customer?.name} (${
              order.customer?.email
            }, ${order.customer?.phone})</p>`
        }
        ${
          alert.reason === "conflict" &&
          html`<p><strong>Detalhes:</strong> ${
            order?.conflictNote || "Peça não estava mais disponível."
          }</p>`
        }
      </div>
      <p><strong>O que fazer:</strong> ${todo}</p>
      ${
        aboutPayment &&
        html`<p>Depois de resolver, mude o status do registro de pagamento para "Resolvido" no Sanity Studio.</p>`
      }
      ${
        order &&
        html`<p style="margin-top: 20px;">
        <a href="https://ceramimandy.sanity.studio/structure/order;${encodeURIComponent(
          order._id
        )}" style="background-color: #C53030; color: #fff; padding: 10px 20px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Ver Pedido no Sanity Studio ↗
        </a>
      </p>`
      }
    </body>
    </html>
  `

  return sendEmail({
    to: storeEmail,
    subject: `⚠️ ${subject}${number ? `: pedido ${number}` : ""}`,
    html: body,
    idempotencyKey,
  })
}

// The reports the shop could not confirm yet, in one email.
export async function sendPaymentDigestEmail(
  reports: {
    orderNumber?: string | null
    transactionNsu?: string | null
    receivedAt?: string | null
  }[],
  idempotencyKey: string
) {
  const storeEmail = process.env.STORE_NOTIFICATION_EMAIL
  if (!storeEmail) {
    console.error("[email] STORE_NOTIFICATION_EMAIL not set; digest skipped")
    return false
  }

  const date = (value?: string | null) =>
    value
      ? new Date(value).toLocaleString("pt-BR", {
          timeZone: "America/Sao_Paulo",
          dateStyle: "short",
          timeStyle: "short",
        })
      : "sem data"

  const body = html`
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="font-family: sans-serif; padding: 20px; color: #13110C;">
      <h2>Pagamentos a verificar</h2>
      <p>A InfinitePay avisou destes pagamentos, mas a loja ainda não conseguiu confirmá-los.</p>
      <ul>
        ${reports.map(
          (report) => html`<li style="margin-bottom: 10px;">
          <strong>Pedido ${report.orderNumber || "não identificado"}</strong>,
          recebido em ${date(report.receivedAt)}<br>
          Id da transação: ${report.transactionNsu || "não informado"}
        </li>`
        )}
      </ul>
      <p><strong>O que conferir no app da InfinitePay:</strong> procure cada transação pelo id e veja se o pagamento foi aprovado e qual foi o valor. Se o dinheiro entrou, não venda a peça de novo: fale com o cliente antes de enviar ou estornar.</p>
      <p>A loja tenta confirmar de novo uma vez por dia. A lista também está em "Pagamentos a verificar" no Sanity Studio.</p>
    </body>
    </html>
  `

  return sendEmail({
    to: storeEmail,
    subject: "Pagamentos a verificar",
    html: body,
    idempotencyKey,
  })
}
