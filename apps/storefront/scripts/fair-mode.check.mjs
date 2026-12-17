import assert from "node:assert/strict"

const normalizeInterestEmail = (email) => email.trim().toLowerCase()
const buildFairBagUrl = (id) => `/sacola?adicionar=${encodeURIComponent(id)}`
const isFairProductAvailable = (product) =>
  product.status === "active" &&
  (product.inventory ?? 0) > 0 &&
  !product.reserved

assert.equal(
  normalizeInterestEmail("  Test+Shop@Example.COM "),
  "test+shop@example.com",
)
assert.equal(buildFairBagUrl("product.a b"), "/sacola?adicionar=product.a%20b")
assert.equal(
  isFairProductAvailable({ status: "active", inventory: 1, reserved: false }),
  true,
)
assert.equal(
  isFairProductAvailable({ status: "active", inventory: 1, reserved: true }),
  false,
)
assert.equal(
  isFairProductAvailable({ status: "draft", inventory: 1, reserved: false }),
  false,
)
assert.equal(
  isFairProductAvailable({ status: "active", inventory: 0, reserved: false }),
  false,
)
console.log("fair-mode helpers: 6 assertions passed")
