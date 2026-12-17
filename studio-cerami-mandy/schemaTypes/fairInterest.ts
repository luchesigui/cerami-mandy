import {defineField, defineType} from 'sanity'

export const fairInterest = defineType({
  name: 'fairInterest',
  title: 'Interessado na feirinha',
  type: 'document',
  fields: [
    defineField({
      name: 'product',
      title: 'Peça',
      type: 'reference',
      to: [{type: 'product'}],
      readOnly: true,
    }),
    defineField({name: 'email', title: 'E-mail', type: 'string', readOnly: true}),
    defineField({name: 'createdAt', title: 'Criado em', type: 'datetime', readOnly: true}),
    defineField({name: 'notifiedAt', title: 'Notificado em', type: 'datetime', readOnly: true}),
    defineField({
      name: 'outcome',
      title: 'Resultado',
      type: 'string',
      options: {
        list: [
          {title: 'Notificado', value: 'notified'},
          {title: 'Vendida', value: 'sold'},
        ],
      },
      readOnly: true,
    }),
  ],
})
