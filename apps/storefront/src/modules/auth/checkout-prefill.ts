import { maskCpf, maskPhone } from "@lib/br-documents"
import { maskCep, normalizeCep } from "@lib/shipping/cep"

export type CheckoutForm = {
  name: string
  email: string
  phone: string
  cpf: string
  cep: string
  street: string
  number: string
  complement: string
  neighborhood: string
  city: string
  state: string
}

export type CheckoutCustomer = {
  name?: string | null
  email?: string | null
  phone?: string | null
  cpf?: string | null
  address?: Partial<Record<keyof CheckoutForm, string | null>> | null
}

const ADDRESS_FIELDS = [
  "street",
  "number",
  "complement",
  "neighborhood",
  "city",
  "state",
] as const

// The logged-in customer, or null. The session only names them; the rest of the
// profile comes from the account.
export async function fetchCheckoutCustomer(): Promise<CheckoutCustomer | null> {
  const response = await fetch("/api/auth/sessao", { cache: "no-store" })
  if (!response.ok) throw new Error("Session unavailable")
  const session = (await response.json()) as {
    authenticated?: boolean
    customer?: CheckoutCustomer | null
  }
  if (session.authenticated === false) return null
  if (!session.authenticated || !session.customer?.email) {
    throw new Error("Invalid session")
  }

  const res = await fetch("/api/conta", { cache: "no-store" })
  if (!res.ok) throw new Error("Account unavailable")
  const account = (await res.json()) as { customer?: CheckoutCustomer }
  if (account.customer?.email !== session.customer.email) {
    throw new Error("Session changed")
  }
  return account.customer
}

// Fills only what is still empty: what the customer typed stays.
export function prefillForm(
  form: CheckoutForm,
  customer: CheckoutCustomer
): CheckoutForm {
  const next = { ...form }
  const fill = (key: keyof CheckoutForm, value?: string | null) => {
    if (value && !next[key].trim()) next[key] = value
  }

  fill("name", customer.name)
  fill("email", customer.email)
  fill("phone", customer.phone && maskPhone(customer.phone))
  fill("cpf", customer.cpf && maskCpf(customer.cpf))

  // The saved address is one address: its parts never complete a different one.
  const address = customer.address
  if (!address) return next
  const sameAddress = normalizeCep(form.cep)
    ? normalizeCep(form.cep) === normalizeCep(address.cep ?? "")
    : ADDRESS_FIELDS.every((key) => !form[key].trim())
  if (!sameAddress) return next

  fill("cep", address.cep && maskCep(address.cep))
  for (const key of ADDRESS_FIELDS) fill(key, address[key])
  return next
}
