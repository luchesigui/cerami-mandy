export function whatsappUrl() {
  const number = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER?.replace(/\D/g, "")
  return `https://wa.me/${number || "5519991634022"}`
}
