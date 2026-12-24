import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import {
  customerDoc,
  FAKE_ADDRESS,
  FAKE_CUSTOMER,
  orderDoc,
} from "../support/fixtures"
import { cookieJar, stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

const RESEND = "https://api.resend.com/emails"
const PASSWORD = "fake-password"
const PUBLIC_FIELDS = {
  name: FAKE_CUSTOMER.name,
  email: FAKE_CUSTOMER.email,
}

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("AUTH_SECRET", "fake-auth-secret-for-tests-only-000000")
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.spyOn(console, "info").mockImplementation(() => {})
  cookieJar.clear()
  const { hashPassword } = await import("@lib/auth/password")
  fake = createFakeSanity([
    customerDoc({ passwordHash: await hashPassword(PASSWORD) }),
  ])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(RESEND, () => ({ id: "fake" }))
})

const post = (body: unknown) =>
  new NextRequest("https://shop.example.test/api/auth", {
    method: "POST",
    headers: { "x-real-ip": "192.0.2.1" },
    body: JSON.stringify(body),
  })

const sentCode = () =>
  (net.callsTo(RESEND).at(-1)!.body as { subject: string }).subject.match(
    /\d{6}/
  )![0]

const passwordLogin = async () => {
  const { POST } = await import("@/app/api/auth/entrar-senha/route")
  return POST(post({ email: FAKE_CUSTOMER.email, password: PASSWORD }))
}

const getSessionAnswer = async () => {
  const { GET } = await import("@/app/api/auth/sessao/route")
  return GET()
}

describe("what the auth routes say about the customer", () => {
  it("returns only name and email for the session", async () => {
    await passwordLogin()

    expect(await (await getSessionAnswer()).json()).toStrictEqual({
      authenticated: true,
      customer: PUBLIC_FIELDS,
    })
  })

  it("returns only name and email after a password login", async () => {
    expect(await (await passwordLogin()).json()).toStrictEqual({
      ok: true,
      customer: PUBLIC_FIELDS,
    })
  })

  it("returns only name and email after a code login", async () => {
    const send = await import("@/app/api/auth/solicitar-codigo/route")
    await send.POST(post({ email: FAKE_CUSTOMER.email }))
    const { POST } = await import("@/app/api/auth/verificar-codigo/route")

    const res = await POST(
      post({ email: FAKE_CUSTOMER.email, code: sentCode() })
    )

    expect(await res.json()).toStrictEqual({
      ok: true,
      customer: PUBLIC_FIELDS,
    })
  })

  it("returns only name and email after sign-up", async () => {
    const { POST } = await import("@/app/api/auth/cadastrar/route")
    const form = {
      name: "Outra Pessoa",
      email: "nova@example.test",
      password: PASSWORD,
    }
    await POST(post(form))

    const res = await POST(post({ ...form, code: sentCode() }))

    expect(await res.json()).toStrictEqual({
      ok: true,
      customer: { name: form.name, email: form.email },
    })
  })
})

describe("account order history", () => {
  const published = orderDoc({ status: "pago" })
  const other = { ...FAKE_CUSTOMER, email: "outra@example.test" }
  let orders: { number: string; status: string; email: string }[]

  beforeEach(async () => {
    fake.docs.set(customerDoc({ _id: "customer.other", ...other }))
    fake.docs.set(
      orderDoc({ _id: "order.other", number: "CM-1002", customer: other })
    )
    fake.docs.set(published)
    fake.docs.set(orderDoc({ _id: `drafts.${published._id}`, status: "enviado" }))
    fake.docs.set(
      orderDoc({ _id: `versions.release.${published._id}`, status: "entregue" })
    )

    expect((await passwordLogin()).status).toBe(200)
    const { GET } = await import("@/app/api/conta/route")
    const response = await GET()
    expect(response.status).toBe(200)
    orders = (await response.json()).orders
  })

  it("returns the signed-in customer's order and no other customer's orders", () => {
    expect(orders).toContainEqual(
      expect.objectContaining({
        id: published._id.replace(/^order\./, ""),
        number: "CM-1001",
        status: "pago",
      })
    )
    for (const order of orders) {
      expect(order.email).toBe(FAKE_CUSTOMER.email)
      expect(order.number).not.toBe("CM-1002")
    }
  })

  it("shows the published status only once despite a draft and a release version", () => {
    expect(orders.map((order) => order.status)).toEqual(["pago"])
  })
})

describe("checkout prefill", () => {
  // The browser's requests, answered by the real routes.
  const browser = () =>
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/auth/sessao") return getSessionAnswer()
      const account = await import("@/app/api/conta/route")
      return account.GET()
    })

  const empty = {
    name: "",
    email: "",
    phone: "",
    cpf: "",
    cep: "",
    street: "",
    number: "",
    complement: "",
    neighborhood: "",
    city: "",
    state: "",
  }

  const load = () => import("@modules/auth/checkout-prefill")

  it("fills an empty form from the account of who is logged in", async () => {
    await passwordLogin()
    browser()
    const { fetchCheckoutCustomer, prefillForm } = await load()

    const form = prefillForm(empty, (await fetchCheckoutCustomer())!)

    expect(form).toMatchObject({
      name: FAKE_CUSTOMER.name,
      email: FAKE_CUSTOMER.email,
      phone: FAKE_CUSTOMER.phone,
      cpf: FAKE_CUSTOMER.cpf,
      cep: "01001-000",
      street: FAKE_ADDRESS.street,
      city: FAKE_ADDRESS.city,
    })
  })

  it("finds no customer when nobody is logged in", async () => {
    browser()
    const { fetchCheckoutCustomer } = await load()

    expect(await fetchCheckoutCustomer()).toBeNull()
  })

  it("keeps what the customer already typed", async () => {
    const { prefillForm } = await load()
    const typed = {
      ...empty,
      name: "Nome Digitado",
      phone: "(11) 95555-5555",
      cep: "01001-000",
      number: "99",
    }

    const form = prefillForm(typed, {
      ...FAKE_CUSTOMER,
      address: FAKE_ADDRESS,
    })

    expect(form).toMatchObject({
      name: "Nome Digitado",
      phone: "(11) 95555-5555",
      number: "99",
      email: FAKE_CUSTOMER.email,
      street: FAKE_ADDRESS.street,
    })
  })

  it.each([{ cep: "20000-000" }, { street: "Outra Rua" }])(
    "does not mix the saved address with a different one: %j",
    async (typed) => {
      const { prefillForm } = await load()

      const form = prefillForm(
        { ...empty, ...typed },
        { address: FAKE_ADDRESS }
      )

      expect(form).toEqual({ ...empty, ...typed })
    }
  )
})
