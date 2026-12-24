import { existsSync } from "node:fs"

// Import this before the storefront modules: Sanity reads its token at startup.
if (
  existsSync(".env.local") &&
  "loadEnvFile" in process &&
  typeof process.loadEnvFile === "function"
) {
  process.loadEnvFile(".env.local")
}
