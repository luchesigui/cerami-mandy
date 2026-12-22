import { NextRequest, NextResponse } from "next/server"

import { isValidEmail } from "@lib/br-documents"
import {
  createCustomerWithPassword,
  getCustomerAuthByEmail,
} from "@lib/auth/customer"
import { requestOtp, verifyOtp } from "@lib/auth/otp"
import { isValidPassword } from "@lib/auth/password"
import { setSessionCookie } from "@lib/auth/session"
import { isRateLimited } from "@lib/rate-limit"

const WINDOW_MS = 10 * 60 * 1000
// Asking for a code sends an email; confirming one has its own, larger budget.
const LIMITS = {
  send: { email: 4, ip: 10 },
  code: { email: 10, ip: 30 },
}
const MAX_NAME_LENGTH = 100

const text = (value: unknown) => (typeof value === "string" ? value : "")

export async function POST(req: NextRequest) {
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
        { error: "A senha deve conter no mínimo 6 caracteres." },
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

    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "127.0.0.1"
    const action = code ? "code" : "send"
    // IP first, so a blocked IP does not use up the attempts of an address.
    if (
      isRateLimited(`signup-${action}:ip:${ip}`, {
        windowMs: WINDOW_MS,
        max: LIMITS[action].ip,
      }) ||
      isRateLimited(`signup-${action}:email:${email}`, {
        windowMs: WINDOW_MS,
        max: LIMITS[action].email,
      })
    ) {
      return NextResponse.json(
        {
          error:
            "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente.",
        },
        { status: 429, headers: { "Retry-After": "60" } }
      )
    }

    const existingAuth = await getCustomerAuthByEmail(email)
    if (existingAuth && existingAuth.passwordHash) {
      return NextResponse.json(
        {
          error: "Este e-mail já possui uma conta com senha. Faça login com sua senha.",
          hasPassword: true,
        },
        { status: 400 }
      )
    }

    // Step 1: Send verification code to email if code not provided
    if (!code) {
      const otpRes = await requestOtp(email, { type: "signup", name })
      if (!otpRes.success) {
        return NextResponse.json(
          { error: otpRes.error ?? "Não foi possível enviar o código de validação." },
          { status: 400 }
        )
      }

      return NextResponse.json({
        ok: true,
        step: "verify_code",
      })
    }

    // Step 2: Validate verification code
    const verification = await verifyOtp(email, cleanCode)
    if (!verification.success) {
      return NextResponse.json({ error: verification.error }, { status: 400 })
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
      customer: {
        id: customer._id,
        name: customer.name,
        email: customer.email,
      },
    })
  } catch (err) {
    console.error("[auth] cadastrar route error:", err)
    return NextResponse.json(
      { error: "Não foi possível criar sua conta agora. Tente novamente." },
      { status: 500 }
    )
  }
}
