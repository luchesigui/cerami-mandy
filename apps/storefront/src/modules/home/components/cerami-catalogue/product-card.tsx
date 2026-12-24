import Link from "next/link"

import { formatProductPrice } from "@/sanity/format"
import { urlFor } from "@/sanity/image"
import ProductImage from "@modules/common/components/product-image"

import type { AVAILABLE_PRODUCTS_QUERY_RESULT } from "../../../../../sanity.types"

const cardSizes =
  "(min-width: 1520px) 467px, (min-width: 1024px) calc((100vw - 7.5rem) / 3), (min-width: 640px) calc((100vw - 6.25rem) / 2), calc(100vw - 2rem)"

export type CardProduct = AVAILABLE_PRODUCTS_QUERY_RESULT[number]

type Badge = "destaque" | "novidade" | "esgotada" | "reservada"

const badgeStyles: Record<Badge, { label: string; className: string }> = {
  destaque: { label: "Destaque", className: "bg-[#1767BD] text-white" },
  novidade: { label: "Novidade", className: "bg-[#BD5717] text-white" },
  esgotada: { label: "Vendida", className: "bg-[#BD172A] text-white" },
  reservada: { label: "Reservada", className: "bg-[#EAB308] text-[#13110C]" },
}

export const getBadges = (product: {
  badges: string[] | null
  inventory: number | null
  reserved?: boolean | null
}): Badge[] => {
  const badges: Badge[] = (product.badges ?? []).filter(
    (badge) => badge === "destaque" || badge === "novidade"
  )

  if (product.inventory === 0) return [...badges, "esgotada"]
  if (product.reserved && (product.inventory ?? 0) > 0) {
    return [...badges, "reservada"]
  }
  return badges
}

type ProductCardProps = {
  product: CardProduct
  showPrice?: boolean
}

const ProductCard = ({ product, showPrice = true }: ProductCardProps) => {
  const badges = getBadges(product)
  const price = formatProductPrice(product)
  const title = product.title?.trim() || "Peça"
  const image = product.image?.asset?._ref ? product.image : null
  const hoverImage =
    image && price && product.hoverImage?.asset?._ref
      ? product.hoverImage
      : null

  const content = (
    <>
      {(image || badges.length > 0) && (
        <div
          className={
            image
              ? "relative aspect-[4/5] w-full overflow-hidden bg-[#D9D9D9]"
              : ""
          }
        >
          {!!badges.length && (
            <div
              className={`flex gap-1.5 ${
                image ? "absolute top-5 right-5 z-10" : "px-5 pt-4 bg-[#FDF6E8]"
              }`}
            >
              {badges.map((badge) => (
                <span
                  key={badge}
                  className={`rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-wide ${badgeStyles[badge].className}`}
                >
                  {badgeStyles[badge].label}
                </span>
              ))}
            </div>
          )}
          {image && (
            <ProductImage
              src={urlFor(image)
                .width(900)
                .height(1125)
                .fit("crop")
                .auto("format")
                .url()}
              alt={image.alt ?? title}
              sizes={cardSizes}
              className={`object-cover ease-out ${
                !price
                  ? "grayscale group-hover:grayscale-0 hover:grayscale-0 transition-all duration-500"
                  : ""
              }`}
            />
          )}
          {hoverImage && (
            <ProductImage
              src={urlFor(hoverImage)
                .width(900)
                .height(1125)
                .fit("crop")
                .auto("format")
                .url()}
              alt=""
              sizes={cardSizes}
              aria-hidden
              className="object-cover opacity-0 transition-opacity duration-500 ease-out group-hover:opacity-100 group-active:opacity-100"
            />
          )}
        </div>
      )}

      <div className="bg-[#FDF6E8] px-5 py-4">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-[#A85A00]">
          Feito à mão
        </span>
        <div className="mt-1 flex items-center justify-between gap-4 text-sm font-bold text-[#13110C]">
          <h3>{title}</h3>
          {showPrice && price && <span className="shrink-0">{price}</span>}
        </div>
      </div>
    </>
  )

  return (
    <li className="group">
      {product.slug ? (
        <Link href={`/produtos/${product.slug}`} className="block">
          {content}
        </Link>
      ) : (
        content
      )}
    </li>
  )
}

export default ProductCard
