import { createImageUrlBuilder, type SanityImageSource } from '@sanity/image-url'
import { BasketIcon } from '@sanity/icons/Basket'
import { useClient } from 'sanity'

// Sanity draws the green "published" dot of a list row itself and has no setting for its color.
// The photo is the only part of the row that a schema controls, so it carries the mark that turns
// the dot yellow. If a Studio update changes that markup, the dot goes back to green and the
// "sem estoque" text of the row still tells.
const YELLOW_DOT = `a:has([data-out-of-stock]) [data-status='published'] svg {
  color: var(--card-badge-caution-dot-color);
}`

export function OutOfStockMedia({ image }: { image?: SanityImageSource }) {
  const client = useClient({ apiVersion: '2026-09-28' })
  const url =
    image &&
    createImageUrlBuilder(client).image(image).width(100).height(100).fit('crop').dpr(2).url()

  return (
    <>
      <style href="out-of-stock-dot" precedence="default">
        {YELLOW_DOT}
      </style>
      {url ? <img data-out-of-stock src={url} alt="" /> : <BasketIcon data-out-of-stock />}
    </>
  )
}
