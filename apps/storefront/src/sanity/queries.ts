import { defineQuery } from "next-sanity"

// Shown in the storefront.
const LISTED = `status == "active" && inventory > 0`
// Held by a pending Pix payment (see apps/storefront/src/lib/orders).
const RESERVED = `defined(reservedUntil) && dateTime(reservedUntil) > dateTime(now())`
// Single source of truth for "can be bought right now".
const AVAILABLE = `${LISTED} && !(${RESERVED})`

// Fair administration reads orders and drafts with the raw perspective.
const PUBLISHED = `!(_id in path("drafts.**")) && !(_id in path("versions.**"))`
const PENDING_INTEREST = `_type == "fairInterest" && ${PUBLISHED} && !defined(notifiedAt) && !defined(outcome)`

export const FAIR_PRODUCTS_QUERY = defineQuery(`
  *[_type == "product" && ${PUBLISHED} &&
    ((status == "active" && defined(slug.current)) || (${RESERVED}))] {
    "id": _id, title, "slug": slug.current, price, inventory,
    "available": ${AVAILABLE}, "reserved": ${RESERVED}, reservedUntil,
    "orderNumber": *[_type == "order" && _id == ^.reservedBy][0].number
  }
`)

export const FAIR_STOCK_QUERY = defineQuery(`
  *[_type == "product" && _id in $ids] {
    _id, _rev, inventory, reservedBy, reservedUntil, "reserved": ${RESERVED},
    "orderNumbers": *[_type == "order" && ${PUBLISHED} && (
      (_id == ^.reservedBy && dateTime(^.reservedUntil) > dateTime(now())) ||
      (^._id in items[].product._ref && dateTime(payment.paidAt) >= dateTime($startedAt))
    )].number
  }
`)

export const FAIR_PRODUCT_QUERY = defineQuery(`
  *[_type == "product" && _id == $id][0]{"available": ${AVAILABLE}}
`)

export const FAIR_INTEREST_EXISTS_QUERY = defineQuery(`
  count(*[${PENDING_INTEREST} && lower(email) == $email && product._ref == $productId]) > 0
`)

export const FAIR_INTERESTS_QUERY = defineQuery(`
  *[${PENDING_INTEREST}] {
    _id, email,
    product->{_id, title, "slug": slug.current, inventory, "available": ${AVAILABLE}}
  }
`)

export const AVAILABLE_PRODUCTS_QUERY = defineQuery(`
  *[_type == "product" && defined(slug.current) && ${LISTED}] | order(_createdAt desc) {
    _id,
    title,
    "slug": slug.current,
    price,
    badges,
    inventory,
    "reserved": ${RESERVED},
    "image": images[0],
    "hoverImage": images[1]
  }
`)

export const SOLD_PRODUCTS_QUERY = defineQuery(`
  *[_type == "product" && status == "active" && defined(slug.current) && inventory == 0] | order(_updatedAt desc) [0...6] {
    _id,
    title,
    "slug": slug.current,
    price,
    badges,
    inventory,
    "reserved": ${RESERVED},
    "image": images[0],
    "hoverImage": images[1]
  }
`)

export const ALL_SOLD_PRODUCTS_QUERY = defineQuery(`
  *[_type == "product" && status == "active" && defined(slug.current) && inventory == 0] | order(_updatedAt desc) {
    _id,
    title,
    "slug": slug.current,
    price,
    badges,
    inventory,
    "reserved": ${RESERVED},
    "image": images[0],
    "hoverImage": images[1]
  }
`)

const PUBLIC_PRODUCT = `_type == "product" && ${PUBLISHED} && status == "active"`

export const SITEMAP_SLUGS_QUERY = defineQuery(`
  *[${PUBLIC_PRODUCT} && defined(slug.current)] | order(slug.current asc) { "slug": slug.current, _updatedAt }
`)

export const PRODUCT_BY_SLUG_QUERY = defineQuery(`
  *[${PUBLIC_PRODUCT} && slug.current == $slug][0] {
    _id,
    title,
    "slug": slug.current,
    price,
    compareAtPrice,
    badges,
    images,
    "categoryId": category._ref,
    description,
    "plainDescription": pt::text(description),
    details,
    inventory,
    "available": ${AVAILABLE},
    "reserved": ${RESERVED}
  }
`)

