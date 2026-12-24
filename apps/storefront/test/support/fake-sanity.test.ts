import { ClientError } from "@sanity/client"
import { describe, expect, it } from "vitest"

import * as queries from "@/sanity/queries"

import { createFakeSanity } from "./fake-sanity"
import { customerDoc, orderDoc, productDoc } from "./fixtures"

const seed = () =>
  createFakeSanity([
    productDoc(),
    productDoc({ _id: "drafts.piece-1", title: "Rascunho" }),
    orderDoc(),
    customerDoc(),
    { _id: "counter", _type: "orderCounter", value: 0 },
  ])

const writer = (fake: ReturnType<typeof seed>) =>
  fake.client.withConfig({ token: "fake-token", perspective: "raw" })

const ALL_IDS = `*[]._id`

async function rejection(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason
  )
  expect(error).toBeInstanceOf(ClientError)
  return error as ClientError
}

describe("fake Sanity", () => {
  it("hides ids with a dot from a view without a token", async () => {
    const fake = seed()
    const anonymous = fake.client.withConfig({ perspective: "raw" })

    expect(await anonymous.fetch(ALL_IDS)).toEqual(["counter", "piece-1"])
    expect(await anonymous.getDocument(orderDoc()._id)).toBeUndefined()
  })

  it("excludes drafts unless the perspective is raw", async () => {
    const fake = seed()
    const reader = fake.client.withConfig({ token: "fake-token" })

    expect(await reader.fetch(ALL_IDS)).not.toContain("drafts.piece-1")
    expect(await reader.fetch(ALL_IDS)).toContain(orderDoc()._id)
    expect(await writer(fake).fetch(ALL_IDS)).toContain("drafts.piece-1")
  })

  it("rejects writes from a view without a token", async () => {
    const fake = seed()

    const error = await rejection(
      fake.client.patch("piece-1").set({ price: 1 }).commit()
    )

    expect(error.statusCode).toBe(403)
    expect(fake.docs.get("piece-1")?.price).toBe(25)
  })

  it("returns copies", async () => {
    const fake = seed()

    const doc = await writer(fake).getDocument("piece-1")
    if (doc) doc.price = 1

    expect(fake.docs.get("piece-1")?.price).toBe(25)
  })

  it("applies nothing when one operation of a transaction fails", async () => {
    const fake = seed()

    const error = await rejection(
      writer(fake)
        .transaction()
        .patch("piece-1", (patch) => patch.set({ price: 1 }))
        .create({ _id: "other", _type: "product" })
        .patch("missing", (patch) => patch.set({ price: 1 }))
        .commit()
    )

    expect(error.statusCode).toBe(409)
    expect(error.details).toMatchObject({
      type: "mutationError",
      items: [{ error: { type: "documentNotFoundError" } }],
    })
    expect(fake.docs.get("piece-1")?.price).toBe(25)
    expect(fake.docs.get("other")).toBeUndefined()
  })

  it("rejects a stale revision with 409", async () => {
    const fake = seed()
    const stale = fake.docs.get("piece-1")?._rev ?? ""
    fake.docs.update("piece-1", { price: 30 })

    const error = await rejection(
      writer(fake)
        .patch("piece-1")
        .ifRevisionId(stale)
        .set({ price: 1 })
        .commit()
    )

    expect(error.statusCode).toBe(409)
    expect(error.details).toMatchObject({
      items: [{ error: { type: "documentRevisionIDDoesNotMatchError" } }],
    })
    expect(fake.docs.get("piece-1")?.price).toBe(30)
  })

  it("rejects a duplicate id with 409", async () => {
    const error = await rejection(writer(seed()).create(productDoc()))

    expect(error.statusCode).toBe(409)
    expect(error.details).toMatchObject({
      items: [{ error: { type: "documentAlreadyExistsError" } }],
    })
  })

  it("lets exactly one of two interleaved revision patches win", async () => {
    const fake = seed()
    const client = writer(fake)
    const reserve = async (by: string) => {
      const doc = await client.getDocument("piece-1")
      return client
        .patch("piece-1")
        .ifRevisionId(doc?._rev ?? "")
        .set({ reservedBy: by })
        .commit()
    }

    const results = await Promise.allSettled([reserve("a"), reserve("b")])

    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ])
  })

  it("keeps every increment made concurrently", async () => {
    const fake = seed()
    const increment = () =>
      writer(fake).patch("counter").inc({ value: 1 }).commit()

    await Promise.all([increment(), increment(), increment()])

    expect(fake.docs.get("counter")?.value).toBe(3)
  })

  it("creates missing parents for a dotted set", async () => {
    const fake = seed()

    await writer(fake)
      .patch("piece-1")
      .set({ "payment.paidAt": "2030-01-01T00:00:00Z" })
      .commit()

    expect(fake.docs.get("piece-1")?.payment).toEqual({
      paidAt: "2030-01-01T00:00:00Z",
    })
  })

  it("applies the other patch operations", async () => {
    const fake = seed()

    await writer(fake)
      .patch("counter")
      .setIfMissing({ value: 100, events: [] })
      .append("events", ["first"])
      .dec({ value: 2 })
      .commit()
    await writer(fake)
      .transaction()
      .patch("piece-1", { unset: ["shipping.weightGrams"] })
      .commit()

    expect(fake.docs.get("counter")).toMatchObject({
      value: -2,
      events: ["first"],
    })
    expect(fake.docs.get("piece-1")?.shipping).not.toHaveProperty("weightGrams")
  })

  it("returns one document per id, in its final state", async () => {
    const fake = seed()

    const result = await writer(fake)
      .transaction()
      .createIfNotExists({ _id: "counter", _type: "orderCounter" })
      .patch("counter", (patch) => patch.inc({ value: 1 }))
      .commit({ returnDocuments: true })

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ _id: "counter", value: 1 })
  })

  it("returns ids when documents are not requested", async () => {
    const result = await writer(seed()).transaction().delete("piece-1").commit()

    expect(result).toMatchObject({ documentIds: ["piece-1"] })
  })

  it("changes _rev on every change", async () => {
    const fake = seed()
    const first = fake.docs.get("piece-1")?._rev
    const second = fake.docs.update("piece-1", { price: 26 })._rev
    const third = await writer(fake)
      .patch("piece-1")
      .set({ price: 27 })
      .commit()

    expect(new Set([first, second, third._rev]).size).toBe(3)
  })

  it("rejects a commit or fetch when its hook throws", async () => {
    const fake = seed()
    fake.beforeCommit = () => {
      throw new Error("commit failed")
    }
    fake.beforeFetch = () => {
      throw new Error("fetch failed")
    }

    await expect(writer(fake).delete("piece-1")).rejects.toThrow(
      "commit failed"
    )
    await expect(writer(fake).fetch(ALL_IDS)).rejects.toThrow("fetch failed")
    expect(fake.docs.get("piece-1")).toBeDefined()
  })

  it("throws on unsupported operations", async () => {
    const fake = seed()

    await expect(
      writer(fake).patch("piece-1").prepend("images", [{}]).commit()
    ).rejects.toThrow("does not support")
    expect(() => fake.client.withConfig({ perspective: "drafts" })).not.toThrow()
    await expect(
      fake.client.withConfig({ perspective: "drafts" }).fetch(ALL_IDS)
    ).rejects.toThrow("does not support")
  })
})

