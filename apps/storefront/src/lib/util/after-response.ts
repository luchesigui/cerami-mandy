import "server-only"

import { after } from "next/server"

// Runs `work` once the response is on its way, keeping the function alive for it.
// Outside a request (scripts, tests) there is no response, so it is awaited.
// `work` handles its own errors.
export async function afterResponse(work: () => Promise<unknown>) {
  try {
    after(work)
  } catch {
    await work()
  }
}