export const RELATED_PRODUCTS_QUERY = defineQuery(`
  *[_type == "product" && defined(slug.current) && ${LISTED} && _id != $id] | score(category._ref == $categoryId) | order(_score desc, _createdAt desc) [0...3] {
    _id,
    title,
    "slug": slug.current,
    price,
    badges,
    inventory,
    "reserved": ${RESERVED},
    "image": images[0],
    "hoverImage": images[1]
  }
`)

export const BAG_PRODUCTS_QUERY = defineQuery(`
  *[_type == "product" && _id in $ids] {
    _id,
    title,
    "slug": slug.current,
    price,
    "image": images[0],
    "available": ${AVAILABLE},
    "reserved": ${LISTED} && ${RESERVED},
    shipping,
    _rev
  }
`)

const ORDER_FIELDS = `
  _id,
  _rev,
  number,
  status,
  trackingCode,
  shippedEmailSentAt,
  afterPayment,
  confirmationEmailSentAt,
  storeNotifiedAt,
  conflictNote,
  accessToken,
  customer,
  address,
  items[] { "productId": product._ref, title, price },
  shipping,
  subtotal,
  shippingTotal,
  total,
  payment,
  processedEvents,
  createdAt
`

export const ORDER_BY_ID_QUERY = defineQuery(`
  *[_type == "order" && _id == $id][0] { ${ORDER_FIELDS} }
`)

export const ORDER_BY_NUMBER_QUERY = defineQuery(`
  *[_type == "order" && number == $number][0] { ${ORDER_FIELDS} }
`)

export const ORDERS_BY_CUSTOMER_EMAIL_QUERY = defineQuery(`
  *[_type == "order" && !(_id in path("drafts.**")) && !(_id in path("versions.**"))
    && lower(customer.email) == lower($email)] | order(createdAt desc) {
    ${ORDER_FIELDS}
  }
`)

export const CUSTOMER_BY_EMAIL_QUERY = defineQuery(`
  *[_type == "customer" && lower(email) == lower($email)][0] {
    _id,
    name,
    email,
    phone,
    cpf,
    address,
    "hasPassword": defined(passwordHash),
    createdAt,
    updatedAt
  }
`)

export const CUSTOMER_BY_ID_QUERY = defineQuery(`
  *[_type == "customer" && _id == $id][0] {
    _id,
    name,
    email,
    phone,
    cpf,
    address,
    "hasPassword": defined(passwordHash),
    createdAt,
    updatedAt
  }
`)

export const CUSTOMER_AUTH_BY_EMAIL_QUERY = defineQuery(`
  *[_type == "customer" && lower(email) == lower($email)][0] {
    _id,
    name,
    email,
    passwordHash
  }
`)

export const AUTH_OTP_BY_ID_QUERY = defineQuery(`
  *[_type == "authOtp" && _id == $id][0] {
    _id,
    _rev,
    email,
    codeHash,
    expiresAt,
    attempts,
    windowStartedAt,
    createdAt
  }
`)

export const PAYMENT_EVENT_BY_ID_QUERY = defineQuery(`
  *[_type == "paymentEvent" && _id == $id][0] {
    _id,
    _rev,
    orderId,
    orderNumber,
    transactionNsu,
    slug,
    receiptUrl,
    source,
    status,
    outcome,
    attempts,
    lastError,
    receivedAt,
    alertSentAt
  }
`)

// Orders paid before payment events existed only say so on themselves.
export const OTHER_ORDERS_WITH_TRANSACTION_QUERY = defineQuery(`
  *[_type == "order" && !(_id in path("drafts.**")) && !(_id in path("versions.**"))
    && _id != $orderId
    && (lower(payment.transactionNsu) == $nsu || count(processedEvents[lower(@) == $nsu]) > 0)]._id
`)

// Selected by exact id, so the caller asks for drafts by their own ids.
export const PIECE_LOCKS_QUERY = defineQuery(`
  *[_type == "product" && _id in $ids] {
    _id,
    _rev,
    title,
    inventory,
    reservedBy,
    reservedUntil
  }
`)
