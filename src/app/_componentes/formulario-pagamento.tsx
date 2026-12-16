'use client';

import { useActionState, useEffect, useId, useState } from 'react';
import type { AcaoFormulario } from './formulario-acao.tsx';
import type { EstadoAcao } from './estado-acao.ts';

export function FormularioPagamento({
  acao,
  contratoId,
  chaveInicial,
  hoje,
}: {
  acao: AcaoFormulario;
  contratoId: string;
  chaveInicial: string;
  hoje: string;
}) {
  const [estado, despachar, pendente] = useActionState<EstadoAcao, FormData>(acao, null);
  const [chave, setChave] = useState(chaveInicial);
  const idErro = useId();
  const campoComErro = estado?.erro ? estado.campo : undefined;

  useEffect(() => {
    if (estado?.novaChaveIdempotencia) setChave(estado.novaChaveIdempotencia);
  }, [estado]);

  return (
    <form action={despachar} className="formulario">
      <input type="hidden" name="contratoId" value={contratoId} />
      <input type="hidden" name="chaveIdempotencia" value={chave} />
      <label>
        Valor (R$)
        <input
          name="valor"
          type="text"
          inputMode="decimal"
          placeholder="250,00"
          required
          autoComplete="off"
          aria-invalid={campoComErro === 'valor' ? true : undefined}
          aria-describedby={campoComErro === 'valor' ? idErro : undefined}
        />
      </label>
      <label>
        Data do pagamento
        <input
          name="dataPagamento"
          type="date"
          defaultValue={hoje}
          max={hoje}
          required
          aria-invalid={campoComErro === 'dataPagamento' ? true : undefined}
          aria-describedby={campoComErro === 'dataPagamento' ? idErro : undefined}
        />
      </label>
      <p className="texto-secundario">
        Pagamentos parciais e antecipados são permitidos. O valor é alocado em ordem de parcela.
      </p>
      {estado?.erro ? (
        <p id={idErro} role="alert" aria-live="assertive" className="mensagem erro">{estado.erro}</p>
      ) : null}
      {estado?.sucesso ? <p role="status" aria-live="polite" className="mensagem sucesso">{estado.sucesso}</p> : null}
      <button type="submit" disabled={pendente} className="primaria">
        {pendente ? 'Enviando…' : 'Registrar pagamento'}
      </button>
    </form>
  );
}
