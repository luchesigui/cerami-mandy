import "server-only"

import crypto from "node:crypto"

import { isValidEmail } from "@lib/br-documents"
import { sendAuthCodeEmail, sendSignupVerificationEmail } from "@lib/email"
import { safeEqual } from "@lib/safe-equal"
import { RevisionConflictError, retryOnConflict } from "@lib/orders/store"
import { AUTH_OTP_BY_ID_QUERY } from "@/sanity/queries"
import { writeClient } from "@/sanity/write-client"

const OTP_EXPIRATION_MS = 15 * 60 * 1000 // 15 minutes
// Attempts are counted per email and window, whatever happens to the codes.
export const OTP_WINDOW_MS = 60 * 60 * 1000
const MAX_ATTEMPTS = 5

const LOCKED_ERROR =
  "Muitas tentativas de código para este e-mail. Aguarde até uma hora ou entre com sua senha."
const BUSY_ERROR =
  "Muitas tentativas ao mesmo tempo. Aguarde um instante e tente novamente."
const SEND_ERROR = "Não foi possível enviar o código. Tente novamente."
const MISSING_ERROR =
  "Código não encontrado ou já utilizado. Solicite um novo."

export function getOtpDocId(email: string): string {
  const hash = crypto.createHash("sha256").update(email.toLowerCase().trim()).digest("hex").slice(0, 24)
  return `authOtp.${hash}`
}

function hashCode(email: string, code: string): string {
  return crypto
    .createHash("sha256")
    .update(`${email.toLowerCase().trim()}:${code.trim()}`)
    .digest("hex")
}

export type RequestOtpOptions = {
  type?: "login" | "signup"
  name?: string
}

// `retryAfter`, in seconds, marks a refusal for too many attempts.
type Failure = { success: false; error: string; retryAfter?: number }

export type RequestOtpResult = { success: true } | Failure

export type VerifyOtpResult = { success: true; email: string } | Failure

const readRecord = (id: string) =>
  writeClient.fetch(AUTH_OTP_BY_ID_QUERY, { id })

// The attempts that still count, and the window they belong to.
function attemptWindow(
  record: Awaited<ReturnType<typeof readRecord>>,
  now: number
) {
  // Records written before the window existed only have their creation date.
  const startedAt = record?.windowStartedAt ?? record?.createdAt
  const end = startedAt ? Date.parse(startedAt) + OTP_WINDOW_MS : 0
  if (!startedAt || !(end > now)) {
    return {
      attempts: 0,
      startedAt: new Date(now).toISOString(),
      secondsLeft: Math.ceil(OTP_WINDOW_MS / 1000),
    }
  }
  return {
    attempts: record?.attempts ?? 0,
    startedAt,
    secondsLeft: Math.ceil((end - now) / 1000),
  }
}

const locked = (retryAfter: number): Failure => ({
  success: false,
  error: LOCKED_ERROR,
  retryAfter,
})

// Errors of a write can carry the document, so only the name is logged.
const errorName = (err: unknown) =>
  err instanceof Error ? err.name : "unknown error"

// Stores a new code, keeping the attempts of the current window.
function saveCode(id: string, email: string, codeHash: string) {
  return retryOnConflict("login code", async (): Promise<Failure | null> => {
    const record = await readRecord(id)
    const now = Date.now()
    const { attempts, startedAt, secondsLeft } = attemptWindow(record, now)
    if (attempts >= MAX_ATTEMPTS) return locked(secondsLeft)

    const fields = {
      email,
      codeHash,
      expiresAt: new Date(now + OTP_EXPIRATION_MS).toISOString(),
      attempts,
      windowStartedAt: startedAt,
      createdAt: new Date(now).toISOString(),
    }
    if (record) {
      await writeClient
        .patch(id)
        .ifRevisionId(record._rev)
        .set(fields)
        .commit()
    } else {
      await writeClient.create({ _id: id, _type: "authOtp", ...fields })
    }
    return null
  })
}

