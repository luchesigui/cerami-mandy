"use client"

import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react"
import { useState } from "react"

type Props = {
  open: boolean
  onClose: () => void
  productId: string
  productTitle?: string
}

export default function FairModeModal({
  open,
  onClose,
  productId,
  productTitle = "esta peça",
}: Props) {
  const [email, setEmail] = useState("")
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState("")
  const [succeeded, setSucceeded] = useState(false)
  const number = (
    process.env.NEXT_PUBLIC_WHATSAPP_NUMBER || "5519991634022"
  ).replace(/\D/g, "")
  const whatsapp = `https://wa.me/${number}?text=${encodeURIComponent(
    `Olá! Tenho interesse na peça ${productTitle}. Ela ainda está disponível?`,
  )}`

  function close() {
    setMessage("")
    setSucceeded(false)
    onClose()
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setLoading(true)
    setMessage("")
    try {
      const response = await fetch("/api/modo-feirinha/interesse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId, email }),
      })
      const data = await response.json()
      if (response.ok) {
        setSucceeded(true)
        setMessage(
          "Pronto! Se essa peça ainda estiver disponível quando a feirinha acabar, avisamos você por e-mail.",
        )
      } else {
        setSucceeded(false)
        setMessage(data.error || "Não foi possível registrar seu interesse.")
      }
    } catch {
      setSucceeded(false)
      setMessage("Não foi possível enviar. Tente novamente.")
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onClose={close} className="relative z-50">
      <div className="fixed inset-0 bg-[#13110C]/60" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <DialogPanel className="relative w-full max-w-lg rounded-3xl bg-[#FFF6E8] p-7 text-[#13110C] shadow-xl">
          <button
            type="button"
            onClick={close}
            aria-label="Fechar"
            className="absolute right-5 top-5 text-xl leading-none"
          >
            ×
          </button>
          <DialogTitle className="pr-8 text-xl font-bold">
            Estou em uma feirinha!
          </DialogTitle>
          <p className="mt-4 text-sm leading-relaxed">
            Neste exato momento, estou em uma feirinha. Então, eu não consigo
            garantir que esse produto ainda está disponível. Se você tiver
            interesse, pode clicar aqui pra me mandar uma mensagem.
          </p>

          <a
            href={whatsapp}
            target="_blank"
            rel="noreferrer"
            className="mt-6 block rounded-full bg-[#FCAB42] px-6 py-3 text-center font-bold"
          >
            Falar pelo WhatsApp
          </a>

          <form onSubmit={submit} className="mt-6">
            <label htmlFor="fair-email" className="text-sm font-semibold">
              Ou deixe seu e-mail para ser avisado(a) caso essa peça ainda
              esteja disponível
            </label>
            <input
              id="fair-email"
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-2 w-full rounded-full border border-[#13110C]/30 bg-white px-4 py-3"
              placeholder="seu@email.com"
            />
            <button
              type="submit"
              disabled={loading}
              className="mt-3 w-full rounded-full bg-[#13110C] px-6 py-3 font-bold text-white disabled:opacity-50"
            >
              {loading ? "Enviando..." : "Quero ser avisado(a)"}
            </button>
            {message && (
              <p
                role="status"
                className={`mt-3 text-sm ${
                  succeeded ? "text-[#13110C]" : "text-[#BD172A]"
                }`}
              >
                {message}
              </p>
            )}
          </form>
        </DialogPanel>
      </div>
    </Dialog>
  )
}
