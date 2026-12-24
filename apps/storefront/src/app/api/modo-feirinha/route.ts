import { NextResponse } from "next/server"
import { getFairMode } from "@lib/fair-mode"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET() {
  try {
    return NextResponse.json(
      { active: await getFairMode() },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch {
    console.error("[fair-mode] status lookup failed")
    return NextResponse.json(
      { error: "Não foi possível consultar o modo feirinha." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}
