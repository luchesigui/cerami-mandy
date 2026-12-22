import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch, type FetchHandler } from "../support/fake-fetch"
import { createFakeSanity } from "../support/fake-sanity"
import { stubShopEnv } from "../support/mocks"
import {
  endlessBody,
  fakeTimeouts,
  never,
  outcomeAfter,
} from "../support/timeouts"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const VIACEP = "https://viacep.com.br/*"

let net: ReturnType<typeof createFakeFetch>
let route: typeof import("@/app/api/cep/[cep]/route")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  sanity.client = createFakeSanity([]).client
  net = createFakeFetch()
  route = await import("@/app/api/cep/[cep]/route")
})

afterEach(() => {
  vi.useRealTimers()
})

const lookup = () =>
  route.GET(new NextRequest("https://shop.example.test/api/cep/01001000"), {
    params: Promise.resolve({ cep: "01001000" }),
  })

describe("the address lookup", () => {
  it.each<[string, FetchHandler]>([
    ["no answer", () => never()],
    ["a body that never ends", ({ signal }) => endlessBody(signal)],
  ])("answers 502 after 8 s with %s", async (_, handler) => {
    fakeTimeouts()
    net.on(VIACEP, handler)

    const res = await outcomeAfter(lookup(), () => net.calls.length === 1)

    expect((res as Response).status).toBe(502)
  })

  it.each(["<html></html>", "null"])("answers 502 for %s", async (body) => {
    net.on(VIACEP, () => new Response(body))

    expect((await lookup()).status).toBe(502)
  })
})
