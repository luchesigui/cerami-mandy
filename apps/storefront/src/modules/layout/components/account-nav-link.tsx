"use client"

import Link from "next/link"
import { useAuth } from "@modules/auth/auth-context"

export default function AccountNavLink({ className }: { className?: string }) {
  const { authenticated, logout } = useAuth()

  if (authenticated) {
    return (
      <>
        <Link
          href="/conta"
          className={className}
          data-testid="nav-account-link"
          title="Minha Conta"
        >
          Minha Conta
        </Link>
        <button
          type="button"
          onClick={logout}
          className={className}
          data-testid="nav-logout-button"
          title="Sair da conta"
        >
          Sair
        </button>
      </>
    )
  }

  return (
    <Link href="/entrar" className={className} data-testid="nav-account-link">
      Entrar
    </Link>
  )
}
