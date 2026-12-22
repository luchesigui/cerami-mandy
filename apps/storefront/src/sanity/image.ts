import { createImageUrlBuilder } from "@sanity/image-url"
import type { SanityImageSource } from "@sanity/image-url"

import { dataset } from "./dataset"

const builder = createImageUrlBuilder({
  projectId: process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || "ovaynp65",
  dataset,
})

export const urlFor = (source: SanityImageSource) => {
  return builder.image(source)
}
