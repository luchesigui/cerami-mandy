import type { PollState } from "../order-polling"

// What the order page shows while there is no order to show.
const OrderPlaceholder = ({
  notFound,
  failing,
  returning,
}: Pick<PollState, "notFound" | "failing" | "returning">) => {
  if (notFound) {
    return (
      <div className="px-6 py-24 text-center text-[#13110C]">
        <h1 className="text-2xl font-bold">
          Pedido não encontrado. Confira o link.
        </h1>
      </div>
    )
  }

  if (failing) {
    return (
      <div
        role="status"
        className="mx-auto max-w-[560px] space-y-3 px-6 py-24 text-center text-[#13110C]"
      >
        <h1 className="text-2xl font-bold">
          Ainda não conseguimos carregar seu pedido
        </h1>
        <p className="text-sm text-[#13110C]/70">
          Esta página vai tentar de novo sozinha.
          {returning &&
            " Se você já fez o pagamento, ele está seguro: não é preciso pagar de novo."}
        </p>
      </div>
    )
  }

  return (
    <div className="px-6 py-24 text-center text-sm text-[#13110C]/60">
      Carregando pedido...
    </div>
  )
}

export default OrderPlaceholder
