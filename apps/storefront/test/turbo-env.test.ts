import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"

import { packageManager } from "../../../package.json"

it("passes fair, shipping and WhatsApp settings through a strict Turbo build", () => {
  const settings = [
    "FAIR_MODE_SECRET",
    "NEXT_PUBLIC_WHATSAPP_NUMBER",
    ...(readFileSync(".env.template", "utf8").match(
      /^SHIPPING_SENDER_\w+(?==)/gm,
    ) ?? []),
  ]
  expect(settings).toContain("SHIPPING_SENDER_NAME")
  const cwd = mkdtempSync(join(tmpdir(), "cerami-build-"))
  try {
    copyFileSync("../../turbo.json", join(cwd, "turbo.json"))
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        name: "build-check",
        packageManager,
        scripts: { build: "node probe.cjs" },
      }),
    )
    writeFileSync(
      join(cwd, "probe.cjs"),
      `
      const keys = Object.keys(process.env).filter(k => process.env[k] === "dummy-value")
      require("node:fs").writeFileSync("observed.json", JSON.stringify(keys.sort()))
    `,
    )
    execFileSync(
      process.execPath,
      [
        createRequire(import.meta.url).resolve("turbo"),
        "run",
        "build",
        "--env-mode=strict",
        "--no-update-notifier",
      ],
      {
        cwd,
        stdio: "pipe",
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          HOME: cwd,
          TURBO_TELEMETRY_DISABLED: "1",
          npm_config_offline: "true",
          UNRELATED_SETTING: "dummy-value",
          ...Object.fromEntries(settings.map((key) => [key, "dummy-value"])),
        },
      },
    )
    expect(
      JSON.parse(readFileSync(join(cwd, "observed.json"), "utf8")),
    ).toEqual(settings.sort())
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
