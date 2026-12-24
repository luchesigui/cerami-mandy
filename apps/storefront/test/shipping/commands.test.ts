import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { expect, it } from "vitest"

// Run only the CLI entrypoints. Replace the app and all provider calls with
// local stand-ins that capture configuration at import time, like Sanity.
function run(script: string, ...args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "cerami-shipping-"))
  try {
    cpSync("scripts", join(cwd, "scripts"), { recursive: true })
    mkdirSync(join(cwd, "src/lib"), { recursive: true })
    cpSync("src/lib/br-documents.ts", join(cwd, "src/lib/br-documents.ts"))
    mkdirSync(join(cwd, "src/sanity"))
    writeFileSync(join(cwd, ".env.local"), "SANITY_API_WRITE_TOKEN=fixture")
    writeFileSync(
      join(cwd, "src/sanity/queries.ts"),
      'export const ORDER_BY_NUMBER_QUERY = "byNumber"',
    )
    writeFileSync(
      join(cwd, "src/sanity/write-client.ts"),
      `
      const ready = process.env.SANITY_API_WRITE_TOKEN === "fixture"
      export const writeClient = {
        fetch(query, params) {
          if (!ready) throw Error("Client initialized before .env.local")
          return { number: params.number, status: "pago" }
        }
      }
    `,
    )
    writeFileSync(
      join(cwd, "src/lib/orders.ts"),
      `
      import { writeClient } from "../sanity/write-client"
      export const hasFinishedLabel = () => false
      export const generateShipmentForOrder = order => ({ cartId: order.number })
      export function notifyOrderShipped(number, options) {
        writeClient.fetch("byNumber", { number })
        return { success: true, message: JSON.stringify({ number, ...options }) }
      }
    `,
    )
    const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx"))
    const result = spawnSync(
      process.execPath,
      [
        "--conditions",
        "react-server",
        "--import",
        loader.href,
        `scripts/${script}.ts`,
        ...args,
      ],
      { cwd, env: { NODE_ENV: "test", PATH: process.env.PATH }, encoding: "utf8" },
    )
    return {
      ...result,
      errorLine:
        result.stderr.split("\n").find((line) => line.includes("Error:")) ||
        result.stderr.split("\n")[0],
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

it("can notify with only an order number", () => {
  const result = run("send-order-shipped-email", "CM-0001")
  expect(result.status, result.errorLine).toBe(0)
  expect(result.stdout).toContain('{"number":"CM-0001","force":false}')
})

it("keeps the optional recipient and force flag separate from the order", () => {
  const result = run(
    "send-order-shipped-email",
    "--to",
    "test@example.com",
    "--force",
    "CM-0002",
  )
  expect(result.status, result.errorLine).toBe(0)
  expect(result.stdout).toContain(
    '{"number":"CM-0002","force":true,"toEmail":"test@example.com"}',
  )
})

it.each([
  ["CM-0001", "--to"],
  ["CM-0001", "--to", "--force"],
  ["CM-0001", "--to", "invalid"],
  ["CM-0001", "--too", "test@example.com"],
  ["CM-0001", "CM-0002"],
])("rejects malformed arguments (case %#) without sending", (...args) => {
  const result = run("send-order-shipped-email", ...args)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain("Usage:")
  expect(result.stdout).toBe("")
})

it("loads local settings before looking up a shipment", () => {
  const result = run("generate-order-shipment", "CM-0003")
  expect(result.status, result.errorLine).toBe(0)
  expect(result.stdout).toContain("Melhor Envio Cart ID: CM-0003")
})
