import "server-only"

import type { Patch, Transaction } from "next-sanity"

import { ORDER_BY_ID_QUERY } from "@/sanity/queries"
import { writeClient } from "@/sanity/write-client"

import type { ORDER_BY_ID_QUERY_RESULT } from "../../../sanity.types"

export type Order = NonNullable<ORDER_BY_ID_QUERY_RESULT>

export function getOrder(orderId: string) {
  return writeClient.fetch(ORDER_BY_ID_QUERY, { id: orderId })
}

// A draft published after a checkout write would overwrite it, so drafts get the same patch.
export async function existingDrafts(ids: string[]) {
  if (!ids.length) return new Set<string>()
  const found = await writeClient.fetch<string[]>(`*[_id in $ids]._id`, {
    ids: ids.map((id) => `drafts.${id}`),
  })
  return new Set(found)
}

// Every write to an existing order document goes through here.
export function patchOrder(
  tx: Transaction,
  orderId: string,
  build: (patch: Patch) => Patch
) {
  return tx.patch(orderId, build)
}

const MAX_ROUNDS = 5

export class RevisionConflictError extends Error {
  name = "RevisionConflictError"
}

type SanityError = {
  statusCode?: unknown
  details?: { items?: { error?: { type?: unknown } }[] }
}

// Sanity answers 409 when a revision moved or a document to create already exists.
// A patched document that is gone is told by its type: the status is not documented.
export const isConflict = (err: unknown) => {
  const { statusCode, details } = (err ?? {}) as SanityError
  return (
    statusCode === 409 ||
    !!details?.items?.some(
      (item) => item.error?.type === "documentNotFoundError"
    )
  )
}

// Runs a read, decide and write step again while someone else wins the write.
// The step must read everything it decides on.
export async function retryOnConflict<T>(
  label: string,
  step: () => Promise<T>
): Promise<T> {
  for (let round = 1; ; round++) {
    try {
      return await step()
    } catch (err) {
      if (!isConflict(err)) throw err
      if (round >= MAX_ROUNDS) {
        throw new RevisionConflictError(
          `${label}: still in conflict after ${MAX_ROUNDS} rounds`,
          { cause: err }
        )
      }
      // About 50, 100, 200 and 400 ms: a query can lag a moment behind a write.
      const wait = 50 * 2 ** (round - 1) * (0.75 + Math.random() / 2)
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}
