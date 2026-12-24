import type {DocumentDefinition} from 'sanity'

export const fairMode = {
  name: 'fairMode',
  title: 'Modo feirinha',
  type: 'document',
  fields: [
    {
      name: 'active',
      title: 'Ativo',
      type: 'boolean',
      readOnly: true,
      description:
        'Use o assistente para iniciar ou encerrar a feirinha, atualizar o estoque e avisar os interessados.',
    },
    {name: 'startedAt', title: 'Iniciado em', type: 'datetime', readOnly: true},
    {name: 'endedAt', title: 'Encerrado em', type: 'datetime', readOnly: true},
  ],
} satisfies DocumentDefinition
