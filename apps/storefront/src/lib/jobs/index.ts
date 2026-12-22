import "server-only"

import { runAfterPaymentJob } from "./after-payment"
import { cleanupExpired } from "./cleanup"
import { runExpiredOrdersJob } from "./expired-orders"
import { runPaymentsJob } from "./payments"

export type JobCounts = Record<string, number>

// Every job is safe to run twice, or at the same time as a customer.
export type Job = { name: string; run: () => Promise<JobCounts> }

export const JOBS: Job[] = [
  { name: "payments", run: runPaymentsJob },
  { name: "after-payment", run: runAfterPaymentJob },
  { name: "expired-orders", run: runExpiredOrdersJob },
  { name: "cleanup", run: cleanupExpired },
]

// No job starts after this, so that the route can still answer.
const START_DEADLINE_MS = 45_000

export async function runJobs(jobs: Job[] = JOBS) {
  const startBefore = Date.now() + START_DEADLINE_MS
  const results: Record<string, JobCounts | { error: true }> = {}
  let ok = true

  for (const job of jobs) {
    if (Date.now() >= startBefore) {
      results[job.name] = { skipped: 1 }
      continue
    }
    try {
      const counts = await job.run()
      results[job.name] = counts
      // A job that went on past a failure still has to show as failed.
      if (counts.failed) ok = false
    } catch (err) {
      console.error(`[jobs] ${job.name} failed (${(err as Error).name})`)
      results[job.name] = { error: true }
      ok = false
    }
  }

  return { ok, jobs: results }
}
