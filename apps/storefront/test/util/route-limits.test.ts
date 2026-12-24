import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

let fake: FakeSanity
let writes: number

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2030-01-01T12:00:00Z") })
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("AUTH_SECRET", "fake-auth-secret-for-tests-only-000000")
  vi.spyOn(console, "error").mockImplementation(() => {})
  fake = createFakeSanity([])
  sanity.client = fake.client
  writes = 0
  fake.beforeCommit = () => {
    writes++
  }
})

afterEach(() => {
  vi.useRealTimers()
})

const request = (body?: unknown, ip = "192.0.2.1") =>
  new NextRequest("https://shop.example.test/api", {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-real-ip": ip },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

describe("route limits", () => {
  it("counts address lookups in Sanity only when they are many", async () => {
    const net = createFakeFetch()
    net.on("https://viacep.com.br/*", () => ({ localidade: "Cidade" }))
    const { GET } = await import("@/app/api/cep/[cep]/route")
    const ask = () =>
      GET(request(), { params: Promise.resolve({ cep: "01001000" }) })

    for (let i = 0; i < 20; i++) expect((await ask()).status).toBe(200)
    expect(writes).toBe(0)

    for (let i = 0; i < 40; i++) expect((await ask()).status).toBe(200)
    const res = await ask()

    expect(res.status).toBe(429)
    expect(res.headers.get("Retry-After")).toBe("600")
    expect(net.calls).toHaveLength(60)
  })

  it("stops shipping quotes before reading the pieces", async () => {
    let reads = 0
    fake.beforeFetch = () => {
      reads++
    }
    const { POST } = await import("@/app/api/frete/route")
    const ask = () =>
      POST(request({ cep: "01001000", productIds: ["missing"] }))

    for (let i = 0; i < 120; i++) expect((await ask()).status).toBe(409)
    expect((await ask()).status).toBe(429)
    expect(reads).toBe(120)
  })

  it("does not count a checkout with invalid data", async () => {
    const { POST } = await import("@/app/api/checkout/route")

    expect((await POST(request({}))).status).toBe(400)
    expect(writes).toBe(0)
  })

  it("limits fair interest by address across IPs", async () => {
    const { POST } = await import("@/app/api/modo-feirinha/interesse/route")
    const ask = (ip: string) =>
      POST(
        request({ productId: "missing", email: "cliente@example.test" }, ip)
      )

    for (let i = 0; i < 10; i++) {
      expect((await ask(`192.0.2.${i}`)).status).toBe(404)
    }

    expect((await ask("192.0.2.99")).status).toBe(429)
  })

  it("limits code requests by address across IPs", async () => {
    vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
    vi.spyOn(console, "info").mockImplementation(() => {})
    const net = createFakeFetch()
    net.on("https://api.resend.com/emails", () => ({ id: "fake" }))
    const { POST } = await import("@/app/api/auth/solicitar-codigo/route")
    const ask = (ip: string) =>
      POST(request({ email: "cliente@example.test" }, ip))

    for (let i = 0; i < 4; i++) {
      expect((await ask(`192.0.2.${i}`)).status).toBe(200)
    }

    expect((await ask("192.0.2.99")).status).toBe(429)
    expect(net.calls).toHaveLength(4)
  })
})
