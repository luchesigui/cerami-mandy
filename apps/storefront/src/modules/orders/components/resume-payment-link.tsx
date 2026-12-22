type Props = {
  orderId: string
  status?: string | null
  expiresAt?: string | null
}

// For the account page: the session gives access, so no token is needed.
const ResumePaymentLink = ({ orderId, status, expiresAt }: Props) => {
  const open =
    status === "aguardando_pagamento" &&
    !!expiresAt &&
    Date.parse(expiresAt) > Date.now()
  if (!open) return null

  return (
    <a
      href={`/api/pedidos/${orderId}/pagar?back=${encodeURIComponent(
        `/pedido/${orderId}`
      )}`}
      className="rounded-full bg-[#FCAB42] px-5 py-2 font-bold uppercase tracking-wider text-[#13110C] transition-opacity hover:opacity-90"
    >
      Continuar pagamento
    </a>
  )
}

export default ResumePaymentLink
