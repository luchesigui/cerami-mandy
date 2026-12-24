import type {NumberDefinition} from 'sanity'

export const productInventory = {
  name: 'inventory',
  title: 'Estoque',
  type: 'number',
  description: 'Use 1 para uma peça única ou informe quantas unidades estão disponíveis.',
  initialValue: 1,
  validation: (rule) => rule.required().min(0).integer(),
} satisfies NumberDefinition
