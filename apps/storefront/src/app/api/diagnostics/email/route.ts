import { createHash, timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"
import { sendDiagnosticEmail } from "@lib/email"

const TOKEN_HASH = "3634fccad0716fcbc450bb3f8b65bc12e93a96efcfb2f25090820fead35f4e01"
const EXPIRES_AT = 1796774056

export async function POST(req: Request) {
  if (process.env.VERCEL_ENV !== "production") {
    return NextResponse.json({ error: "not_found" }, { status: 404 })
  }
  const bearer = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
  const actual = Uint8Array.from(createHash("sha256").update(bearer ?? "").digest())
  const expected = Uint8Array.from(Buffer.from(TOKEN_HASH, "hex"))
  if (Date.now() / 1000 > EXPIRES_AT || !timingSafeEqual(actual, expected)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  const result = await sendDiagnosticEmail()
  return NextResponse.json({
    ...result,
    configuration: {
      apiKeyPresent: Boolean(process.env.RESEND_API_KEY),
      senderConfigured: Boolean(process.env.EMAIL_FROM),
      recipient: "gui.olhenrique@gmail.com",
    },
  })
}