const PARAMS = {
  startedAt: new Date().toISOString(),
  productId: "piece-1",
  id: "piece-1",
  ids: ["piece-1"],
  slug: "copo-de-teste",
  categoryId: "category-1",
  number: "CM-1001",
  email: "cliente@example.test",
  orderId: "order.00000000-0000-4000-8000-000000000001",
  nsu: "txn-test",
}

describe("application queries", () => {
  it.each(Object.entries(queries))("evaluates %s", async (_, groq) => {
    const client = writer(seed())

    await expect(client.fetch(groq, PARAMS)).resolves.toBeDefined()
  })

  it("evaluates now, pt::text, lower and score against documents", async () => {
    const fake = createFakeSanity([
      productDoc({
        category: { _type: "reference", _ref: "category-1" },
        description: [
          { _type: "block", children: [{ _type: "span", text: "Barro" }] },
        ],
        reservedUntil: new Date(Date.now() + 60_000).toISOString(),
      }),
      productDoc({ _id: "piece-2" }),
      orderDoc(),
    ])
    const client = writer(fake)

    expect(
      await client.fetch(queries.PRODUCT_BY_SLUG_QUERY, PARAMS)
    ).toMatchObject({ plainDescription: "Barro", reserved: true })
    expect(
      await client.fetch(queries.RELATED_PRODUCTS_QUERY, {
        id: "none",
        categoryId: "category-1",
      })
    ).toMatchObject([{ _id: "piece-1" }, { _id: "piece-2" }])
    expect(
      await client.fetch(queries.ORDERS_BY_CUSTOMER_EMAIL_QUERY, {
        email: "CLIENTE@example.test",
      })
    ).toHaveLength(1)
  })
})
