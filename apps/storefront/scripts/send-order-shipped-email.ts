import "./load-env"

import { isValidEmail } from "../src/lib/br-documents"
import { notifyOrderShipped } from "../src/lib/orders"

async function main() {
  const args = process.argv.slice(2)
  const toIndex = args.indexOf("--to")
  const toEmail = toIndex === -1 ? undefined : args.splice(toIndex, 2)[1]?.trim()
  const force = args.includes("--force")
  const orders = args.filter((arg) => arg !== "--force")
  const [orderIdentifier] = orders

  // An invalid test recipient must never fall back to the customer's email.
  if (
    orders.length !== 1 ||
    !orderIdentifier ||
    orderIdentifier.startsWith("-") ||
    (toIndex !== -1 && !isValidEmail(toEmail ?? ""))
  ) {
    console.error(
      "Usage: npm run notify-shipped -- <orderNumber-or-id> [--force] [--to <email>]"
    )
    process.exit(1)
  }

  console.log(
    `Processing shipping notification for ${orderIdentifier}${
      force ? " (forced)" : ""
    }${toEmail ? ` (sending to: ${toEmail})` : ""}...`
  )

  const result = await notifyOrderShipped(orderIdentifier, { force, toEmail })

  if (!result.success) {
    console.error(`Error: ${result.message}`)
    process.exit(1)
  }

  console.log(`Success! ${result.message}`)
  if (result.order) {
    console.log("-----------------------------------------")
    console.log(`Order: ${result.order.number} (${result.order._id})`)
    console.log(
      `Customer: ${result.order.customer?.name} <${result.order.customer?.email}>`
    )
    console.log(`Tracking Code: ${result.order.trackingCode}`)
    console.log(`Sent At: ${result.order.shippedEmailSentAt}`)
    console.log("-----------------------------------------")
  }
}

main().catch((err) => {
  console.error("Fatal error:", err)
  process.exit(1)
})
