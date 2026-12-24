// The storefront creates these, with ids that the public API cannot read. A document made or
// copied in the Studio would get a public id. No imports here, so the storefront tests can load it.
export const STOREFRONT_TYPES = [
  'order',
  'paymentEvent',
  'customer',
  'authOtp',
  'fairInterest',
  // A single document with a fixed id, opened from the menu.
  'fairMode',
]

export const creatableTemplates = <T extends {schemaType: string}>(templates: T[]): T[] =>
  templates.filter((template) => !STOREFRONT_TYPES.includes(template.schemaType))

export const allowedActions = <T extends {action?: string}>(
  actions: T[],
  {schemaType}: {schemaType: string},
): T[] => {
  // Even publishing an old draft could bypass stock and notification handling.
  if (schemaType === 'fairMode') return []
  return STOREFRONT_TYPES.includes(schemaType)
    ? actions.filter((item) => item.action !== 'duplicate')
    : actions
}
