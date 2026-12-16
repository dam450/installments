import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { FormularioAcao } from '../_componentes/formulario-acao.tsx';
import { sessaoAtual } from '../../server/runtime.ts';
import { entrarAction } from './actions.ts';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const sessao = await sessaoAtual(await headers());
  if (sessao) redirect('/painel');

  return (
    <main className="estreita">
      <div className="cartao">
        <h1>Controle de empréstimos</h1>
        <p className="texto-secundario">Acesso restrito ao administrador.</p>
        <FormularioAcao acao={entrarAction} rotulo="Entrar">
          <label>
            E-mail
            <input name="email" type="email" autoComplete="username" required />
          </label>
          <label>
            Senha
            <input name="senha" type="password" autoComplete="current-password" required />
          </label>
        </FormularioAcao>
      </div>
    </main>
  );
}
