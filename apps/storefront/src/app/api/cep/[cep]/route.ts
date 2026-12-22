import { NextRequest, NextResponse } from "next/server"

import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"
import { isValidCep, normalizeCep } from "@lib/shipping/cep"

// A purchase asks a few times; only a busy address reaches the shared count.
const LIMIT = { windowMs: 10 * 60 * 1000, max: 60, sharedAfter: 20 }

type ViaCepResponse = {
  logradouro?: string
  bairro?: string
  localidade?: string
  uf?: string
  erro?: boolean | string
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ cep: string }> }
) {
  const cep = normalizeCep((await params).cep)

  if (!isValidCep(cep)) {
    return NextResponse.json({ error: "CEP inválido." }, { status: 400 })
  }

  const limited = await rateLimitResponse([`cep:ip:${clientIp(req)}`, LIMIT])
  if (limited) return limited

  const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, {
    next: { revalidate: 60 * 60 * 24 },
  }).catch(() => null)

  if (!res?.ok) {
    return NextResponse.json(
      { error: "Não foi possível consultar o CEP." },
      { status: 502 }
    )
  }

  const data = (await res.json()) as ViaCepResponse

  if (data.erro) {
    return NextResponse.json({ error: "CEP não encontrado." }, { status: 404 })
  }

  return NextResponse.json({
    street: data.logradouro ?? "",
    neighborhood: data.bairro ?? "",
    city: data.localidade ?? "",
    state: data.uf ?? "",
  })
}
