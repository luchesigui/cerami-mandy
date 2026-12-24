# AGENTS.md

Cerami Mandy: online shop for one-of-a-kind ceramic pieces, Brazil only, UI in pt-BR.

- `apps/storefront` — Next.js 15 (App Router). Shop, bag, checkout, order pages and the BFF in `src/app/api`.
- `studio-cerami-mandy` — Sanity Studio, deployed to ceramimandy.sanity.studio. Not an npm workspace; run its commands inside the folder.
- Services: Sanity (catalogue and orders), Melhor Envio (shipping quotes), InfinitePay (hosted checkout, Pix and card), ViaCEP (address lookup).

npm is the package manager. Scripts live in each `package.json`.

## How the shop works

- **Inventory.** Most pieces have one unit. Blind boxes can have several. One active online reservation holds one unit and pauses other online checkouts for that product until payment or expiry. Use the `AVAILABLE` GROQ fragment in `apps/storefront/src/sanity/queries.ts` for all online availability checks.
- **Fair mode.** The Studio switch is read-only. Use `skills/fair-mode/SKILL.md`. Check open reservations before offering pieces in person. Closing a fair deducts the quantities sold in one transaction, protects held units and reports any conflicts. Retry pending notifications after reservations expire.
- **The server is the source of truth.** Routes in `src/app/api` read prices, availability and packaging measurements from Sanity and re-quote shipping; values sent by the browser are hints. Business rules live in `src/lib/orders`, `src/lib/payments` and `src/lib/shipping`; route handlers stay thin.
- **Orders are private documents** with `_id` `order.<uuid>`. Ids containing a dot are hidden from the public Sanity API, which is what keeps customer data (CPF, address) private. Read and write orders only through `src/sanity/write-client.ts` (server-only token). The order number counter is the document `order.counter`.
- **Checkout flow:** `createOrder` reserves the pieces for 30 min (transaction with `ifRevisionId`, which also writes `payment.expiresAt`) and creates an InfinitePay link. Customers reach the link only through `/api/pedidos/[id]/pagar`, which refuses once the reservation is over, because InfinitePay links never expire. An order opens with its access token or with the session of the customer who placed it (`canAccessOrder`).
- **Outside services:** every call to InfinitePay, Melhor Envio, ViaCEP and Resend gives up after `PROVIDER_TIMEOUT_MS` (`src/lib/util/timeout.ts`), and provider errors never carry the response body into a log.
- **Payment confirmation** always goes through `payment_check` (`confirmPayment`), whether triggered by the return page or the webhook. The webhook is unsigned and authenticated by `?secret=` in its URL. A payment that arrives after the piece was sold to someone else becomes status `pago_conflito`, refunded by hand in the InfinitePay app.
- **Payment events and the daily job:** each transaction gets one private `paymentEvent` document, so it can pay only one order. `vercel.json` calls `/api/cron/diario` once a day (needs `CRON_SECRET`), which runs the jobs in `src/lib/jobs`: it confirms pending payments again, sends missing alerts, emails the shop the ones still pending and closes abandoned orders (`expired-orders`: past `expiresAt`, or old ones without it; a late payment still counts).
- **Limits and login codes:** routes limit by `clientIp` and, where there is one, by email, through `src/lib/rate-limit.ts` (memory first, then a shared count in private `rateLimit.<hash>` documents; if Sanity fails, memory decides). Login codes do not rely on it: each guess is counted on the `authOtp` document with `ifRevisionId` before the code is compared, 5 per email per hour, and a new code does not reset it. Failed password logins all answer the same, and sign-up reveals nothing about an account before the code is confirmed. The `cleanup` job removes expired counters and login records.
- **Work after payment:** the paid transition marks the order `afterPayment: "pendente"`. `finishPaidOrder` sends what is missing and buys the label, inside `after()` and again from the `after-payment` job; only marked orders are resumed. Emails carry a Resend idempotency key per order and kind.
- **Shipping labels** are bought one saved step at a time (`shipping.labelStatus`): the cart id is saved before paying, a lock keeps two runs apart, and Melhor Envio is asked before a saved item is paid. The job never starts a purchase. `npm run shipment -- <number>` retries a label that failed.
- **Sessions:** `AUTH_SECRET` is required and has no fallback. Without it everyone is logged out, one error is logged per instance and the login routes answer a generic 500. Auth routes return only the customer's name and email; the full profile comes from `/api/conta`.
- **Studio:** orders, payment events, customers, login codes, fair interests and fair mode cannot be created or duplicated there (`studio-cerami-mandy/documentRules.ts`), because a new document would get a public id. Add any new private type to that list.
- **Shipping email webhook:** `/api/webhooks/sanity-order` accepts only calls signed by Sanity (`SANITY_WEBHOOK_SECRET`) and reads only `_id` from them.
- **Studio drafts:** checkout writes (reservation, sale) patch `drafts.<id>` too when it exists; otherwise publishing a draft would undo them.
- **Money:** prices are numbers in reais everywhere; InfinitePay takes cents (`toCents`).

## Testing

`npm test` in `apps/storefront` runs vitest (tests in `apps/storefront/test`): real queries against an in-memory Sanity, no network. Also verify with `npm run typecheck`, `npm run lint` and `npm run build` there; the build fails on type and lint errors. In `studio-cerami-mandy`, run `npx tsc --noEmit` and `npx eslint .`.

Pull requests and pushes to `main` run these checks, without the build, in `.github/workflows/ci.yml`.

InfinitePay has no sandbox. With `INFINITEPAY_MOCK=true` the checkout link points to `/api/dev/infinitepay-checkout`, which pays instantly. Test payments need a dataset other than `production` (`NEXT_PUBLIC_SANITY_DATASET`), otherwise checkout is refused. The mock is ignored on the production deploy (`VERCEL_ENV=production`). Melhor Envio uses its sandbox while `MELHOR_ENVIO_ENV=sandbox`.

## After changing a Sanity schema or GROQ query

Run `npm run typegen` in `studio-cerami-mandy`: it regenerates `schema.json` and `apps/storefront/sanity.types.ts` (generated; edit the schema or query instead). Run `npm run deploy` there for schema changes to reach the hosted Studio.

## Deploy

Vercel project `cerami-mandy-storefront`. The branch `main` is its production branch, so every push there deploys to production. Environment variables are documented in `apps/storefront/.env.template`; manage them with `vercel env`.

## Code style

- Storefront: no semicolons, double quotes, 2-space indent. Studio: single quotes (its Prettier config).
- Files kebab-case, components PascalCase, functions camelCase.
- User-facing text in pt-BR; code, comments and commit messages in English, without emojis.

## Off-limits

- `.env.local` and other env files: never commit, print or copy their values. Document new variables in `.env.template`.
- `package-lock.json`: changes only through npm commands.
- `.next/`, `.turbo/`, `studio-cerami-mandy/dist/`: build output.
