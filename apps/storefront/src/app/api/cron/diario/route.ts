import { NextRequest, NextResponse } from "next/server"

import { runJobs } from "@lib/jobs"
import { safeEqual } from "@lib/safe-equal"

export const maxDuration = 60

// Called once a day by the cron in vercel.json, which sends CRON_SECRET.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    return NextResponse.json({ error: "Serviço indisponível." }, { status: 503 })
  }
  const sent = req.headers.get("authorization") ?? ""
  if (!safeEqual(sent, `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 })
  }

  const result = await runJobs()
  return NextResponse.json(result, { status: result.ok ? 200 : 500 })
}
