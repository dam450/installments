'use client';

import { useActionState } from 'react';
import type { ReactNode } from 'react';
import type { EstadoAcao } from './estado-acao.ts';

export type AcaoFormulario = (estado: EstadoAcao, formData: FormData) => Promise<EstadoAcao>;

export function FormularioAcao({
  acao,
  children,
  rotulo,
  variante,
  confirmacao,
}: {
  acao: AcaoFormulario;
  children?: ReactNode;
  rotulo: string;
  variante?: 'secundaria' | 'perigo';
  confirmacao?: string;
}) {
  const [estado, despachar, pendente] = useActionState(acao, null);
  return (
    <form
      action={despachar}
      className="formulario"
      onSubmit={confirmacao ? evento => {
        if (!window.confirm(confirmacao)) evento.preventDefault();
      } : undefined}
    >
      {children}
      {estado?.erro ? <p role="alert" aria-live="assertive" className="mensagem erro">{estado.erro}</p> : null}
      {estado?.sucesso ? <p role="status" aria-live="polite" className="mensagem sucesso">{estado.sucesso}</p> : null}
      <button type="submit" disabled={pendente} className={variante ?? 'primaria'}>
        {pendente ? 'Enviando…' : rotulo}
      </button>
    </form>
  );
}
