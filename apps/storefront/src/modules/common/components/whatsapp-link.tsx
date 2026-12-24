import { whatsappUrl } from "@lib/util/whatsapp"

export default function WhatsAppLink() {
  return (
    <a
      href={whatsappUrl()}
      rel="noreferrer"
      className="font-semibold underline underline-offset-2"
    >
      WhatsApp
    </a>
  )
}
