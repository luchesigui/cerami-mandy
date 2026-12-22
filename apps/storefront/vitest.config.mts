import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const path = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url))

export default defineConfig({
  // Tests set their own variables; .env files are never read.
  envDir: false,
  // tsconfig keeps JSX for Next to compile, so tests need their own transform.
  esbuild: { jsx: "automatic" },
  resolve: {
    // Mirrors the paths in tsconfig.json.
    alias: [
      { find: /^@lib\//, replacement: path("./src/lib/") },
      { find: /^@modules\//, replacement: path("./src/modules/") },
      { find: /^@\//, replacement: path("./src/") },
      { find: /^server-only$/, replacement: path("./test/support/empty.ts") },
    ],
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    setupFiles: ["./test/support/setup.ts"],
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
})
