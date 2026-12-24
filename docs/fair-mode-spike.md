# Spike: Modo Feirinha (Fair Mode)

Branch: `feat/fair-mode`

## Goal

While Amanda is at a craft fair, the store must not let customers buy pieces that
may be sold in person. Buying stays clickable, but adding to the bag opens a modal
offering WhatsApp contact or an email for a restock-style notification. When the
fair ends, sold pieces are marked sold in Sanity, and every interested customer
whose piece is still available gets one email with a link that puts the piece in
their bag.

## How the store works today (mapped)

- Sanity is the catalogue and the source of truth. Product availability is the
  `AVAILABLE` GROQ fragment in `apps/storefront/src/sanity/queries.ts`.
- Bag is client-side (localStorage) via `BagProvider`; adding happens in
  `modules/bag/components/add-to-bag-button.tsx` (`add(productId)`).
- Checkout is server-side in `lib/orders/index.ts` (`createOrder`), which checks
  `BAG_PRODUCTS_QUERY` availability and reserves pieces for 30 min.
- Transactional email goes through Resend in `lib/email/index.ts` (`sendEmail`,
  private helper; `EMAIL_FROM`, `RESEND_API_KEY`, `getSiteUrl()` for absolute URLs).
- Public Sanity reads cannot see documents whose `_id` contains a dot, so
  customer data lives in `fair-interest.<uuid>` docs read/written only through
  `writeClient` (server-only token).
- Prod secrets are env vars on Vercel; the existing pattern for machine-to-machine
  calls is a shared secret in the URL checked with `safeEqual` (see
  `INFINITEPAY_WEBHOOK_SECRET`).
- Studio schema changes require `npm run typegen` in `studio-cerami-mandy`
  (regenerates `sanity.types.ts`) and `npm run deploy` to reach the hosted Studio.

## Decisions (confirmed with Gui)

- WhatsApp number for the modal: +55 19 99163-4022 (`wa.me/5519991634022`).
- Amanda's Hermes (Bobby) controls fair mode via a secret-protected HTTP endpoint
  on the storefront, called with curl from a Hermes skill.
- At fair end, the endpoint subtracts confirmed sales from inventory and sets
  `soldAt`. Blind boxes may have units left.

## Data model (Sanity)

- `fairMode` singleton document, `_id: "fairMode"`: `active: boolean`,
  `startedAt`, `endedAt`. Read the singleton directly. Its active revision is the
  `fairId` used for guarded writes. The Studio shows this document read-only.
- `fair-interest.<uuid>` documents (schema type `fairInterest`): `product`
  (reference to product), `email`, `createdAt`, `notifiedAt?`, `outcome?`
  (`"notified"` | `"sold"`). Hidden from public API by the dot in `_id`.

## Flow

1. Activate with `POST /api/admin/modo-feirinha` and `{ "action": "on" }`.
   Record the returned `fairId`. Flag any open reservations and their order
   numbers to Amanda. Each active reservation protects one unit.
2. Customer clicks "Comprar": button fetches `GET /api/modo-feirinha` (no-store).
   - inactive -> `add(productId)` as today.
   - active -> opens modal: WhatsApp button (prefilled message with the piece
     title) + email form posting to `POST /api/modo-feirinha/interesse`.
   - fetch failure -> fall back to normal add (don't break the shop).
3. Interest POST validates email (`isValidEmail`), rate limits per IP, verifies
   the product exists and is still available, dedupes by lowercased email +
   product, creates `fair-interest.<uuid>` with `outcome` unset.
4. Both checkout and the redirect to payment pause during the fair. Payment
   confirmations for previously issued links still run normally.
5. Close with `off`, the current `fairId` and `soldItems` as described in
   [the operator guide](../skills/fair-mode/SKILL.md). The previous
   `soldProductIds` format still deducts one unit per distinct ID.
   - If any sale exceeds available units or references an unknown product,
     HTTP 409 reports the conflicting products and order numbers. The whole
     transaction is rejected. Review current stock before trying again.
   - A successful close updates the published pieces, existing drafts and
     fair mode atomically, checking all revisions. Repeating the close
     retries notifications without deducting stock again.
   - Available pieces trigger a bag link by email. Mark an interest sold only
     at zero inventory. Reservations and failed sends remain pending.
6. `/sacola?adicionar=<productId>` adds the piece to the bag client-side (once),
   then cleans the query param. Out-of-stock products still show as unavailable
   and block checkout via the existing `hasUnavailable` logic.
7. Status/list action for the agent: `{ "action": "status" }` returns fair mode
   state, `fairId`, reservations and products with `id`, `title`, `slug`,
   `price`, `available`, `reserved`, `inventory` and `fairStock` so Bobby can ask Amanda which ones sold.

## Files to touch

- `studio-cerami-mandy/schemaTypes/fairMode.ts`, `fairInterest.ts`, `index.ts`, `structure.ts`
- `apps/storefront/src/sanity/queries.ts` (fair mode + interest queries)
- `apps/storefront/src/lib/fair-mode/index.ts` (logic; server-only)
- `apps/storefront/src/lib/email/index.ts` (`sendFairPieceAvailableEmail`)
- `apps/storefront/src/lib/orders/index.ts` (fair mode checkout guard)
- `apps/storefront/src/app/api/admin/modo-feirinha/route.ts`
- `apps/storefront/src/app/api/modo-feirinha/route.ts`
- `apps/storefront/src/app/api/modo-feirinha/interesse/route.ts`
- `apps/storefront/src/modules/bag/components/add-to-bag-button.tsx`
- `apps/storefront/src/modules/bag/components/fair-mode-modal.tsx` (new)
- `apps/storefront/src/modules/bag/templates/bag-template.tsx`
- `apps/storefront/src/app/(main)/sacola/page.tsx`
- `apps/storefront/src/modules/home/components/cerami-catalogue/product-template.tsx` (pass title)
- `apps/storefront/.env.template` (`FAIR_MODE_SECRET`, `NEXT_PUBLIC_WHATSAPP_NUMBER`)
- `skills/fair-mode/SKILL.md` (Hermes skill for Bobby)
- `apps/storefront/test/fair-mode/helpers.test.ts` (tests of the pure helpers)

## Env vars

- `FAIR_MODE_SECRET`: required by `/api/admin/modo-feirinha`; 503 when unset.
- `NEXT_PUBLIC_WHATSAPP_NUMBER`: digits with country code, default `5519991634022`.

## Follow-ups outside the branch

- Set `FAIR_MODE_SECRET` on Vercel (production/preview) and give it to Bobby.
- Deploy the Studio (`npm run deploy` in `studio-cerami-mandy`) so the schemas exist in the hosted Studio.
- Install the `fair-mode` skill in Amanda's Hermes.
