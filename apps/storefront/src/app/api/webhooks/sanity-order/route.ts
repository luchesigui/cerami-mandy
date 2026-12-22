import { NextRequest, NextResponse } from "next/server"
import { parseBody } from "next-sanity/webhook"

import { notifyOrderShipped } from "@lib/orders"

const ORDER_ID =
  /^order\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The route is public, so a response never says more than this.
const reply = (ok: boolean, status = 200) =>
  NextResponse.json({ ok }, { status })

export async function POST(req: NextRequest) {
  const secret = process.env.SANITY_WEBHOOK_SECRET?.trim()
  if (!secret) {
    console.error("[webhooks/sanity-order] SANITY_WEBHOOK_SECRET is not set")
    return reply(false, 503)
  }

  try {
    let parsed
    try {
      parsed = await parseBody<{ _id?: unknown } | null>(req, secret)
    } catch (err) {
      // parseBody parses the JSON before it reports the signature.
      if (err instanceof SyntaxError) return reply(false, 401)
      throw err
    }

    if (parsed.isValidSignature !== true) return reply(false, 401)

    const id = parsed.body?._id
    if (typeof id !== "string") return reply(false, 400)
    // Ignore draft edits until published
    if (id.startsWith("drafts.")) return reply(true)
    if (!ORDER_ID.test(id)) return reply(false, 400)

    const result = await notifyOrderShipped(id)
    // An email that was due and did not go out: a 500 makes Sanity try again.
    if (result.failed) {
      console.error("[webhooks/sanity-order] shipping email failed")
      return reply(false, 500)
    }
    // Nothing to send is a normal outcome: a 200 keeps Sanity from retrying.
    // result.message may hold the customer's email, so it is not logged.
    if (!result.success) {
      console.info("[webhooks/sanity-order] no shipping email sent")
    }
    return reply(result.success)
  } catch (err) {
    console.error(
      `[webhooks/sanity-order] error processing order shipment (${
        (err as Error).name
      })`
    )
    return reply(false, 500)
  }
}
