import type { StructureResolver } from 'sanity/structure'
import { BillIcon } from '@sanity/icons/Bill'
import { CreditCardIcon } from '@sanity/icons/CreditCard'
import { UsersIcon } from '@sanity/icons/Users'

const orderList = (S: Parameters<StructureResolver>[0], title: string, filter: string) =>
  S.documentList()
    .title(title)
    .schemaType('order')
    .filter(`_type == "order" && ${filter}`)
    .defaultOrdering([{ field: 'createdAt', direction: 'desc' }])
    .initialValueTemplates([])

const paymentEventList = (S: Parameters<StructureResolver>[0], title: string, filter: string) =>
  S.documentList()
    .title(title)
    .schemaType('paymentEvent')
    .filter(`_type == "paymentEvent" && ${filter}`)
    .defaultOrdering([{ field: 'receivedAt', direction: 'desc' }])
    .initialValueTemplates([])

export const structure: StructureResolver = (S) =>
  S.list()
    .title('Conteúdo')
    .items([
      S.documentTypeListItem('product').title('Peças'),
      S.documentTypeListItem('category').title('Categorias'),
      S.listItem()
        .title('Modo feirinha')
        .child(S.document().schemaType('fairMode').documentId('fairMode')),
      S.listItem()
        .title('Interessados na feirinha')
        .child(
          S.documentList()
            .title('Interessados na feirinha')
            .schemaType('fairInterest')
            .filter('_type == "fairInterest"')
            .defaultOrdering([{ field: 'createdAt', direction: 'desc' }])
            .initialValueTemplates([]),
        ),
      S.divider(),
      S.listItem()
        .title('Pedidos')
        .icon(BillIcon)
        .child(
          S.list()
            .title('Pedidos')
            .items([
              S.listItem()
                .title('Pagos com conflito (reembolsar)')
                .child(orderList(S, 'Pagos com conflito', 'status == "pago_conflito"')),
              S.listItem()
                .title('Pagos, a enviar')
                .child(orderList(S, 'Pagos, a enviar', 'status == "pago"')),
              S.listItem()
                .title('Aguardando pagamento')
                .child(orderList(S, 'Aguardando pagamento', 'status == "aguardando_pagamento"')),
              S.listItem()
                .title('Enviados')
                .child(orderList(S, 'Enviados', 'status == "enviado"')),
              S.divider(),
              S.listItem().title('Todos').child(orderList(S, 'Todos os pedidos', 'true')),
            ]),
        ),
      S.listItem()
        .title('Pagamentos a verificar')
        .icon(CreditCardIcon)
        .child(
          paymentEventList(S, 'Pagamentos a verificar', 'status in ["pendente", "atencao"]'),
        ),
      S.listItem()
        .title('Todos os eventos de pagamento')
        .icon(CreditCardIcon)
        .child(paymentEventList(S, 'Todos os eventos de pagamento', 'true')),
      S.divider(),
      S.listItem()
        .title('Clientes')
        .icon(UsersIcon)
        .child(
          S.documentList()
            .title('Clientes')
            .schemaType('customer')
            .filter('_type == "customer"')
            .defaultOrdering([{ field: 'createdAt', direction: 'desc' }])
            .initialValueTemplates([]),
        ),
    ])
