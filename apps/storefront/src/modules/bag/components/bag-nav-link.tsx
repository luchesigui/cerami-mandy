"use client"

import Link from "next/link"

import { useBag } from "../bag-context"

const BagNavLink = ({ className }: { className?: string }) => {
  const { count } = useBag()

  return (
    <Link
      className={className}
      href="/sacola"
      data-testid="nav-cart-link"
    >
      Sacola ({count})
    </Link>
  )
}

export default BagNavLink
