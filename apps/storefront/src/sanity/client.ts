import { createClient } from "next-sanity"

import { dataset } from "./dataset"

export const client = createClient({
  projectId: process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || "ovaynp65",
  dataset,
  apiVersion: "2026-09-28",
  useCdn: false,
})
