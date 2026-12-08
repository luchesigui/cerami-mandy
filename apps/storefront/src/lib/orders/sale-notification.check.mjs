import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")
const paidFlow = source.slice(
  source.indexOf("async function markOrderPaid"),
  source.indexOf("export async function generateShipmentForOrder")
)
const commit = paidFlow.indexOf("await tx.commit()")
const shipment = paidFlow.indexOf("generateShipmentForOrder(updatedOrder)")
const saleAlert = paidFlow.indexOf(
  "await sendStoreSaleNotificationEmail(updatedOrder)"
)
const saleFailureCatch = paidFlow.indexOf(
  "store sale notification email failed ("
)

assert(commit >= 0 && shipment > commit && saleAlert > shipment)
assert.match(paidFlow.slice(saleAlert - 40, saleAlert), /try\s*\{\s*if\s*\(!\(/)
assert(saleFailureCatch > saleAlert)
assert.match(paidFlow.slice(saleFailureCatch), /return updatedOrder/)

console.log("paid flow awaits the sale alert after commit and starts shipment first")