// Removes the code, unless a newer one took its place. False if it was gone.
function removeCode(
  id: string,
  codeHash: string,
  changes: { resetAttempts?: boolean } = {}
) {
  return retryOnConflict("login code removal", async () => {
    const record = await readRecord(id)
    if (record?.codeHash !== codeHash) return false
    let patch = writeClient.patch(id).ifRevisionId(record._rev)
    patch = changes.resetAttempts
      ? patch
          .set({ attempts: 0 })
          .unset(["codeHash", "expiresAt", "windowStartedAt", "createdAt"])
      : patch.unset(["codeHash", "expiresAt"])
    await patch.commit()
    return true
  })
}

// Local development has no email provider: the terminal is the inbox.
function printDevelopmentCode(code: string) {
  const local =
    process.env.NODE_ENV === "development" &&
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    !process.env.RESEND_API_KEY
  if (local) console.info(`[auth] development login code: ${code}`)
  return local
}

export async function requestOtp(
  email: string,
  options?: RequestOtpOptions
): Promise<RequestOtpResult> {
  const cleanEmail = email.toLowerCase().trim()
  if (!isValidEmail(cleanEmail)) {
    return { success: false, error: "Informe um e-mail válido." }
  }

  const code = crypto.randomInt(100000, 1000000).toString()
  const codeHash = hashCode(cleanEmail, code)
  const id = getOtpDocId(cleanEmail)

  try {
    const refused = await saveCode(id, cleanEmail, codeHash)
    if (refused) return refused

    const sent =
      options?.type === "signup"
        ? await sendSignupVerificationEmail(cleanEmail, code, options.name)
        : await sendAuthCodeEmail(cleanEmail, code)

    if (sent || printDevelopmentCode(code)) return { success: true }

    await removeCode(id, codeHash)
    return { success: false, error: SEND_ERROR }
  } catch (err) {
    console.error(`[auth] Failed to generate a login code (${errorName(err)})`)
    return { success: false, error: SEND_ERROR }
  }
}

// Spends one attempt before the code is looked at. The revision check lets one
// request at a time through, so parallel guesses cannot share an attempt.
function claimAttempt(id: string) {
  return retryOnConflict("login attempt", async () => {
    const record = await readRecord(id)
    const now = Date.now()
    const { attempts, startedAt, secondsLeft } = attemptWindow(record, now)
    if (attempts >= MAX_ATTEMPTS) return locked(secondsLeft)
    if (!record?.codeHash || !record.expiresAt) {
      return { success: false as const, error: MISSING_ERROR }
    }
    if (Date.parse(record.expiresAt) < now) {
      return {
        success: false as const,
        error: "Código expirado. Solicite um novo código.",
      }
    }

    await writeClient
      .patch(id)
      .ifRevisionId(record._rev)
      .set({ attempts: attempts + 1, windowStartedAt: startedAt })
      .commit()
    return {
      success: true as const,
      codeHash: record.codeHash,
      remaining: MAX_ATTEMPTS - (attempts + 1),
      secondsLeft,
    }
  })
}

export async function verifyOtp(email: string, code: string): Promise<VerifyOtpResult> {
  const cleanEmail = email.toLowerCase().trim()
  const cleanCode = code.trim().replace(/\D/g, "")

  if (!cleanCode || cleanCode.length !== 6) {
    return { success: false, error: "O código deve ter 6 dígitos." }
  }

  const id = getOtpDocId(cleanEmail)

  try {
    const claim = await claimAttempt(id)
    if (!claim.success) return claim

    if (!safeEqual(claim.codeHash, hashCode(cleanEmail, cleanCode))) {
      if (claim.remaining <= 0) return locked(claim.secondsLeft)
      return {
        success: false,
        error: `Código incorreto. Você tem mais ${claim.remaining} tentativa(s).`,
      }
    }

    // A code works once: only the request that removes it gets in.
    const first = await removeCode(id, claim.codeHash, { resetAttempts: true })
    return first
      ? { success: true, email: cleanEmail }
      : { success: false, error: MISSING_ERROR }
  } catch (err) {
    if (!(err instanceof RevisionConflictError)) throw err
    return { success: false, error: BUSY_ERROR, retryAfter: 1 }
  }
}
