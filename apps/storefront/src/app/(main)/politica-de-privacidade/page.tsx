import { Metadata } from "next"
import Link from "next/link"

import WhatsAppLink from "@modules/common/components/whatsapp-link"

export const metadata: Metadata = {
  title: "Política de Privacidade",
  alternates: { canonical: "/politica-de-privacidade" },
  description: "Como usamos seus dados e como pedir uma cópia, corrigir informações ou excluir sua conta.",
}

export default function PrivacyPolicyPage() {
  return (
    <article className="mx-auto max-w-[760px] space-y-8 px-4 py-12 text-[#13110C] sm:px-6">
      <header className="space-y-2 border-b border-[#13110C]/15 pb-6">
        <p className="text-xs font-bold uppercase tracking-widest text-[#13110C]/60">
          Transparência e Segurança
        </p>
        <h1 className="text-3xl font-bold uppercase tracking-tight sm:text-4xl">
          Política de Privacidade
        </h1>
        <p className="text-xs text-[#13110C]/60">
          Atualizado em dezembro de 2026
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="text-lg font-bold uppercase tracking-wider text-[#13110C]">
          1. Quais dados usamos e para quê?
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-[#13110C]/80">
          <li>
            <strong>Conta.</strong> Usamos seu e-mail para identificar você e
            enviar códigos de acesso. Se criar uma senha, guardamos uma versão
            protegida para conferir o acesso. O cadastro facilita o preenchimento
            da próxima compra e permite consultar seus pedidos.
          </li>
          <li>
            <strong>Pedido.</strong> Usamos nome, CPF, telefone, e-mail e
            endereço para registrar a compra, calcular o frete, enviar a peça
            ou combinar a retirada. Também registramos os itens, o valor, a
            confirmação do pagamento e, quando houver, o rastreamento.
          </li>
          <li>
            <strong>Feirinha.</strong> Se quiser receber um aviso, guardamos
            seu e-mail e a peça escolhida. Se ela ainda estiver disponível
            quando a feira terminar, enviamos o aviso. Isso não reserva a peça.
          </li>
        </ul>
      </section>

      <section className="space-y-3 text-sm leading-relaxed text-[#13110C]/80">
        <h2 className="text-lg font-bold uppercase tracking-wider text-[#13110C]">
          2. O que fica no navegador?
        </h2>
        <p>
          Um cookie mantém sua sessão quando você entra na conta. O navegador
          guarda os itens da sacola entre visitas e o link do pedido enquanto
          a reserva estiver ativa, normalmente por 30 minutos. Se usar um
          aparelho compartilhado, saia da conta ao terminar.
        </p>
        <p>
          Ao finalizar a compra, os dados que você digita podem ficar em um
          rascunho nessa aba por até 30 minutos após a última alteração.
          O rascunho é apagado quando você sai da conta, troca de conta ou
          o site recebe a confirmação do pagamento. Fechar a aba normalmente
          também apaga o rascunho.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold uppercase tracking-wider text-[#13110C]">
          3. Quais serviços participam da compra?
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-[#13110C]/80">
          <li>
            A <strong>Vercel</strong> hospeda a loja e processa os acessos ao
            site. O <strong>Sanity</strong> guarda cadastros, pedidos e
            inscrições para os avisos da feirinha.
          </li>
          <li>
            O <strong>Resend</strong> envia os e-mails da loja, incluindo
            códigos de acesso, confirmações e avisos.
          </li>
          <li>
            A <strong>InfinitePay</strong> recebe os dados do pedido, seu nome,
            e-mail, telefone e dados do endereço para processar o pagamento por
            Pix ou cartão. Você informa os dados do cartão diretamente à
            InfinitePay. A loja não os armazena.
          </li>
          <li>
            O <strong>ViaCEP</strong> consulta o endereço pelo CEP.
            O <strong>Melhor Envio</strong> calcula o frete e gera etiquetas.
            Para fazer a entrega, ele e as transportadoras recebem os dados
            de identificação, contato e endereço do destinatário.
          </li>
        </ul>
      </section>

      <section className="space-y-3 text-sm leading-relaxed text-[#13110C]/80">
        <h2 className="text-lg font-bold uppercase tracking-wider text-[#13110C]">
          4. Seus direitos
        </h2>
        <p>
          Pela <a className="underline" href="https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm">Lei Geral de Proteção de Dados (LGPD)</a>,
          você pode perguntar se usamos seus dados, pedir uma cópia, corrigir
          informações e saber com quem as compartilhamos. Também pode retirar
          seu consentimento e pedir o bloqueio ou a exclusão de dados nas
          situações previstas em lei. Para fazer um pedido ou tirar dúvidas,
          fale com a Cerami Mandy pelo <WhatsAppLink />.
        </p>
      </section>

      <section className="space-y-3 text-sm leading-relaxed text-[#13110C]/80">
        <h2 className="text-lg font-bold uppercase tracking-wider text-[#13110C]">
          5. Como excluir sua conta
        </h2>
        <p>
          Mande uma mensagem pelo <WhatsAppLink /> pedindo a exclusão da conta
          e informe o e-mail do cadastro. A equipe analisa o pedido e pode
          precisar confirmar sua identidade. Nunca envie sua senha nem códigos
          de acesso.
        </p>
        <p>
          Mesmo depois de excluir a conta, podemos precisar guardar alguns
          registros de compras para cumprir obrigações legais ou fiscais.
        </p>
      </section>

      <div className="border-t border-[#13110C]/15 pt-6">
        <Link
          href="/"
          className="inline-block rounded-full bg-[#FCAB42] px-8 py-3 text-sm font-bold uppercase text-[#13110C]"
        >
          Voltar para a vitrine
        </Link>
      </div>
    </article>
  )
}
