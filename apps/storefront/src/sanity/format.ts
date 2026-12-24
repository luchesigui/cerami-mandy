const wholePriceFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
})

const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
})

export const formatPrice = (value?: number | null) => {
  if (value == null) return null
  const formatter = Number.isInteger(value)
    ? wholePriceFormatter
    : currencyFormatter
  return formatter.format(value)
}

export const formatProductPrice = (product: {
  inventory: number | null
  price: number | null
}) => {
  const { inventory, price } = product
  if (inventory == null || inventory < 1 || !Number.isInteger(inventory)) {
    return null
  }
  return price != null && price > 0 ? formatPrice(price) : null
}

export const formatShippingPrice = (value: number) =>
  currencyFormatter.format(value)
