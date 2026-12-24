import { Metadata } from "next"
import { notFound } from "next/navigation"

import { formatProductPrice } from "@/sanity/format"
import { urlFor } from "@/sanity/image"
import { sanityFetch } from "@/sanity/live"
import {
  PRODUCT_BY_SLUG_QUERY,
  RELATED_PRODUCTS_QUERY,
} from "@/sanity/queries"
import { getFairMode } from "@lib/fair-mode"
import { productUrl } from "@lib/util/seo"
import ProductTemplate from "@modules/home/components/cerami-catalogue/product-template"

export const dynamic = "force-dynamic"

type Props = {
  params: Promise<{ slug: string }>
}

async function getProduct(props: Props) {
  const { slug } = await props.params
  const { data: product } = await sanityFetch({
    query: PRODUCT_BY_SLUG_QUERY,
    params: { slug },
    perspective: "published",
    stega: false,
  })

  if (!product) notFound()
  const url = productUrl(product.slug)
  const image = product.images?.find((img) => img.asset?._ref)
  return { product, url, image }
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { product, url, image } = await getProduct(props)
  if (!url) return { robots: { index: false } }
  const title = product.title?.trim() || undefined
  const description = product.plainDescription?.trim() || undefined

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      url,
      title,
      description,
      images: image
        ? [urlFor(image).width(1200).height(630).fit("crop").url()]
        : undefined,
    },
  }
}

export default async function ProductPage(props: Props) {
  const { product, url, image } = await getProduct(props)
  const [{ data: related }, fair] = await Promise.all([
    sanityFetch({
      query: RELATED_PRODUCTS_QUERY,
      params: { id: product._id, categoryId: product.categoryId ?? "" },
    }),
    // Never advertise immediate availability if the fair status is unknown.
    product.available ? getFairMode().catch(() => null) : false,
  ])
  const { price } = product
  const name = product.title?.trim()
  const availability = !product.available
    ? "OutOfStock"
    : fair ? "InStoreOnly" : "InStock"
  const offers =
    price != null && Number.isFinite(price) && formatProductPrice(product) && fair !== null
      ? {
          "@type": "Offer",
          url,
          price: price.toFixed(2),
          priceCurrency: "BRL",
          availability: `https://schema.org/${availability}`,
        }
      : undefined
  const data = name && url && {
    "@context": "https://schema.org",
    "@type": "Product",
    name,
    url,
    image: image ? urlFor(image).width(1200).url() : undefined,
    description: product.plainDescription?.trim() || undefined,
    offers,
  }
  return (
    <>
      {data && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
        />
      )}
      <ProductTemplate product={product} related={related} />
    </>
  )
}
