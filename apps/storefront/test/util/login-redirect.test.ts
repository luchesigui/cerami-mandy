import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import LoginPage from "@/app/(main)/entrar/page"

const navigation = vi.hoisted(() => ({
  query: "",
  push: vi.fn(),
  replace: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigation.push, replace: navigation.replace }),
  useSearchParams: () => new URLSearchParams(navigation.query),
}))

// Server rendering skips effects and there is no DOM library, so run them during
// render to reach the page's "already logged in" redirect.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: (effect: () => unknown) => {
    effect()
  },
}))

async function openLoginWhileSignedIn(redirect: string) {
  navigation.query = new URLSearchParams({ redirect }).toString()
  renderToString(createElement(LoginPage))
  await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalled())
}

describe("login page redirect", () => {
  beforeEach(() => {
    navigation.replace.mockClear()
    vi.stubGlobal("fetch", async () => Response.json({ authenticated: true }))
  })

  it("links back to the shop without requiring sign-in", () => {
    vi.stubGlobal("fetch", async () => Response.json({ authenticated: false }))
    navigation.query = ""
    expect(renderToString(createElement(LoginPage))).toContain('href="/"')
  })

  it("sends a signed-in customer to the requested path", async () => {
    await openLoginWhileSignedIn("/finalizar")

    expect(navigation.replace.mock.calls).toEqual([["/finalizar"]])
  })

  it.each(["javascript:alert(1)", "https://evil.test"])(
    "sends a signed-in customer to /conta instead of %s",
    async (redirect) => {
      await openLoginWhileSignedIn(redirect)

      expect(navigation.replace.mock.calls).toEqual([["/conta"]])
    }
  )
})
