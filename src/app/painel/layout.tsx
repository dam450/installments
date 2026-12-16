import type { ReactNode } from 'react';
import { FormularioAcao } from '../_componentes/formulario-acao.tsx';
import { exigirSessaoPainel } from './guard.ts';
import { sairAction } from './actions.ts';

export const dynamic = 'force-dynamic';

export default async function PainelLayout({ children }: { children: ReactNode }) {
  const sessao = await exigirSessaoPainel();
  return (
    <main>
      <header className="cabecalho">
        <div>
          <h1>Controle de empréstimos</h1>
          <p className="texto-secundario">Painel administrativo</p>
        </div>
        <div className="cabecalho-usuario">
          <span>{sessao.user.name || sessao.user.email}</span>
          <FormularioAcao acao={sairAction} rotulo="Sair" variante="secundaria" />
        </div>
      </header>
      {children}
    </main>
  );
}
