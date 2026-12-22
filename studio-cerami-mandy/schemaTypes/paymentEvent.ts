import {defineField, defineType} from 'sanity'
import {CreditCardIcon} from '@sanity/icons/CreditCard'

export const PAYMENT_EVENT_STATUSES = [
  {title: 'Pendente (a loja ainda vai conferir)', value: 'pendente'},
  {title: 'Resolvido', value: 'resolvido'},
  {title: 'Atenção (você precisa verificar)', value: 'atencao'},
]

export const PAYMENT_OUTCOMES = [
  {title: 'Pagamento confirmado', value: 'paid'},
  {title: 'Pagamento já registrado', value: 'recorded'},
  {title: 'Peça já vendida ou reservada (estornar)', value: 'conflict'},
  {title: 'Pedido não podia receber pagamento', value: 'not_payable'},
  {title: 'Valor pago menor que o total', value: 'underpaid'},
  {title: 'Transação de outro pedido', value: 'other_order'},
  {title: 'Pagamento não confirmado', value: 'inconclusive'},
  {title: 'Aviso incompleto', value: 'incomplete'},
  {title: 'Pedido não encontrado', value: 'unknown_order'},
]

// One document per payment transaction, written by the storefront with private ids
// (`paymentEvent.<hash>`). Only the status is changed by hand.
export const paymentEvent = defineType({
  name: 'paymentEvent',
  title: 'Registro de pagamento',
  type: 'document',
  icon: CreditCardIcon,
  fields: [
    defineField({
      name: 'status',
      title: 'Status',
      type: 'string',
      options: {list: PAYMENT_EVENT_STATUSES, layout: 'radio'},
      validation: (rule) => rule.required(),
      description:
        '"Atenção" quer dizer que pode ter entrado dinheiro que a loja não conseguiu ligar a um pedido pago. Veja o resultado abaixo, confira a transação no app da InfinitePay, estorne ou combine com o cliente e depois mude o status para "Resolvido".',
    }),
    defineField({
      name: 'outcome',
      title: 'Resultado',
      type: 'string',
      options: {list: PAYMENT_OUTCOMES},
      readOnly: true,
    }),
    defineField({name: 'orderNumber', title: 'Número do pedido', type: 'string', readOnly: true}),
    defineField({name: 'orderId', title: 'Id do pedido', type: 'string', readOnly: true}),
    defineField({name: 'transactionNsu', title: 'Id da transação', type: 'string', readOnly: true}),
    defineField({name: 'slug', title: 'Código da fatura', type: 'string', readOnly: true}),
    defineField({name: 'receiptUrl', title: 'Comprovante', type: 'url', readOnly: true}),
    defineField({
      name: 'source',
      title: 'Origem do aviso',
      type: 'string',
      options: {
        list: [
          {title: 'Aviso da InfinitePay', value: 'webhook'},
          {title: 'Volta do cliente à loja', value: 'retorno'},
        ],
      },
      readOnly: true,
    }),
    defineField({name: 'attempts', title: 'Tentativas sem sucesso', type: 'number', readOnly: true}),
    defineField({name: 'lastError', title: 'Último erro', type: 'string', readOnly: true}),
    defineField({name: 'receivedAt', title: 'Recebido em', type: 'datetime', readOnly: true}),
    defineField({name: 'updatedAt', title: 'Atualizado em', type: 'datetime', readOnly: true}),
    defineField({name: 'resolvedAt', title: 'Resolvido em', type: 'datetime', readOnly: true}),
    defineField({name: 'alertSentAt', title: 'Aviso enviado em', type: 'datetime', readOnly: true}),
  ],
  orderings: [
    {
      title: 'Mais recentes',
      name: 'receivedAtDesc',
      by: [{field: 'receivedAt', direction: 'desc'}],
    },
  ],
  preview: {
    select: {
      outcome: 'outcome',
      status: 'status',
      orderNumber: 'orderNumber',
      transactionNsu: 'transactionNsu',
      receivedAt: 'receivedAt',
    },
    prepare({outcome, status, orderNumber, transactionNsu, receivedAt}) {
      const result =
        PAYMENT_OUTCOMES.find((o) => o.value === outcome)?.title ??
        PAYMENT_EVENT_STATUSES.find((s) => s.value === status)?.title ??
        'Pagamento'
      const date = receivedAt ? new Date(receivedAt).toLocaleString('pt-BR') : 'sem data'
      return {
        title: orderNumber ? `${orderNumber} · ${result}` : result,
        subtitle: `${date} · ${transactionNsu ?? 'sem transação'}`,
      }
    },
  },
})
