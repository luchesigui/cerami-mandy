import { createRequire } from "node:module"
import { describe, expect, it, vi } from "vitest"

type HeaderRule = {
  source: string
  headers: { key: string; value: string }[]
}

// next.config.js is CommonJS, so it is loaded the way Next.js loads it.
const config = createRequire(import.meta.url)("../next.config.js") as {
  headers: () => Promise<HeaderRule[]>
}

async function siteHeaders() {
  const rules = await config.headers()
  const rule = rules.find(({ source }) => source === "/:path*")
  return Object.fromEntries(
    (rule?.headers ?? []).map(({ key, value }) => [key, value])
  )
}

describe("security headers", () => {
  it("keeps account, sign-in and API responses out of search results", async () => {
    const rules = await config.headers()
    for (const route of ["/conta", "/entrar", "/api/:path*"]) {
      expect(rules.find(({ source }) => source === route)?.headers).toContainEqual({
        key: "X-Robots-Tag", value: "noindex, nofollow",
      })
    }
  })

  it("are sent on every path", async () => {
    expect(await siteHeaders()).toMatchObject({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Frame-Options": "DENY",
    })
  })

  it("enforce only frame-ancestors", async () => {
    const headers = await siteHeaders()

    expect(headers["Content-Security-Policy"]).toBe("frame-ancestors 'none'")
  })

  it("report the full policy without enforcing it", async () => {
    const policy = (await siteHeaders())["Content-Security-Policy-Report-Only"]

    expect(policy?.split("; ")).toEqual(
      expect.arrayContaining([
        "default-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
      ])
    )
    expect(policy).not.toContain("'unsafe-eval'")
    expect(policy).not.toContain("ws:")
  })

  it("allow eval and websockets in development", async () => {
    vi.stubEnv("NODE_ENV", "development")

    const policy = (await siteHeaders())["Content-Security-Policy-Report-Only"]

    expect(policy).toContain("'unsafe-eval'")
    expect(policy).toContain("ws:")
  })
})
