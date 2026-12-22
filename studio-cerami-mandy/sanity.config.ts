import {defineConfig} from 'sanity'
import {structureTool} from 'sanity/structure'
import {visionTool} from '@sanity/vision'
import {schemaTypes} from './schemaTypes'
import {structure} from './structure'

// Lets the Studio open another dataset, such as development.
const dataset = process.env.SANITY_STUDIO_DATASET?.trim() || 'production'

export default defineConfig({
  name: 'default',
  title: 'Cerami Mandy',

  projectId: 'ovaynp65',
  dataset,

  plugins: [structureTool({structure}), visionTool()],

  schema: {
    types: schemaTypes,
    // Orders and payment records are only created by the storefront.
    templates: (templates) =>
      templates.filter((template) => !['order', 'paymentEvent'].includes(template.schemaType)),
  },
})
