// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { assert, expect, it, vi } from "vitest"

import SideMenu from "@modules/layout/components/side-menu"

const session = vi.hoisted(() => ({ authenticated: false }))
vi.mock("@modules/auth/auth-context", () => ({ useAuth: () => session }))

it.each([
  { authenticated: false, path: "/entrar" },
  { authenticated: true, path: "/conta" },
  { authenticated: false, path: "/#catalogo" },
])("closes the menu after choosing $path", async ({ authenticated, path }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  session.authenticated = authenticated
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  try {
    await act(async () => root.render(<SideMenu />))
    const button = host.querySelector("button")
    assert.isNotNull(button)
    await act(async () => button.click())
    expect(button.getAttribute("aria-expanded")).toBe("true")

    const links = Array.from(host.querySelectorAll("a"))
    expect(
      links.map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Início", "/"],
      ["Peças", "/#catalogo"],
      ["Sacola", "/sacola"],
      authenticated ? ["Minha Conta", "/conta"] : ["Entrar", "/entrar"],
    ])
    const link = links.find((item) => item.getAttribute("href") === path)
    assert.isDefined(link)
    link.addEventListener("click", (event) => event.preventDefault())
    await act(async () => link.click())
    expect(button.getAttribute("aria-expanded")).toBe("false")
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
