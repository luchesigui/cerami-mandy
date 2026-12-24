import { Metadata } from "next"
import BagTemplate from "@modules/bag/templates/bag-template"

export const metadata: Metadata = {
  title: "Sacola",
  robots: { index: false, follow: false },
}

export default async function BagPage({
  searchParams,
}: {
  searchParams: Promise<{ adicionar?: string }>
}) {
  const params = await searchParams
  return <BagTemplate addProductId={params.adicionar} />
}
