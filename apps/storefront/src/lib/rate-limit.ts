import "server-only"

import crypto from "node:crypto"
import { NextResponse } from "next/server"

import { writeClient } from "@/sanity/write-client"

export type RateLimitOptions = {
  windowMs: number
  max: number
  // For busy routes: the shared count starts only after this many requests on
  // one instance.
  sharedAfter?: number
}

// The count shared by all instances. Redis or a firewall can take its place.
export type RateLimitStore = {
  // Adds to the counter `id` and returns its new value, in one atomic step.
  add(id: string, amount: number, expiresAt: Date): Promise<number>
}

const sanityStore: RateLimitStore = {
  async add(id, amount, expiresAt) {
    const documents = await writeClient
      .transaction()
      .createIfNotExists({
        _id: id,
        _type: "rateLimit",
        count: 0,
        expiresAt: expiresAt.toISOString(),
      })
      .patch(id, (patch) => patch.inc({ count: amount }))
      .commit({ returnDocuments: true, visibility: "async" })
    const count: unknown = documents.find((doc) => doc._id === id)?.count
    if (typeof count !== "number") throw new Error("Count not returned")
    return count
  },
}

const store: RateLimitStore = sanityStore

const STORE_TIMEOUT_MS = 1500
const LOG_EVERY_MS = 60 * 1000
const MAX_KEYS = 10_000

const hits = new Map<string, { count: number; expiresAt: number }>()
let lastLoggedAt = -Infinity

// Windows are aligned to the clock, so every instance agrees on when one ends.
const windowEnd = (windowMs: number, now: number) =>
  (Math.floor(now / windowMs) + 1) * windowMs

function cleanUp(now: number) {
  if (hits.size < MAX_KEYS) return
  hits.forEach((entry, key) => {
    if (entry.expiresAt <= now) hits.delete(key)
  })
  // Still full: forget the oldest, the shared count still holds them.
  for (const key of Array.from(hits.keys())) {
    if (hits.size < MAX_KEYS * 0.9) break
    hits.delete(key)
  }
}

async function addShared(id: string, amount: number, expiresAt: Date) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      store.add(id, amount, expiresAt),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Timed out")),
          STORE_TIMEOUT_MS
        )
      }),
    ])
  } catch (err) {
    if (Date.now() - lastLoggedAt >= LOG_EVERY_MS) {
      lastLoggedAt = Date.now()
      // Only the name: the error of a write can carry the request.
      console.error(
        `[rate-limit] shared count unavailable (${
          err instanceof Error ? err.name : "unknown error"
        })`
      )
    }
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function isRateLimited(
  key: string,
  { windowMs, max, sharedAfter = 0 }: RateLimitOptions
): Promise<boolean> {
  const now = Date.now()
  const end = windowEnd(windowMs, now)
  // The key may hold an email or an address: only its hash leaves this function.
  const hash = crypto
    .createHash("sha256")
    .update(`${key}:${windowMs}:${Math.floor(now / windowMs)}`)
    .digest("hex")

  cleanUp(now)
  const entry = hits.get(hash) ?? { count: 0, expiresAt: end }
  hits.set(hash, entry)
  if (entry.count >= max) return true
  const count = ++entry.count
  if (count <= sharedAfter) return false

  // The first shared write also brings in what this instance let through.
  const amount = count === sharedAfter + 1 ? count : 1
  const total = await addShared(`rateLimit.${hash}`, amount, new Date(end))
  if (total === null || total <= max) return false
  entry.count = max
  return true
}

type Rule = [key: string, options: RateLimitOptions]

// Counts the rules in order and stops at the first one over its limit, so a
// blocked IP does not use up the attempts of an email address.
export async function rateLimitResponse(...rules: Rule[]) {
  for (const [key, options] of rules) {
    if (!(await isRateLimited(key, options))) continue
    const now = Date.now()
    const wait = Math.ceil((windowEnd(options.windowMs, now) - now) / 1000)
    return NextResponse.json(
      {
        error:
          "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente.",
      },
      { status: 429, headers: { "Retry-After": String(wait) } }
    )
  }
  return null
}
