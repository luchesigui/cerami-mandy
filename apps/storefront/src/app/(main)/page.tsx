import { Metadata } from "next"

import CeramiCatalogue from "@modules/home/components/cerami-catalogue"
import Hero from "@modules/home/components/hero"
import SoldShowcase from "@modules/home/components/sold-showcase"

export const metadata: Metadata = {
  alternates: { canonical: "/" },
}

export const dynamic = "force-dynamic"

export default function Home() {
  return (
    <>
      <Hero />
      <CeramiCatalogue />
      <SoldShowcase />
    </>
  )
}
