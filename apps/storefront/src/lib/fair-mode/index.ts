import "server-only"

import crypto from "node:crypto"

import {
  FAIR_INTEREST_EXISTS_QUERY,
  FAIR_INTERESTS_QUERY,
  FAIR_PRODUCT_QUERY,
  FAIR_PRODUCTS_QUERY,
  FAIR_STOCK_QUERY,
} from "@/sanity/queries"
import { writeClient } from "@/sanity/write-client"
import { serverClient } from "@/sanity/server-client"
import { sendFairPieceAvailableEmail } from "@lib/email"
import { getSiteUrl } from "@lib/util/deploy-env"

import type { FairMode } from "../../../sanity.types"

export const normalizeInterestEmail = (email: string) =>
  email.trim().toLowerCase()

// Read the singleton directly so a switch does not wait for the query index.
async function readMode() {
  const mode = await serverClient.getDocument<FairMode>("fairMode")
  if (mode && (mode._type !== "fairMode" || typeof mode.active !== "boolean")) {
    throw new Error("Invalid fair state")
  }
  return mode
}

export const getFairMode = async () => (await readMode())?.active === true

// Online checkout holds at most one unit, even for multi-unit blind boxes.
const fairStock = (piece: {
  inventory: number | null
  reserved: boolean | null
}) => Math.max(0, (piece.inventory ?? 0) - (piece.reserved ? 1 : 0))

export async function getFairStatus() {
  const [mode, pieces] = await Promise.all([
    readMode(),
    writeClient.fetch(FAIR_PRODUCTS_QUERY),
  ])
  const products = pieces.map((piece) => ({
    ...piece,
    fairStock: fairStock(piece),
  }))
  return {
    active: mode?.active === true,
    fairId: mode?.active ? mode._rev : null,
    products,
    reservations: products.filter((p) => p.reserved),
  }
}

export async function startFairMode() {
  const mode = await readMode()
  // Retrying activation must preserve the start time for online payment checks.
  if (!mode?.active) {
    const fields = { active: true, startedAt: new Date().toISOString() }
    if (mode) {
      await writeClient
        .patch("fairMode")
        .ifRevisionId(mode._rev)
        .set(fields)
        .unset(["endedAt"])
        .commit()
    } else {
      await writeClient.create({
        _id: "fairMode",
        _type: "fairMode",
        ...fields,
      })
    }
  }
  const { active, fairId, reservations } = await getFairStatus()
  return { active, fairId, reservations }
}

type Sale = { productId: string; quantity: number }
type CloseInput = {
  fairId?: unknown
  soldProductIds?: unknown
  soldItems?: unknown
}

const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id)

export function parseSales({
  soldProductIds,
  soldItems,
  fairId,
}: CloseInput): Sale[] | null {
  if (fairId !== undefined && (typeof fairId !== "string" || !fairId))
    return null
  if (soldProductIds !== undefined) {
    if (
      soldItems !== undefined ||
      !Array.isArray(soldProductIds) ||
      !soldProductIds.every(validId)
    ) {
      return null
    }
    return Array.from(new Set(soldProductIds), (productId) => ({
      productId,
      quantity: 1,
    }))
  }
  if (soldItems === undefined) return []
  if (!fairId || !Array.isArray(soldItems)) return null
  const seen = new Set<string>()
  for (const item of soldItems) {
    if (
      !validId(item?.productId) ||
      seen.has(item.productId) ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1
    )
      return null
    seen.add(item.productId)
  }
  return soldItems
}

export async function endFairMode(sales: Sale[], fairId?: string) {
  const mode = await readMode()
  if (!mode || (mode.active && fairId !== undefined && mode._rev !== fairId)) {
    return { error: "Consulte a feirinha atual antes de encerrar." }
  }
  let soldMarked = 0
  // A repeated close may retry notifications, never a second stock change.
  if (mode.active) {
    const ids = sales.flatMap(({ productId }) => [
      productId,
      `drafts.${productId}`,
    ])
    const stock = ids.length
      ? await writeClient.fetch(FAIR_STOCK_QUERY, {
          ids,
          startedAt: mode.startedAt ?? mode._createdAt,
        })
      : []
    const pieces = new Map(stock.map((p) => [p._id, p]))
    const now = new Date().toISOString()
    const tx = writeClient.transaction()
    const conflicts = []
    for (const { productId, quantity } of sales) {
      const piece = pieces.get(productId)
      const available = piece ? fairStock(piece) : 0
      if (!piece || quantity > available) {
        conflicts.push({
          productId,
          quantity,
          fairStock: available,
          orderNumbers: piece?.orderNumbers ?? [],
        })
        continue
      }
      const draft = pieces.get(`drafts.${productId}`)
      // Use the published count and hold even when a Studio draft is stale.
      for (const doc of draft ? [piece, draft] : [piece]) {
        tx.patch(doc._id, (p) => {
          const next = p.ifRevisionId(doc._rev).set({
            inventory: (piece.inventory ?? 0) - quantity,
            soldAt: now,
          })
          return piece.reserved
            ? next.set({
                reservedUntil: piece.reservedUntil,
                reservedBy: piece.reservedBy,
              })
            : next.unset(["reservedUntil", "reservedBy"])
        })
      }
      soldMarked += quantity
    }
    if (conflicts.length) {
      return {
        error: "Confira as vendas e reservas. A feirinha continua ativa.",
        conflicts,
      }
    }
    await tx
      .patch("fairMode", (p) =>
        p.ifRevisionId(mode._rev).set({ active: false, endedAt: now })
      )
      .commit()
  }

  const result = mode.active
    ? { soldMarked }
    : { soldMarked, alreadyClosed: true }
  try {
    return { ...result, ...(await notifyInterests()) }
  } catch {
    console.error("[fair-mode] failed to load interests after closing")
    return { ...result, notificationsFailed: true }
  }
}

async function notifyInterests() {
  const interests = await writeClient.fetch(FAIR_INTERESTS_QUERY)
  let emailed = 0,
    failed = 0,
    skipped = 0,
    pending = 0
  for (const { _id, product, email } of interests) {
    try {
      if (product?.inventory === 0) {
        await writeClient.patch(_id).set({ outcome: "sold" }).commit()
        skipped++
      } else if (!product?.available) {
        // A reservation can expire. A later close retries the same interest.
        pending++
      } else if (!email || !product.title || !product.slug) {
        failed++
      } else if (
        await sendFairPieceAvailableEmail(
          email,
          { id: product._id, title: product.title, slug: product.slug },
          getSiteUrl(),
          `fair/${_id}`
        )
      ) {
        await writeClient
          .patch(_id)
          .set({ notifiedAt: new Date().toISOString(), outcome: "notified" })
          .commit()
        emailed++
      } else failed++
    } catch {
      console.error("[fair-mode] failed to process an interest")
      failed++
    }
  }
  return { emailed, failed, skipped, ...(pending ? { pending } : {}) }
}

export async function createFairInterest(productId: string, email: string) {
  const product = await serverClient.fetch(FAIR_PRODUCT_QUERY, {
    id: productId,
  })
  if (!product) return "missing" as const
  if (!product.available) return "unavailable" as const
  if (!(await getFairMode())) return "closed" as const
  const normalized = normalizeInterestEmail(email)
  const exists = await writeClient.fetch(FAIR_INTEREST_EXISTS_QUERY, {
    email: normalized,
    productId,
  })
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
