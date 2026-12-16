'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { isAPIError } from 'better-auth/api';
import type { EstadoAcao } from '../_componentes/estado-acao.ts';
import { obterAuth } from '../../server/runtime.ts';

export async function entrarAction(_anterior: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const email = formData.get('email');
  const senha = formData.get('senha');
  if (typeof email !== 'string' || !email.trim() || typeof senha !== 'string' || !senha) {
    return { erro: 'Informe e-mail e senha.' };
  }
  try {
    await obterAuth().api.signInEmail({
      body: { email: email.trim().toLowerCase(), password: senha },
      headers: await headers(),
    });
  } catch (erro) {
    if (isAPIError(erro) && (erro.status === 401 || erro.body?.code === 'INVALID_EMAIL_OR_PASSWORD')) {
      return { erro: 'E-mail ou senha inválidos.' };
    }
    return { erro: 'Não foi possível concluir a operação.' };
  }
  redirect('/painel');
}
