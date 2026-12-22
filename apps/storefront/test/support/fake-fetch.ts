import { vi } from "vitest"

export type FetchCall = {
  url: string
  method: string
  headers: Record<string, string>
  // Parsed JSON, or the raw text when the body is not JSON.
  body: unknown
  signal: AbortSignal | null
}

// Return a Response, or any value to be sent as a 200 JSON response.
export type FetchHandler = (call: FetchCall) => unknown

const parseBody = (text: string): unknown => {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// Usage: const net = createFakeFetch(); net.on("https://host/path", handler)
// A URL without a path covers the whole host, and a trailing "*" covers a prefix.
// The query string is ignored when matching. The latest registration wins.
export function createFakeFetch() {
  const calls: FetchCall[] = []
  const routes: { pattern: string; handler: FetchHandler }[] = []

  const matches = (pattern: string, url: URL) => {
    const target = `${url.origin}${url.pathname}`
    if (pattern.endsWith("*")) return target.startsWith(pattern.slice(0, -1))
    if (pattern === url.origin) return true
    return target === pattern
  }

  const fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init)
    const call: FetchCall = {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: parseBody(await request.text()),
      signal: init?.signal ?? (input instanceof Request ? input.signal : null),
    }
    calls.push(call)

    const url = new URL(call.url)
    const route = routes.find(({ pattern }) => matches(pattern, url))
    if (!route) {
      throw new Error(
        `Unexpected network request in a test: ${call.method} ${url.origin}${url.pathname}`
      )
    }

    const { signal } = call
    signal?.throwIfAborted()
    const answer = Promise.resolve(route.handler(call))
    const result = signal
      ? await Promise.race([
          answer,
          new Promise<never>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            })
          ),
        ])
      : await answer
    return result instanceof Response ? result : Response.json(result)
  }

  vi.stubGlobal("fetch", fetch)

  return {
    calls,
    on(pattern: string, handler: FetchHandler) {
      routes.unshift({ pattern, handler })
    },
    callsTo: (pattern: string) =>
      calls.filter((call) => matches(pattern, new URL(call.url))),
  }
}
