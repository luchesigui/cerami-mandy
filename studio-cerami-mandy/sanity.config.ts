import {defineConfig} from 'sanity'
import {structureTool} from 'sanity/structure'
import {visionTool} from '@sanity/vision'
import {allowedActions, creatableTemplates} from './documentRules'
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
    templates: creatableTemplates,
  },

  document: {
    actions: allowedActions,
  },
})
