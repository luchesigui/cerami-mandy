import type { MetadataRoute } from "next"

import { SITEMAP_SLUGS_QUERY } from "@/sanity/queries"
import { serverClient } from "@/sanity/server-client"
import { productUrl, SHOP_ORIGIN } from "@lib/util/seo"

export const dynamic = "force-dynamic"

// Sanity writes UTC timestamps. Date.parse alone can roll invalid days into another month.
function validTimestamp(value: string) {
  const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/
  if (typeof value !== "string" || !utc.test(value)) return false
  const time = Date.parse(value)
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
  )
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const paths = [
    "/",
    "/vendidas",
    "/politica-de-privacidade",
    "/termos-de-uso",
    "/trocas-e-devolucoes",
  ]
  const urls = new Map<string, string | undefined>()
  const products = await serverClient.fetch(
    SITEMAP_SLUGS_QUERY,
    {},
    { perspective: "published", cache: "no-store" }
  )
  for (const { slug, _updatedAt } of products) {
    const url = productUrl(slug)
    if (!url) continue
    const previous = urls.get(url)
    const newer = validTimestamp(_updatedAt) &&
      (!previous || Date.parse(_updatedAt) > Date.parse(previous))
    urls.set(url, newer ? _updatedAt : previous)
  }
  return [
    ...paths.map((path) => ({ url: SHOP_ORIGIN + path })),
    ...Array.from(urls, ([url, lastModified]) =>
      lastModified ? { url, lastModified } : { url }
    ),
  ]
}
