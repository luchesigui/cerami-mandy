import {
  ClientError,
  Patch,
  Transaction,
  type Mutation,
  type SanityClient,
} from "@sanity/client"
import { evaluate, parse } from "groq-js"

// In-memory stand-in for the client in src/sanity/client.ts. Queries run through
// groq-js. Not modelled: reference integrity, releases, listeners and assets.

export type FakeDocInput = {
  _id: string
  _type: string
  [key: string]: unknown
}

export type FakeDoc = FakeDocInput & {
  _rev: string
  _createdAt: string
  _updatedAt: string
}

export type ViewConfig = {
  token?: string
  perspective?: string
  useCdn?: boolean
  apiVersion?: string
}

export type MutateOptions = {
  returnDocuments?: boolean
  returnFirst?: boolean
  visibility?: "sync" | "async" | "deferred"
  transactionId?: string
}

export type FetchOptions = {
  cache?: RequestCache
  next?: { revalidate?: number | false; tags?: string[] }
  tag?: string
}

type MutationResult = {
  id: string
  operation: "create" | "update" | "delete" | "none"
  document: FakeDoc
}

type ItemError = {
  type: string
  description: string
  id: string
  expectedRevisionID?: string
  currentRevisionID?: string
}

type Store = Map<string, FakeDoc>

export type FakeClient = {
  config(): ViewConfig
  withConfig(config: ViewConfig): FakeClient
  fetch<R = unknown>(
    query: string,
    params?: Record<string, unknown>,
    options?: FetchOptions
  ): Promise<R>
  getDocument(id: string): Promise<FakeDoc | undefined>
  create<T extends { _type: string }>(
    doc: T,
    options?: MutateOptions
  ): Promise<FakeDoc>
  createIfNotExists<T extends FakeDocInput>(
    doc: T,
    options?: MutateOptions
  ): Promise<FakeDoc>
  createOrReplace<T extends FakeDocInput>(
    doc: T,
    options?: MutateOptions
  ): Promise<FakeDoc>
  delete(
    id: string,
    options?: MutateOptions
  ): Promise<{ transactionId: string; documentIds: string[] }>
  patch(id: string): Patch
  transaction(): Transaction
  mutate(
    mutations: Mutation | Mutation[],
    options?: MutateOptions
  ): Promise<unknown>
}

// Documents cross the wire as JSON: copies only, and undefined is dropped.
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

// Yields so that concurrent callers really interleave. A microtask keeps working
// under fake timers.
const yieldToOthers = () => Promise.resolve()

function httpError(statusCode: number, method: string, body: object) {
  return new ClientError({
    statusCode,
    statusMessage: null,
    body,
    headers: {},
    method,
    url: "https://fake.sanity.test",
  })
}

function mutationError(index: number, item: ItemError) {
  // Content Lake answers 409 for revision, duplicate and missing-document errors.
  return httpError(409, "POST", {
    error: {
      type: "mutationError",
      description: "The mutation(s) failed",
      items: [{ index, error: item }],
    },
  })
}

const unsupported = (what: string) =>
  new Error(`fake-sanity does not support ${what}`)

type Target = Record<string, unknown>

// Walks a dotted path to the object holding its last key.
function locate(doc: Target, path: string, createParents: boolean) {
  if (path.includes("[")) throw unsupported(`array paths ("${path}")`)
  const keys = path.split(".")
  const key = keys.pop() as string
  let target = doc
  for (const part of keys) {
    const next = target[part]
    if (next && typeof next === "object") {
      target = next as Target
    } else if (createParents) {
      target = target[part] = {} as Target
    } else {
      return null
    }
  }
  return { target, key }
}

type PatchMutation = Extract<Mutation, { patch: unknown }>["patch"]

const PATCH_KEYS = [
  "id",
  "ifRevisionID",
  "set",
  "setIfMissing",
  "unset",
  "inc",
  "dec",
  "insert",
]

function applyPatch(doc: FakeDoc, patch: PatchMutation) {
  const unknown = Object.keys(patch).find((key) => !PATCH_KEYS.includes(key))
  if (unknown) throw unsupported(`the "${unknown}" patch operation`)

  for (const [path, value] of Object.entries(patch.set ?? {})) {
    const found = locate(doc, path, true)
    if (found) found.target[found.key] = copy(value)
  }
  for (const [path, value] of Object.entries(patch.setIfMissing ?? {})) {
    const found = locate(doc, path, true)
    if (found) found.target[found.key] ??= copy(value)
  }
  const unset = "unset" in patch ? (patch.unset as string[]) : []
  for (const path of unset) {
    const found = locate(doc, path, false)
    if (found) delete found.target[found.key]
  }
  for (const [operation, sign] of [
    ["inc", 1],
    ["dec", -1],
  ] as const) {
    for (const [path, amount] of Object.entries(patch[operation] ?? {})) {
      const found = locate(doc, path, false)
      const current = found?.target[found.key]
      if (!found || typeof current !== "number") {
        throw unsupported(`${operation} on "${path}", which is not a number`)
      }
      found.target[found.key] = current + sign * (amount as number)
    }
  }
  if ("insert" in patch && patch.insert) {
    const insert = patch.insert as { after?: string; items: unknown[] }
    const path = insert.after?.match(/^(.+)\[-1\]$/)?.[1]
    if (!path) throw unsupported("insert operations other than append")
    const found = locate(doc, path, false)
    const current = found?.target[found.key]
    if (!found || !Array.isArray(current)) {
      throw unsupported(
        `append to "${path}", which is not an array (use setIfMissing first)`
      )
    }
    found.target[found.key] = [...current, ...copy(insert.items)]
  }
}

