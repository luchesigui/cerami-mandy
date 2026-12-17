import {defineField, defineType} from 'sanity'

export const fairMode = defineType({
  name: 'fairMode',
  title: 'Modo feirinha',
  type: 'document',
  fields: [
    defineField({name: 'active', title: 'Ativo', type: 'boolean'}),
    defineField({name: 'startedAt', title: 'Iniciado em', type: 'datetime', readOnly: true}),
    defineField({name: 'endedAt', title: 'Encerrado em', type: 'datetime', readOnly: true}),
  ],
})
