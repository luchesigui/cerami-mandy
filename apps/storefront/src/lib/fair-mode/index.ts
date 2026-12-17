import "server-only"

import crypto from "node:crypto"

import { FAIR_MODE_QUERY } from "@/sanity/queries"
import { writeClient } from "@/sanity/write-client"
import { serverClient } from "@/sanity/server-client"
import { sendFairPieceAvailableEmail } from "@lib/email"
import { getSiteUrl } from "@lib/util/deploy-env"

export const normalizeInterestEmail = (email: string) =>
  email.trim().toLowerCase()
export const buildFairBagUrl = (id: string) =>
  `/sacola?adicionar=${encodeURIComponent(id)}`
export const isFairProductAvailable = (product: {
  status?: string
  inventory?: number
  reserved?: boolean
}) =>
  product.status === "active" &&
  (product.inventory ?? 0) > 0 &&
  !product.reserved

export async function getFairMode() {
  const client = serverClient.withConfig({ useCdn: false })
  return (
    (await client.fetch<{ active?: boolean } | null>(FAIR_MODE_QUERY))
      ?.active === true
  )
}

export async function getFairStatus() {
  const [active, products] = await Promise.all([
    getFairMode(),
    serverClient.fetch<
      {
        _id: string
        title: string
        slug: string
        price: number
        inventory: number
        status: string
        reserved: boolean
      }[]
    >(
      `*[_type == "product" && defined(slug.current) && status == "active"]{_id,title,"slug":slug.current,price,inventory,status,"reserved":defined(reservedUntil) && dateTime(reservedUntil) > dateTime(now())}`,
    ),
  ])
  return {
    active,
    products: products.map((p) => ({
      id: p._id,
      title: p.title,
      slug: p.slug,
      price: p.price,
      inventory: p.inventory,
      available: isFairProductAvailable(p),
      reserved: p.reserved,
    })),
  }
}

export async function setFairMode(active: boolean) {
  const now = new Date().toISOString()
  await writeClient.createIfNotExists({
    _id: "fairMode",
    _type: "fairMode",
    active: false,
  })
  await writeClient
    .patch("fairMode")
    .set({ active, ...(active ? { startedAt: now } : { endedAt: now }) })
    .commit()
}

export async function endFairMode(soldProductIds: string[] = []) {
  const requested = Array.from(new Set(soldProductIds))
  const known = requested.length
    ? await writeClient.fetch<string[]>(
        `*[_type == "product" && _id in $ids]._id`,
        { ids: requested },
      )
    : []
  const ids = requested.filter((id) => known.includes(id))
  const drafts = ids.length
    ? await writeClient.fetch<string[]>(`*[_id in $ids]._id`, {
        ids: ids.map((id) => `drafts.${id}`),
      })
    : []
  const now = new Date().toISOString()
  const tx = writeClient.transaction()
  for (const id of ids) {
    tx.patch(id, (p) =>
      p
        .set({ inventory: 0, soldAt: now })
        .unset(["reservedUntil", "reservedBy"]),
    )
    if (drafts.includes(`drafts.${id}`))
      tx.patch(`drafts.${id}`, (p) =>
        p
          .set({ inventory: 0, soldAt: now })
          .unset(["reservedUntil", "reservedBy"]),
      )
  }
  await tx.commit()
  await setFairMode(false)
  const interests = await writeClient.fetch<
    {
      _id: string
      email: string
      productId: string
      title: string
      slug: string
      status: string
      inventory: number
      reserved: boolean
    }[]
  >(
    `*[_type == "fairInterest" && !defined(notifiedAt) && !defined(outcome)]{_id,email,"productId":product._ref,"title":product->title,"slug":product->slug.current,"status":product->status,"inventory":product->inventory,"reserved":defined(product->reservedUntil) && dateTime(product->reservedUntil) > dateTime(now())}`,
  )
  let emailed = 0,
    failed = 0,
    skipped = 0
  for (const interest of interests) {
    if (!isFairProductAvailable(interest)) {
      await writeClient.patch(interest._id).set({ outcome: "sold" }).commit()
      skipped++
      continue
    }
    try {
      const sent = await sendFairPieceAvailableEmail(
        interest.email,
        { id: interest.productId, title: interest.title, slug: interest.slug },
        getSiteUrl(),
      )
      if (sent) {
        await writeClient
          .patch(interest._id)
          .set({ notifiedAt: new Date().toISOString(), outcome: "notified" })
          .commit()
        emailed++
      } else failed++
    } catch {
      failed++
    }
  }
  return { soldMarked: ids.length, emailed, failed, skipped }
}

export async function createFairInterest(productId: string, email: string) {
  const product = await serverClient.fetch<{
    _id: string
    status: string
    inventory: number
    reserved: boolean
  } | null>(
    `*[_type == "product" && _id == $id][0]{_id,status,inventory,"reserved":defined(reservedUntil) && dateTime(reservedUntil) > dateTime(now())}`,
    { id: productId },
  )
  if (!product) return "missing" as const
  if (!isFairProductAvailable(product)) return "unavailable" as const
  const normalized = normalizeInterestEmail(email)
  const exists = await writeClient.fetch<boolean>(
    `count(*[_type == "fairInterest" && lower(email) == $email && product._ref == $productId && !defined(notifiedAt) && !defined(outcome)]) > 0`,
    { email: normalized, productId },
  )
  if (exists) return "duplicate" as const
  await writeClient.create({
    _id: `fair-interest.${crypto.randomUUID()}`,
    _type: "fairInterest",
    product: { _type: "reference", _ref: productId },
    email: normalized,
    createdAt: new Date().toISOString(),
  })
  return "created" as const
}
