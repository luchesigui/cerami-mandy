import "server-only"

import { OTP_WINDOW_MS } from "@lib/auth/otp"
import { isConflict } from "@lib/orders/store"
import { writeClient } from "@/sanity/write-client"

const COUNTER_BATCH = 500
const MAX_COUNTER_BATCHES = 10
// No counter batch starts after this long.
const COUNTER_TIME_MS = 10 * 1000
// Each login record is its own transaction, so fewer fit in one run.
const MAX_LOGIN_CODES = 100
// Spares a counter that a slow request may still be writing.
const COUNTER_GRACE_MS = 60 * 60 * 1000

// A record stays while its code is valid or its attempts still count.
const EXPIRED_LOGIN_CODES = `*[_type == "authOtp"
  && (!defined(expiresAt) || expiresAt < $now)
  && (!defined(coalesce(windowStartedAt, createdAt))
    || coalesce(windowStartedAt, createdAt) < $windowCutoff)
][0...${MAX_LOGIN_CODES}]{ _id, _rev }`

// Paged by id: the index may still list what the previous batch deleted.
const EXPIRED_COUNTERS = `*[_type == "rateLimit" && _id > $last && expiresAt < $cutoff]
  | order(_id) [0...${COUNTER_BATCH}]._id`

// Removed only if nothing changed it since it was read.
async function removeUnchanged(id: string, rev: string) {
  try {
    await writeClient
      .transaction()
      .patch(id, (patch) => patch.ifRevisionId(rev).unset(["codeHash"]))
      .delete(id)
      .commit()
    return true
  } catch (err) {
    // In use again, or already removed by another run.
    if (isConflict(err)) return false
    throw err
  }
}

async function removeCounters(cutoff: string) {
  const deadline = Date.now() + COUNTER_TIME_MS
  let removed = 0
  let last = ""
  for (let batch = 0; batch < MAX_COUNTER_BATCHES; batch++) {
    if (Date.now() >= deadline) break
    const ids = await writeClient.fetch<string[]>(EXPIRED_COUNTERS, {
      cutoff,
      last,
    })
    if (ids.length) {
      const tx = writeClient.transaction()
      ids.forEach((id) => tx.delete(id))
      await tx.commit({ visibility: "async" })
      removed += ids.length
      last = ids[ids.length - 1]
    }
    if (ids.length < COUNTER_BATCH) break
  }
  return removed
}

export async function cleanupExpired() {
  const now = Date.now()

  const codes = await writeClient.fetch<{ _id: string; _rev: string }[]>(
    EXPIRED_LOGIN_CODES,
    {
      now: new Date(now).toISOString(),
      windowCutoff: new Date(now - OTP_WINDOW_MS).toISOString(),
    }
  )
  let loginCodes = 0
  for (const { _id, _rev } of codes) {
    if (await removeUnchanged(_id, _rev)) loginCodes++
  }

  const rateLimits = await removeCounters(
    new Date(now - COUNTER_GRACE_MS).toISOString()
  )

  return { loginCodes, rateLimits }
}
