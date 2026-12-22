import fs from "node:fs"
import path from "node:path"

const envPath = path.resolve(process.cwd(), ".env.local")
const proc = process as unknown as { loadEnvFile?: (path?: string) => void }
if (fs.existsSync(envPath) && typeof proc.loadEnvFile === "function") {
  proc.loadEnvFile(envPath)
}

import { writeClient } from "../src/sanity/write-client"
import { ORDER_BY_ID_QUERY, ORDER_BY_NUMBER_QUERY } from "../src/sanity/queries"
import {
  generateShipmentForOrder,
  getOrder,
  hasFinishedLabel,
  type Order,
} from "../src/lib/orders"

async function main() {
  const arg = process.argv[2]
  if (!arg) {
    console.error("Usage: npx tsx scripts/generate-order-shipment.ts <orderNumber-or-id>")
    process.exit(1)
  }

  let order: Order | null = null
  if (arg.startsWith("order.")) {
    order = await writeClient.fetch(ORDER_BY_ID_QUERY, { id: arg })
  } else if (arg.startsWith("CM-")) {
    order = await writeClient.fetch(ORDER_BY_NUMBER_QUERY, { number: arg })
  } else {
    order = await writeClient.fetch(ORDER_BY_ID_QUERY, { id: `order.${arg}` })
  }

  if (!order) {
    console.error(`Order not found: ${arg}`)
    process.exit(1)
  }

  console.log(`Processing shipment for order ${order.number} (status: ${order.status})`)
  console.log(`Shipping service: ${order.shipping?.company} (${order.shipping?.name}) - ID ${order.shipping?.serviceId}`)

  if (order.status !== "pago") {
    console.error(`No label: the order status is "${order.status}", and only paid orders ("pago") get one.`)
    process.exit(1)
  }
  if (hasFinishedLabel(order)) {
    console.error("No label: this order already has one in Melhor Envio.")
    process.exit(1)
  }

  const result = await generateShipmentForOrder(order)
  if (!result) {
    const reason = (await getOrder(order._id))?.shipping?.labelError
    console.error(reason ?? "Failed to generate shipment. Check the logs above.")
    process.exit(1)
  }

  console.log("-----------------------------------------")
  console.log(`Shipment status in Melhor Envio: ${result.status}`)
  console.log(`Melhor Envio Cart ID: ${result.cartId}`)
  if (result.labelUrl) {
    console.log(`Label Print URL: ${result.labelUrl}`)
  }
  if (result.trackingCode) {
    console.log(`Tracking Code: ${result.trackingCode}`)
  }
  if (result.status === "pending") {
    console.log("Notice: The shipment is in your Melhor Envio cart. Open https://melhorenvio.com.br/painel/carrinho to pay and print.")
  }
  console.log("-----------------------------------------")
}

main().catch((err) => {
  console.error("Fatal error:", err)
  process.exit(1)
})
