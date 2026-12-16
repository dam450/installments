import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { sessaoAtual } from '../../server/runtime.ts';

export async function exigirSessaoPainel() {
  const sessao = await sessaoAtual(await headers());
  if (!sessao) redirect('/login');
  return sessao;
}
