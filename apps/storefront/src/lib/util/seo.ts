// Canonicals always identify the storefront, even in a preview or local build.
export const SHOP_ORIGIN = "https://www.ceramimandy.com.br"

// Accept accents and emoji, but never a path, query, fragment or encoded separator.
const slugPattern = new RegExp("^[\\p{L}\\p{N}\\p{M}\\p{So}_-]+$", "u")

export function productUrl(slug: string | null) {
  if (typeof slug !== "string" || !slugPattern.test(slug)) return null
  return `${SHOP_ORIGIN}/produtos/${encodeURIComponent(slug)}`
}
