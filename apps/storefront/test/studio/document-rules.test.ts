import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"

type Rules = {
  creatableTemplates: <T extends { schemaType: string }>(templates: T[]) => T[]
  allowedActions: <T extends { action?: string }>(
    actions: T[],
    context: { schemaType: string }
  ) => T[]
}

// A path TypeScript does not follow: the type check and build of this app must
// pass without the Studio folder.
const RULES: string = "../../../../studio-cerami-mandy/documentRules.ts"

let creatableTemplates: Rules["creatableTemplates"]
let allowedActions: Rules["allowedActions"]

beforeAll(async () => {
  const path = fileURLToPath(new URL(RULES, import.meta.url))
  const rules: Rules = await import(/* @vite-ignore */ path)
  creatableTemplates = rules.creatableTemplates
  allowedActions = rules.allowedActions
})

const PRIVATE = [
  "order",
  "paymentEvent",
  "customer",
  "authOtp",
  "fairInterest",
  "fairMode",
]
const ACTIONS = ["publish", "duplicate", "delete", "discardChanges"].map(
  (action) => ({ action })
)

describe("Studio document rules", () => {
  it("offers creation only for the catalogue", () => {
    const templates = ["product", "category", ...PRIVATE].map((schemaType) => ({
      schemaType,
    }))

    expect(creatableTemplates(templates).map((t) => t.schemaType)).toEqual([
      "product",
      "category",
    ])
  })

  it("displays the fair switch as read-only", async () => {
    const schema: string =
      "../../../../studio-cerami-mandy/schemaTypes/fairMode.ts"
    const path = fileURLToPath(new URL(schema, import.meta.url))
    const { fairMode } = await import(/* @vite-ignore */ path)
    expect(fairMode.fields).toContainEqual(
      expect.objectContaining({ name: "active", readOnly: true })
    )
  })

  it("keeps an old fair draft or a deletion from overriding the store", () => {
    expect(
      allowedActions([...ACTIONS, { action: "unpublish" }], {
        schemaType: "fairMode",
      })
    ).toEqual([])
  })

  it.each(PRIVATE.filter((type) => type !== "fairMode"))(
    "removes only duplicate from %s",
    (schemaType) => {
      expect(
        allowedActions(ACTIONS, { schemaType }).map((a) => a.action)
      ).toEqual(["publish", "delete", "discardChanges"])
    }
  )

  it.each(["product", "category"])("keeps every action of %s", (schemaType) => {
    expect(allowedActions(ACTIONS, { schemaType })).toEqual(ACTIONS)
  })
})
