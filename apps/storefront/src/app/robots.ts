import type { MetadataRoute } from "next"

import { SHOP_ORIGIN } from "@lib/util/seo"

export default function robots(): MetadataRoute.Robots {
  if (process.env.VERCEL_ENV === "preview") {
    return { rules: { userAgent: "*", disallow: "/" } }
  }
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/conta", "/entrar", "/sacola", "/finalizar", "/pedido/"],
    },
    sitemap: `${SHOP_ORIGIN}/sitemap.xml`,
  }
}
