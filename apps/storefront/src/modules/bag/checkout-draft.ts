import type { CheckoutForm } from "@modules/auth/checkout-prefill"

const KEY = "cerami-checkout"
export const CHECKOUT_RESET = "cerami-checkout-reset"
const LIFETIME = 30 * 60_000

type Draft = {
  owner: string
  fields: Partial<CheckoutForm>
  expiresAt: number
  revision: string | null
}

export function discardCheckoutDraft() {
  try {
    window.sessionStorage.removeItem(KEY)
  } catch {
    // Storage can be disabled.
  }
}

// Only the current tab's manual edits. Never copy an account profile to storage.
export function saveCheckoutDraft(owner: string, fields: Partial<CheckoutForm>) {
  try {
    const draft: Draft = {
      owner,
      fields,
      expiresAt: Date.now() + LIFETIME,
      revision: window.localStorage.getItem(CHECKOUT_RESET),
    }
    window.sessionStorage.setItem(KEY, JSON.stringify(draft))
    window.dispatchEvent(new Event(KEY))
  } catch {
    discardCheckoutDraft()
  }
}

function readDraft(owner?: string): Draft | null {
  try {
    const raw = window.sessionStorage.getItem(KEY)
    if (!raw) return null
    const draft: Draft = JSON.parse(raw)
    const remaining = draft.expiresAt - Date.now()
    if (
      remaining > 0 && remaining <= LIFETIME &&
      draft.revision === window.localStorage.getItem(CHECKOUT_RESET) &&
      (owner === undefined || draft.owner === owner) &&
      draft.fields && typeof draft.fields === "object" &&
      Object.values(draft.fields).every((value) => typeof value === "string")
    ) return draft
  } catch {
    // Malformed storage is never used as form input.
  }
  discardCheckoutDraft()
  return null
}

export const checkoutEdits = (owner: string) => readDraft(owner)?.fields ?? {}

// A version lets a suspended tab detect a reset it missed. No customer data
// or order reference is shared between tabs.
export function resetCheckout(reason: "account" | "paid") {
  discardCheckoutDraft()
  try {
    const revision = window.crypto?.randomUUID?.() ?? String(Date.now())
    window.localStorage.setItem(CHECKOUT_RESET, `${reason}:${revision}`)
  } catch {
    // The current tab can still discard its in-memory form.
  }
  window.dispatchEvent(new Event(CHECKOUT_RESET))
}

export function watchCheckout(onReset: (restore: boolean) => void) {
  try {
    window.localStorage.removeItem(KEY) // Legacy drafts, even on catalogue visits.
  } catch {
    // Storage can be disabled.
  }
  let timer: ReturnType<typeof setTimeout>
  const reset = () => {
    clearTimeout(timer)
    discardCheckoutDraft()
    onReset(false)
  }
  const schedule = () => {
    clearTimeout(timer)
    const draft = readDraft()
    if (draft) timer = setTimeout(reset, draft.expiresAt - Date.now())
  }
  const storage = (event: StorageEvent) => {
    if (event.key === CHECKOUT_RESET || event.key === null) reset()
  }
  const restore = (event: PageTransitionEvent) => {
    if (!event.persisted) return
    schedule()
    onReset(true)
  }
  schedule()
  window.addEventListener(KEY, schedule)
  window.addEventListener(CHECKOUT_RESET, reset)
  window.addEventListener("storage", storage)
  window.addEventListener("pageshow", restore)
  return () => {
    clearTimeout(timer)
    window.removeEventListener(KEY, schedule)
    window.removeEventListener(CHECKOUT_RESET, reset)
    window.removeEventListener("storage", storage)
    window.removeEventListener("pageshow", restore)
  }
}
