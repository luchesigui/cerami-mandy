import { NextRequest, NextResponse } from "next/server"

import { isValidEmail } from "@lib/br-documents"
import { getOrCreateCustomer } from "@lib/auth/customer"
import { verifyOtp } from "@lib/auth/otp"
import { setSessionCookie } from "@lib/auth/session"
import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"

const WINDOW_MS = 10 * 60 * 1000

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as {
      email?: unknown
      code?: unknown
    } | null
    const email =
      typeof body?.email === "string" ? body.email.toLowerCase().trim() : ""
    const code = typeof body?.code === "string" ? body.code.trim() : ""

    if (!email || !isValidEmail(email)) {
      return NextResponse.json({ error: "Informe um e-mail válido." }, { status: 400 })
    }

    if (!code || code.length !== 6) {
      return NextResponse.json({ error: "Informe o código de 6 dígitos." }, { status: 400 })
    }

    // Shared with sign-up: both check a code.
    const limited = await rateLimitResponse(
      [`code-check:ip:${clientIp(req)}`, { windowMs: WINDOW_MS, max: 30 }],
      [`code-check:email:${email}`, { windowMs: WINDOW_MS, max: 10 }]
    )
    if (limited) return limited

    const verification = await verifyOtp(email, code)
    if (!verification.success) {
      const { error, retryAfter } = verification
      return retryAfter
        ? NextResponse.json(
            { error },
            { status: 429, headers: { "Retry-After": String(retryAfter) } }
          )
        : NextResponse.json({ error }, { status: 400 })
    }

    // Get existing customer or create a new customer record
    const customer = await getOrCreateCustomer({
      email,
      name: email.split("@")[0],
    })

    await setSessionCookie({
      customerId: customer._id,
      email: customer.email ?? email,
      name: customer.name ?? undefined,
    })

    return NextResponse.json({
      ok: true,
      customer: {
        id: customer._id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        cpf: customer.cpf,
        address: customer.address,
      },
    })
  } catch (err) {
    console.error(
      `[auth] verify-otp route error (${
        err instanceof Error ? err.name : "unknown error"
      })`
    )
    return NextResponse.json({ error: "Não foi possível verificar o código agora." }, { status: 500 })
  }
}