export function createFakeSanity(initialDocs: FakeDocInput[] = []) {
  let store: Store = new Map()
  let revision = 0
  let generatedIds = 0
  const nextRevision = () => `rev-${++revision}`

  const stamp = (
    doc: FakeDocInput,
    rev: string,
    createdAt?: unknown
  ): FakeDoc => {
    const now = new Date().toISOString()
    return {
      ...copy(doc),
      _rev: rev,
      _createdAt: typeof createdAt === "string" ? createdAt : now,
      _updatedAt: now,
    }
  }

  // Direct access for tests: no visibility rules, hooks or yielding.
  const docs = {
    get(id: string) {
      const doc = store.get(id)
      return doc && copy(doc)
    },
    all(type?: string) {
      return copy(
        Array.from(store.values()).filter((d) => !type || d._type === type)
      )
    },
    set(doc: FakeDocInput) {
      const stored = stamp(doc, nextRevision(), doc._createdAt)
      store.set(doc._id, stored)
      return copy(stored)
    },
    update(id: string, changes: Record<string, unknown>) {
      const doc = store.get(id)
      if (!doc) throw new Error(`No document "${id}" to update`)
      return docs.set({ ...doc, ...changes })
    },
    delete(id: string) {
      store.delete(id)
    },
  }
  initialDocs.forEach((doc) => docs.set(doc))

  const hooks: {
    // Runs before the operation reads or applies; throwing makes it reject.
    beforeCommit?: (mutations: Mutation[]) => unknown
    beforeFetch?: (query: string, params: Record<string, unknown>) => unknown
  } = {}

  function visibleDocs({ token, perspective = "published" }: ViewConfig) {
    if (perspective !== "published" && perspective !== "raw") {
      throw unsupported(`the "${perspective}" perspective`)
    }
    return Array.from(store.values())
      .filter((doc) => {
        // Ids with a dot (orders, customers, drafts) are private.
        if (!token && doc._id.includes(".")) return false
        return perspective === "raw" || !/^(drafts|versions)\./.test(doc._id)
      })
      .sort((a, b) => (a._id < b._id ? -1 : 1))
  }

  // Applies one mutation to a working copy of the store.
  function apply(
    draft: Store,
    mutation: Mutation,
    index: number,
    rev: string
  ): MutationResult {
    if ("create" in mutation) {
      const input = mutation.create as { _id?: string; _type: string }
      const id = input._id ?? `generated-${++generatedIds}`
      if (draft.has(id)) {
        throw mutationError(index, {
          type: "documentAlreadyExistsError",
          description: `Document by ID "${id}" already exists`,
          id,
        })
      }
      const document = stamp({ ...input, _id: id }, rev)
      draft.set(id, document)
      return { id, operation: "create", document }
    }
    if ("createIfNotExists" in mutation) {
      const input = mutation.createIfNotExists as FakeDocInput
      const existing = draft.get(input._id)
      if (existing) {
        return { id: input._id, operation: "none", document: existing }
      }
      const document = stamp(input, rev)
      draft.set(input._id, document)
      return { id: input._id, operation: "create", document }
    }
    if ("createOrReplace" in mutation) {
      const input = mutation.createOrReplace as FakeDocInput
      const existing = draft.get(input._id)
      const document = stamp(input, rev, existing?._createdAt)
      draft.set(input._id, document)
      return {
        id: input._id,
        operation: existing ? "update" : "create",
        document,
      }
    }
    if ("delete" in mutation) {
      if (!("id" in mutation.delete)) throw unsupported("delete by query")
      const { id } = mutation.delete
      if (typeof id !== "string") throw unsupported("delete of several ids")
      const document = draft.get(id)
      draft.delete(id)
      return {
        id,
        operation: document ? "delete" : "none",
        document: document as FakeDoc,
      }
    }
    if ("patch" in mutation) {
      const { patch } = mutation
      if (!("id" in patch) || typeof patch.id !== "string") {
        throw unsupported("patch by query")
      }
      const { id } = patch
      const current = draft.get(id)
      if (!current) {
        throw mutationError(index, {
          type: "documentNotFoundError",
          description: `The document with the ID "${id}" was not found`,
          id,
        })
      }
      // Revisions are compared with the state before this transaction.
      const currentRev = (store.get(id) ?? current)._rev
      const expected = patch.ifRevisionID
      if (expected !== undefined && expected !== currentRev) {
        throw mutationError(index, {
          type: "documentRevisionIDDoesNotMatchError",
          description: `Document "${id}" has unexpected revision ID ("${currentRev}"), expected "${expected}"`,
          id,
          currentRevisionID: currentRev,
          expectedRevisionID: expected,
        })
      }
      const document = copy(current)
      applyPatch(document, patch)
      document._rev = rev
      document._updatedAt = new Date().toISOString()
      draft.set(id, document)
      return { id, operation: "update", document }
    }
    throw unsupported(`the mutation ${JSON.stringify(Object.keys(mutation))}`)
  }

  async function commit(
    view: ViewConfig,
    input: Mutation | Mutation[],
    options: MutateOptions
  ) {
    const mutations = copy(Array.isArray(input) ? input : [input])
    await yieldToOthers()
    await hooks.beforeCommit?.(mutations)

    if (!view.token) {
      throw httpError(403, "POST", {
        statusCode: 403,
        error: "Forbidden",
        message: "Insufficient permissions; a token is required to write",
      })
    }

    // No await from here on, so the transaction is atomic.
    const draft: Store = new Map(store)
    const rev = nextRevision()
    // One result per document, holding its final state.
    const results = new Map<string, MutationResult>()
    mutations.forEach((mutation, index) => {
      const result = apply(draft, mutation, index, rev)
      const previous = results.get(result.id)
      results.set(result.id, {
        ...result,
        operation:
          previous && previous.operation !== "none"
            ? previous.operation
            : result.operation,
      })
    })
    store = draft

    const list = copy(Array.from(results.values()))
    if (options.returnDocuments) {
      return options.returnFirst
        ? list[0]?.document
        : list.map((result) => result.document)
    }
    const ids = list.map(({ id }) => id)
    return {
      transactionId: rev,
      results: list.map(({ id, operation }) => ({ id, operation })),
      ...(options.returnFirst ? { documentId: ids[0] } : { documentIds: ids }),
    }
  }

  async function query(
    view: ViewConfig,
    groq: string,
    params: Record<string, unknown>
  ) {
    await yieldToOthers()
    await hooks.beforeFetch?.(groq, params)

    const sent = copy(params)
    const missing = Array.from(groq.matchAll(/\$(\w+)/g), (m) => m[1]).find(
      (name) => !(name in sent)
    )
    if (missing) {
      throw httpError(400, "GET", {
        error: {
          description: `param $${missing} referenced, but not provided`,
          type: "queryParseError",
          query: groq,
          start: 0,
          end: 0,
        },
      })
    }

    const tree = parse(groq, { params: sent })
    const value = await evaluate(tree, {
      dataset: copy(visibleDocs(view)),
      params: sent,
    })
    return copy(await value.get())
  }

  function createClient(view: ViewConfig): FakeClient {
    const single = { returnFirst: true, returnDocuments: true }
    const client: FakeClient = {
      config: () => ({ ...view }),
      withConfig(config) {
        const unknown = Object.keys(config).find(
          (key) =>
            !["token", "perspective", "useCdn", "apiVersion"].includes(key)
        )
        if (unknown) throw unsupported(`the "${unknown}" client option`)
        return createClient({ ...view, ...config })
      },
      async fetch<R>(groq: string, params: Record<string, unknown> = {}) {
        return (await query(view, groq, params)) as R
      },
      async getDocument(id) {
        await yieldToOthers()
        await hooks.beforeFetch?.("*[_id == $id][0]", { id })
        // Like the doc endpoint, this ignores the perspective but not the token.
        const doc = visibleDocs({ ...view, perspective: "raw" }).find(
          (d) => d._id === id
        )
        return doc && copy(doc)
      },
      create: (doc, options) =>
        commit(view, { create: doc }, { ...single, ...options }) as Promise<
          FakeDoc
        >,
      createIfNotExists: (doc, options) =>
        commit(
          view,
          { createIfNotExists: doc },
          { ...single, ...options }
        ) as Promise<FakeDoc>,
      createOrReplace: (doc, options) =>
        commit(
          view,
          { createOrReplace: doc },
          { ...single, ...options }
        ) as Promise<FakeDoc>,
      delete: (id, options) =>
        commit(view, { delete: { id } }, { ...options }) as Promise<{
          transactionId: string
          documentIds: string[]
        }>,
      // The real builders, which end up in mutate() below.
      patch: (id) => new Patch(id, {}, client as unknown as SanityClient),
      transaction: () =>
        new Transaction([], client as unknown as SanityClient),
      mutate: (mutations, options = {}) => commit(view, mutations, options),
    }
    return client
  }

  return {
    client: createClient({}),
    docs,
    get beforeCommit() {
      return hooks.beforeCommit
    },
    set beforeCommit(hook) {
      hooks.beforeCommit = hook
    },
    get beforeFetch() {
      return hooks.beforeFetch
    },
    set beforeFetch(hook) {
      hooks.beforeFetch = hook
    },
  }
}

export type FakeSanity = ReturnType<typeof createFakeSanity>
