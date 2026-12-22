// Wiring for a test that imports application code. vi.mock is hoisted, so it
// has to be written in the test file:
//
//   const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
//   vi.mock("@/sanity/client", () => ({
//     get client() {
//       return sanity.client
//     },
//   }))
//   vi.mock("next/headers", async () =>
//     (await import("../support/mocks")).nextHeadersMock()
//   )
//
//   beforeEach(async () => {
//     // Modules keep state (sender cache, rate limits, the write client).
//     vi.resetModules()
//     stubShopEnv()
//     cookieJar.clear()
//     fake = createFakeSanity([productDoc()])
//     sanity.client = fake.client
//     orders = await import("@lib/orders") // always after the lines above
//   })
//
// Use instanceof only with classes imported the same way, after resetModules.
import { vi } from "vitest"

// Fake credentials. Without the write token the fake rejects writes, as Sanity does.
export function stubShopEnv() {
  vi.stubEnv("SANITY_API_WRITE_TOKEN", "fake-write-token")
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://shop.example.test")
  vi.stubEnv("INFINITEPAY_HANDLE", "fake-handle")
}

type Cookie = { name: string; value: string; [option: string]: unknown }

// Kept on globalThis so that it survives vi.resetModules().
const globals = globalThis as typeof globalThis & {
  testCookieJar?: Map<string, Cookie>
}
export const cookieJar = (globals.testCookieJar ??= new Map())

export function nextHeadersMock() {
  const store = {
    get: (name: string) => cookieJar.get(name),
    getAll: () => Array.from(cookieJar.values()),
    has: (name: string) => cookieJar.has(name),
    set(name: string, value: string, options: Record<string, unknown> = {}) {
      cookieJar.set(name, { ...options, name, value })
    },
    delete(name: string) {
      cookieJar.delete(name)
    },
  }
  return { cookies: async () => store }
}
