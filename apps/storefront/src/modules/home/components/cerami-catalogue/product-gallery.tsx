"use client"

import { useRef } from "react"

import ProductImage from "@modules/common/components/product-image"

export type GalleryImage = {
  key: string
  src: string
  alt: string
}

type ProductGalleryProps = {
  images: GalleryImage[]
  isUnavailable?: boolean
}

const ArrowIcon = ({ direction }: { direction: "left" | "right" }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className="h-5 w-5"
    aria-hidden="true"
  >
    {direction === "left" ? (
      <path d="M19 12H5M12 19l-7-7 7-7" />
    ) : (
      <path d="M5 12h14M12 5l7 7-7 7" />
    )}
  </svg>
)

const ProductGallery = ({
  images,
  isUnavailable = false,
}: ProductGalleryProps) => {
  const trackRef = useRef<HTMLUListElement>(null)

  const scrollBySlide = (direction: 1 | -1) => {
    const track = trackRef.current
    const slide = track?.firstElementChild as HTMLElement | null

    if (!track || !slide) {
      return
    }

    track.scrollBy({ left: direction * slide.offsetWidth, behavior: "smooth" })
  }

  return (
    <div className="relative bg-[#D9D9D9]">
      <ul
        ref={trackRef}
        className="no-scrollbar flex h-full snap-x snap-mandatory overflow-x-auto lg:h-[calc(100svh-136px)] lg:max-h-[1000px] lg:min-h-[480px]"
        aria-label="Fotos do produto"
      >
        {images.map(({ key, src, alt }, idx) => (
          <li
            key={key}
            className="relative aspect-[4/5] shrink-0 basis-[85%] snap-start border-r border-[#13110C]/20 sm:basis-[45.6%] lg:h-full lg:basis-auto"
          >
            <ProductImage
              src={src}
              alt={alt}
              priority={idx === 0}
              sizes="(min-width: 1024px) clamp(384px, 80svh - 108.8px, 800px), (min-width: 640px) 45.6vw, 85vw"
              className={`object-cover ${
                isUnavailable
                  ? "grayscale hover:grayscale-0 transition-all duration-500 ease-out"
                  : ""
              }`}
            />
          </li>
        ))}
      </ul>

      {images.length > 1 && (
        <div className="absolute bottom-6 right-6 z-20 flex items-center overflow-hidden rounded-full bg-[#FCAB42] text-[#13110C] shadow-sm">
          <button
            type="button"
            onClick={() => scrollBySlide(-1)}
            aria-label="Foto anterior"
            className="flex h-10 w-12 items-center justify-center border-r border-[#13110C]/20 transition-opacity hover:opacity-70"
          >
            <ArrowIcon direction="left" />
          </button>
          <button
            type="button"
            onClick={() => scrollBySlide(1)}
            aria-label="Próxima foto"
            className="flex h-10 w-12 items-center justify-center transition-opacity hover:opacity-70"
          >
            <ArrowIcon direction="right" />
          </button>
        </div>
      )}
    </div>
  )
}

export default ProductGallery
