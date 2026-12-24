import { NextRequest, NextResponse } from "next/server"

import { isValidEmail } from "@lib/br-documents"
import {
  createCustomerWithPassword,
  getCustomerAuthByEmail,
} from "@lib/auth/customer"
import { requestOtp, verifyOtp } from "@lib/auth/otp"
import { isValidPassword } from "@lib/auth/password"
import { authUnavailableResponse, setSessionCookie } from "@lib/auth/session"
import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"

const WINDOW_MS = 10 * 60 * 1000
// Asking for a code sends an email; confirming one has its own, larger budget.
// The counters are shared with the code login.
const LIMITS = {
  send: { email: 4, ip: 20 },
  code: { email: 10, ip: 30 },
}
const MAX_NAME_LENGTH = 100

const text = (value: unknown) => (typeof value === "string" ? value : "")

function codeFailure(
  { error, retryAfter }: { error: string; retryAfter?: number },
  status: number
) {
  return retryAfter
    ? NextResponse.json(
        { error },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      )
    : NextResponse.json({ error }, { status })
}

export async function POST(req: NextRequest) {
  const unavailable = authUnavailableResponse()
  if (unavailable) return unavailable

  try {
    const body = ((await req.json().catch(() => null)) ?? {}) as Record<
      string,
      unknown
    >

    const name = text(body.name).trim()
    const email = text(body.email).toLowerCase().trim()
    const password = text(body.password)
    const code = text(body.code).trim()

    if (!name || name.length < 2) {
      return NextResponse.json({ error: "Informe seu nome completo." }, { status: 400 })
    }

    if (name.length > MAX_NAME_LENGTH) {
      return NextResponse.json(
        { error: "O nome deve ter no máximo 100 caracteres." },
        { status: 400 }
      )
    }

    if (!email || !isValidEmail(email)) {
      return NextResponse.json({ error: "Informe um e-mail válido." }, { status: 400 })
    }

    if (!password || !isValidPassword(password)) {
      return NextResponse.json(
        { error: "A senha deve ter de 8 a 128 caracteres." },
        { status: 400 }
      )
    }

    const cleanCode = code.replace(/\D/g, "")
    const codeIsInvalid =
      (body.code != null && typeof body.code !== "string") ||
      (code !== "" && cleanCode.length !== 6)
    if (codeIsInvalid) {
      return NextResponse.json(
        { error: "Informe o código de 6 dígitos enviado para seu e-mail." },
        { status: 400 }
      )
    }

    const action = code ? "code" : "send"
    const limited = await rateLimitResponse(
      [
        `code-${code ? "check" : "send"}:ip:${clientIp(req)}`,
        { windowMs: WINDOW_MS, max: LIMITS[action].ip },
      ],
      [
        `code-${code ? "check" : "send"}:email:${email}`,
        { windowMs: WINDOW_MS, max: LIMITS[action].email },
      ]
    )
    if (limited) return limited

    // Step 1: send the code. Nothing here depends on whether the account exists.
    if (!code) {
      const otpRes = await requestOtp(email, { type: "signup", name })
      if (!otpRes.success) {
        return codeFailure(otpRes, 500)
      }

      return NextResponse.json({
        ok: true,
        step: "verify_code",
      })
    }

    // Step 2: Validate verification code
    const verification = await verifyOtp(email, cleanCode)
    if (!verification.success) {
      return codeFailure(verification, 400)
    }

    // Only now is the person known to own the address. An existing password is
    // left as it is, and no session starts from the sign-up form.
    const existingAuth = await getCustomerAuthByEmail(email)
    if (existingAuth?.passwordHash) {
      return NextResponse.json(
        {
          error:
            "Este e-mail já possui uma conta com senha. Entre com sua senha ou com um código por e-mail.",
          hasPassword: true,
        },
        { status: 400 }
      )
    }

    // Create or link customer with validated email and password
    const customer = await createCustomerWithPassword({
      name,
      email,
      password,
    })

    await setSessionCookie({
      customerId: customer._id,
      email: customer.email ?? email,
      name: customer.name ?? name,
    })

    return NextResponse.json({
      ok: true,
      customer: { name: customer.name, email: customer.email },
    })
  } catch (err) {
    console.error(
      `[auth] cadastrar route error (${
        err instanceof Error ? err.name : "unknown error"
      })`
    )
    return NextResponse.json(
      { error: "Não foi possível criar sua conta agora. Tente novamente." },
      { status: 500 }
    )
  }
}
