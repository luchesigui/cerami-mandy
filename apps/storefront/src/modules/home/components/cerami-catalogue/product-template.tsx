import Image from "next/image"
import Link from "next/link"
import { PortableText, type PortableTextComponents } from "next-sanity"

import { formatPrice, formatProductPrice } from "@/sanity/format"
import { urlFor } from "@/sanity/image"
import AddToBagButton from "@modules/bag/components/add-to-bag-button"

import type {
  PRODUCT_BY_SLUG_QUERY_RESULT,
  RELATED_PRODUCTS_QUERY_RESULT,
} from "../../../../../sanity.types"
import ProductCard from "./product-card"
import ProductGallery from "./product-gallery"

type Props = {
  product: NonNullable<PRODUCT_BY_SLUG_QUERY_RESULT>
  related: RELATED_PRODUCTS_QUERY_RESULT
}

const descriptionComponents: PortableTextComponents = {
  block: {
    normal: ({ children }) => <p className="mb-4 last:mb-0">{children}</p>,
    h3: ({ children }) => (
      <h3 className="mb-2 mt-6 text-base font-bold first:mt-0">{children}</h3>
    ),
    blockquote: ({ children }) => (
      <blockquote className="mb-4 border-l-2 border-[#FCAB42] pl-4 italic">
        {children}
      </blockquote>
    ),
  },
  list: {
    bullet: ({ children }) => (
      <ul className="mb-4 list-disc pl-5">{children}</ul>
    ),
  },
  marks: {
    link: ({ children, value }) => (
      <a
        href={value?.href}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
      >
        {children}
      </a>
    ),
  },
}

const ProductTemplate = ({ product, related }: Props) => {
  const title = product.title?.trim() || "Peça"
  const soldOut = product.inventory === 0
  const price = formatProductPrice(product)
  const compareAtPrice =
    (product.compareAtPrice ?? 0) > (product.price ?? 0)
      ? formatPrice(product.compareAtPrice)
      : null
  const details = Object.entries({
    Material: product.details?.material,
    Dimensões: product.details?.dimensions,
    Peso: product.details?.weight,
    "Esmalte e acabamento": product.details?.glaze,
    Cuidados: product.details?.careInstructions,
  }).filter(([, value]) => value?.trim())

  const gallery = (product.images ?? [])
    .filter((image) => image.asset?._ref)
    .map((image) => ({
      key: image._key,
      src: urlFor(image)
        .width(1200)
        .height(1500)
        .fit("crop")
        .auto("format")
        .url(),
      alt: image.alt ?? title,
    }))

  return (
    <div className="w-full bg-white">
      {/* Top Banner with Logo */}
      <div className="flex justify-center bg-[#FCAB42] px-6 py-4 sm:py-5">
        <Link href="/" aria-label="Cerami Mandy - início">
          <Image
            unoptimized
            src="/cerami/logo-wordmark.png"
            alt="Cerami Mandy"
            width={248}
            height={121}
            priority
            className="h-auto w-[160px] sm:w-[200px]"
          />
        </Link>
      </div>

      <div
        className={
          gallery.length
            ? "grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_384px] xl:grid-cols-[minmax(0,1fr)_440px] 2xl:grid-cols-[minmax(0,1fr)_520px]"
            : "mx-auto max-w-lg"
        }
      >
        {gallery.length > 0 && (
          <ProductGallery images={gallery} isUnavailable={soldOut} />
        )}

        <div className="flex flex-col justify-between px-8 py-10 lg:px-12 lg:py-14 bg-white min-h-[440px]">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-[#A85A00]">
              Feito à mão
            </span>
            <h1 className="mt-2 text-2xl font-bold text-[#13110C] 2xl:text-3xl">
              {title}
            </h1>
            {product.description && product.plainDescription?.trim() && (
              <div className="mt-4 max-w-[380px] text-sm leading-relaxed text-[#13110C]">
                <PortableText
                  value={product.description}
                  components={descriptionComponents}
                />
              </div>
            )}
          </div>

          <div className="mt-12 lg:mt-24">
            {price && (
              <div className="mb-2">
                <span className="text-2xl font-bold text-[#13110C] sm:text-3xl">
                  {price}
                </span>
                {compareAtPrice && (
                  <span className="ml-3 text-base text-[#6b655b] line-through">
                    {compareAtPrice}
                  </span>
                )}
              </div>
            )}
            {soldOut || price ? (
              <AddToBagButton
                productId={product._id}
                productTitle={title}
                soldOut={soldOut}
                reserved={!!product.reserved}
              />
            ) : (
              <p className="font-bold text-[#13110C]">Indisponível</p>
            )}
          </div>
        </div>
      </div>

      <section className="border-t border-[#13110C]/10 bg-white px-6 py-12 lg:px-12 xl:px-16">
        <div className="mx-auto max-w-[1440px]">
          <h2 className="mb-5 text-sm font-bold uppercase tracking-wider text-[#13110C]">
            INFORMAÇÕES ADICIONAIS
          </h2>
          <div className="max-w-4xl space-y-4 text-sm leading-relaxed text-[#13110C]">
            <p>
              <strong className="font-bold">✨ 100% Modelada e Pintada à Mão:</strong>{" "}
              Da modelagem inicial de cada curva aos detalhes minuciosos da pintura, tudo foi feito manualmente. É uma escultura utilitária criada sem moldes industriais — o que significa formas orgânicas, personalidade viva e a certeza de que é uma peça absolutamente única no mundo, assim como você!
            </p>
            <p>
              <strong className="font-bold">Material:</strong> Cerâmica de alta temperatura.
            </p>
            <p>
              <strong className="font-bold">Cuidados:</strong> Para conservar a peça, lave com água, sabão neutro e esponja macia, evitando o uso de produtos abrasivos. Pode ir na máquina de lavar e no microondas.
            </p>
          </div>
          {details.length > 0 && (
            <>
              <h3 className="mb-4 mt-8 text-sm font-bold text-[#13110C]">
                Detalhes desta peça
              </h3>
              <dl className="max-w-4xl space-y-4 text-sm leading-relaxed text-[#13110C]">
                {details.map(([label, value]) => (
                  <div key={label}>
                    <dt className="font-bold">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </div>
      </section>

      {related.length > 0 && (
        <section className="bg-[#FFFDF9] px-6 py-16 sm:py-20 lg:px-12 xl:px-16">
          <div className="mx-auto max-w-[1440px]">
            <h2 className="mb-10 text-center text-xl font-bold uppercase tracking-widest text-[#13110C] sm:mb-14 sm:text-2xl">
              PRODUTOS SIMILARES
            </h2>
            <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {related.map((item) => (
                <ProductCard key={item._id} product={item} />
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  )
}

export default ProductTemplate
