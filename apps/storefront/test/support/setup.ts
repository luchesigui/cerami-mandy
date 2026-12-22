import turbo from "../../../../turbo.json"

// A developer's shell must not leak into tests: each test stubs what it needs.
const serviceVariables = [
  ...turbo.globalEnv,
  ...turbo.globalPassThroughEnv,
  "FAIR_MODE_SECRET",
  "NEXT_PUBLIC_WHATSAPP_NUMBER",
  ...Object.keys(process.env).filter((key) =>
    key.startsWith("SHIPPING_SENDER_")
  ),
]
for (const key of serviceVariables) delete process.env[key]

// No test touches the network; see fake-fetch.ts to answer a request.
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : String(input)
  throw new Error(`Unexpected network request in a test: ${new URL(url).origin}`)
}
