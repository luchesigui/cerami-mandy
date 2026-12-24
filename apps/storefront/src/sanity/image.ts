import { createImageUrlBuilder } from "@sanity/image-url"
import type { SanityImageSource } from "@sanity/image-url"

import { dataset } from "./dataset"

const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || "ovaynp65"
export const imageBase = `https://cdn.sanity.io/images/${projectId}/${dataset}/`
const builder = createImageUrlBuilder({ projectId, dataset })

export const urlFor = (source: SanityImageSource) => {
  return builder.image(source)
}
