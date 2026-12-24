import { beforeEach, describe, expect, it, vi } from "vitest"

import { orderDoc, productDoc } from "../support/fixtures"
import { items, openShop, ORDER_A, type Shop } from "../support/shop"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

let shop: Shop

beforeEach(async () => {
  shop = await openShop(sanity)
})

const paySuccessfully = async () => {
  expect((await shop.webhook()).status).toBe(200)
  expect(shop.doc(ORDER_A).status).toBe("pago")
}

describe("pieces at the moment of the payment", () => {
  it("may have been deleted", async () => {
    shop.fake.docs.delete("piece-1")

    await paySuccessfully()

    expect(shop.fake.docs.get("piece-1")).toBeUndefined()
    expect(shop.fake.docs.get("drafts.piece-1")).toBeUndefined()
    expect(console.warn).toHaveBeenCalledWith(
      "[orders] CM-1001: paid with a piece that no longer exists"
    )
  })

  it("may exist only as a draft", async () => {
    shop.fake.docs.delete("piece-1")
    shop.fake.docs.set(productDoc({ _id: "drafts.piece-1" }))

    await paySuccessfully()

    expect(shop.doc("drafts.piece-1").inventory).toBe(0)
    expect(shop.fake.docs.get("piece-1")).toBeUndefined()
  })

  it("are sold on the published document and on its draft", async () => {
    shop.fake.docs.set(productDoc({ _id: "drafts.piece-1", title: "Editando" }))

    await paySuccessfully()

    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(shop.doc("drafts.piece-1")).toMatchObject({
      inventory: 0,
      title: "Editando",
    })
  })

  it("lose one unit when there are several, on the draft too", async () => {
    shop.fake.docs.set(productDoc({ inventory: 5 }))
    shop.fake.docs.set(productDoc({ _id: "drafts.piece-1", inventory: 5 }))

    await paySuccessfully()
    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc("piece-1").inventory).toBe(4)
    expect(shop.doc("drafts.piece-1").inventory).toBe(4)
  })

  it("keeps another customer's reservation when units are left", async () => {
    const other = {
      reservedBy: "order.someone-else",
      reservedUntil: new Date(Date.now() + 60_000).toISOString(),
    }
    shop.fake.docs.set(productDoc({ inventory: 5, ...other }))

    await paySuccessfully()

    expect(shop.doc("piece-1")).toMatchObject({ inventory: 4, ...other })
  })

  it("sells what is left when one of two is gone", async () => {
    shop = await openShop(sanity, [
      productDoc(),
      orderDoc({ items: items("piece-1", "gone") }),
    ])

    await paySuccessfully()

    expect(shop.doc("piece-1").inventory).toBe(0)
  })
})
