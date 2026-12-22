// The one place that decides which dataset the storefront uses. No client here, so
// code that only needs the name can import it.
export const dataset =
  process.env.NEXT_PUBLIC_SANITY_DATASET?.trim() || "production"
