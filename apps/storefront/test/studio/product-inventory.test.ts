import { fileURLToPath } from "node:url"
import { expect, it, vi } from "vitest"

// Storefront CI has the Studio sources but does not install its dependencies.
const schemaPath: string =
  "../../../../studio-cerami-mandy/schemaTypes/productInventory.ts"

it("starts new pieces at one unit and requires whole, nonnegative stock without a one-unit cap", async () => {
  const path = fileURLToPath(new URL(schemaPath, import.meta.url))
  const { productInventory: inventory } = await import(/* @vite-ignore */ path)
  expect(inventory.initialValue).toBe(1)

  const rule = {
    required: vi.fn().mockReturnThis(),
    min: vi.fn().mockReturnThis(),
    integer: vi.fn().mockReturnThis(),
    max: vi.fn().mockReturnThis(),
  }
  expect(inventory.validation(rule)).toBe(rule)
  expect(rule.required).toHaveBeenCalled()
  expect(rule.min).toHaveBeenCalledWith(0)
  expect(rule.integer).toHaveBeenCalled()
  expect(rule.max).not.toHaveBeenCalled()
})
