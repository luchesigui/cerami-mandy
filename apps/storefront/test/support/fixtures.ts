import type { FakeDocInput } from "./fake-sanity"

// Obviously fake data. The CPF only passes the check digits.
export const FAKE_CUSTOMER = {
  name: "Pessoa de Teste",
  email: "cliente@example.test",
  phone: "(11) 90000-0000",
  cpf: "123.456.789-09",
}

export const FAKE_ADDRESS = {
  cep: "01001000",
  street: "Rua de Teste",
  number: "1",
  neighborhood: "Centro",
  city: "São Paulo",
  state: "SP",
}

export function productDoc(
  overrides: Partial<FakeDocInput> = {}
): FakeDocInput {
  return {
    _id: "piece-1",
    _type: "product",
    title: "Copo de teste",
    slug: { _type: "slug", current: "copo-de-teste" },
    status: "active",
    price: 25,
    inventory: 1,
    images: [],
    shipping: { weightGrams: 300, heightCm: 10, widthCm: 10, lengthCm: 10 },
    ...overrides,
  }
}

// A pickup order for productDoc(), as createOrder writes it once the link exists.
export function orderDoc(overrides: Partial<FakeDocInput> = {}): FakeDocInput {
  const createdAt = new Date()
  const expiresAt = new Date(createdAt.getTime() + 30 * 60 * 1000)
  return {
    _id: "order.00000000-0000-4000-8000-000000000001",
    _type: "order",
    number: "CM-1001",
    status: "aguardando_pagamento",
    accessToken: "fake-access-token",
    customer: { ...FAKE_CUSTOMER },
    address: { ...FAKE_ADDRESS },
    items: [
      {
        _key: "item0001",
        _type: "orderItem",
        product: { _type: "reference", _ref: "piece-1", _weak: true },
        title: "Copo de teste",
        price: 25,
      },
    ],
    shipping: {
      serviceId: 0,
      company: "Cerami Mandy",
      name: "Retirada",
      price: 0,
      deliveryDays: 0,
    },
    subtotal: 25,
    shippingTotal: 0,
    total: 25,
    processedEvents: [],
    createdAt: createdAt.toISOString(),
    payment: {
      provider: "infinitepay",
      checkoutUrl: "https://checkout.example.test/link",
      expiresAt: expiresAt.toISOString(),
    },
    ...overrides,
  }
}

export function customerDoc(
  overrides: Partial<FakeDocInput> = {}
): FakeDocInput {
  const now = new Date().toISOString()
  return {
    _id: "customer.00000000-0000-4000-8000-000000000001",
    _type: "customer",
    ...FAKE_CUSTOMER,
    address: { ...FAKE_ADDRESS },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}
