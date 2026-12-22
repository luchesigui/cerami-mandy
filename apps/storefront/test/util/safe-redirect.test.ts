import { describe, expect, it } from "vitest"

import { safeRedirect } from "@lib/util/safe-redirect"

const SITE = "https://shop.test"

describe("safeRedirect", () => {
  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,x",
    "//evil.test",
    "/\\evil.test",
    "\\\\evil.test",
    "https://evil.test",
    "/\t/evil.test",
    "/..//evil.test",
    "/.//evil.test",
    "conta",
    "",
    null,
  ])("falls back to /conta for %j", (value) => {
    const result = safeRedirect(value)

    expect(result).toBe("/conta")
    expect(new URL(result, SITE).origin).toBe(SITE)
  })

  it.each(["/conta", "/finalizar", "/pedido/123?t=abc#pagamento"])(
    "keeps the path %s",
    (value) => {
      expect(safeRedirect(value)).toBe(value)
    }
  )
})
