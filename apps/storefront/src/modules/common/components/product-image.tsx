"use client"

import Image, { type ImageLoaderProps, type ImageProps } from "next/image"

import { imageBase } from "@/sanity/image"

type Props = Pick<ImageProps, "alt" | "className" | "priority" | "aria-hidden"> & {
  src: string
  sizes: string
}

// Sanity already chose the crop rectangle from the editor's hotspot. Change
// only the output dimensions so all candidates keep the same 4:5 framing.
function productLoader({ src, width }: ImageLoaderProps) {
  const url = new URL(src)
  url.searchParams.set("w", String(width))
  url.searchParams.set("h", String(Math.round((width * 5) / 4)))
  return url.href
}

export default function ProductImage({ src, alt, ...props }: Props) {
  // A custom Next Image loader bypasses remotePatterns.
  if (!src.startsWith(imageBase) || !new URL(src).href.startsWith(imageBase)) {
    return null
  }
  return <Image {...props} src={src} alt={alt} loader={productLoader} fill />
}
