import { defineLive } from "next-sanity/live"
import { client } from "./client"

export const { sanityFetch, SanityLive } = defineLive({
  client: client.withConfig({
    apiVersion: "2026-09-28",
  }),
  // A missed live event must not leave product details cached indefinitely.
  fetchOptions: { revalidate: 0 },
  serverToken: process.env.SANITY_API_READ_TOKEN,
  browserToken: process.env.SANITY_API_READ_TOKEN,
})
