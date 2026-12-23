import type { Pool } from 'pg';
import { lerDataCivil, projetarContrato } from '../../domain/contratos/calculo.ts';
import type { ParcelaProjetada, TermosContrato } from '../../domain/contratos/calculo.ts';
import { ErroNaoEncontrado } from '../erros.ts';

export type ResumoConsultaPublica = {
  estado: 'Quitado' | 'Em andamento';
  totalCentavos: number;
  totalPagoCentavos: number;
  saldoCentavos: number;
  quantidadeParcelas: number;
  primeiroVencimento: string;
};

export type PagamentoConsultaPublica = {
  valorCentavos: number;
  dataPagamento: string;
  estornado: boolean;
};

export type ConsultaPublicaContrato = {
  item: string;
  resumo: ResumoConsultaPublica;
  cronograma: ParcelaProjetada[];
  pagamentos: PagamentoConsultaPublica[];
};

const CODIGO_VALIDO = /^[A-Za-z0-9_-]{43}$/;

export function codigoDeConsultaBemFormado(codigo: string): boolean {
  return typeof codigo === 'string' && CODIGO_VALIDO.test(codigo);
}

function inteiroSeguro(valor: string): number {
  const inteiro = BigInt(valor);
  if (inteiro < 0n || inteiro > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Valor persistido fora do intervalo de inteiros seguros');
  }
  return Number(inteiro);
}

function termosDe(linha: {
  total_centavos: string;
  quantidade_parcelas: string;
  primeiro_vencimento: string;
}): TermosContrato {
  return {
    totalCentavos: inteiroSeguro(linha.total_centavos),
    quantidadeParcelas: inteiroSeguro(linha.quantidade_parcelas),
    primeiroVencimento: linha.primeiro_vencimento,
  };
}

export async function consultarContratoPorCodigo(
  pool: Pool,
  codigo: string,
  dataReferencia: string,
): Promise<ConsultaPublicaContrato> {
  lerDataCivil(dataReferencia, 'Data de referência');
  if (!codigoDeConsultaBemFormado(codigo)) {
    throw new ErroNaoEncontrado('Contrato não encontrado');
  }

  const cliente = await pool.connect();
  let emTransacao = false;
  try {
    await cliente.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    emTransacao = true;

    const { rows: [linha] } = await cliente.query<{
      id: string;
      item: string;
      total_centavos: string;
      quantidade_parcelas: string;
      primeiro_vencimento: string;
      total_pago: string;
    }>(`
      SELECT ct.id,
             ct.item,
             ct.total_centavos::text AS total_centavos,
             ct.quantidade_parcelas::text AS quantidade_parcelas,
             to_char(ct.primeiro_vencimento::timestamp, 'YYYY-MM-DD') AS primeiro_vencimento,
             coalesce((
               SELECT sum(p.valor_centavos)
                 FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
                WHERE p.contrato_id = ct.id AND e.pagamento_id IS NULL
             ), 0)::text AS total_pago
        FROM codigos_acesso ca
        JOIN contratos ct ON ct.id = ca.contrato_id
       WHERE ca.codigo = $1 AND ca.revogado_em IS NULL
    `, [codigo]);
    if (!linha) throw new ErroNaoEncontrado('Contrato não encontrado');

    const termos = termosDe(linha);
    const projecao = projetarContrato(termos, inteiroSeguro(linha.total_pago), dataReferencia);

    const { rows: pagamentosLinha } = await cliente.query<{
      valor_centavos: string;
      data_pagamento: string;
      estornado: boolean;
    }>(`
      SELECT p.valor_centavos::text AS valor_centavos,
             to_char(p.data_pagamento::timestamp, 'YYYY-MM-DD') AS data_pagamento,
             e.pagamento_id IS NOT NULL AS estornado
        FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
       WHERE p.contrato_id = $1
       ORDER BY p.registrado_em, p.id
    `, [linha.id]);

    await cliente.query('COMMIT');
    emTransacao = false;

    const pagamentos: PagamentoConsultaPublica[] = pagamentosLinha.map(pagamento => ({
      valorCentavos: inteiroSeguro(pagamento.valor_centavos),
      dataPagamento: pagamento.data_pagamento,
      estornado: pagamento.estornado,
    }));

    return {
      item: linha.item,
      resumo: {
        estado: projecao.estado,
        totalCentavos: projecao.totalCentavos,
        totalPagoCentavos: projecao.totalPagoCentavos,
        saldoCentavos: projecao.saldoCentavos,
        quantidadeParcelas: termos.quantidadeParcelas,
        primeiroVencimento: termos.primeiroVencimento,
      },
      cronograma: projecao.parcelas,
      pagamentos,
    };
  } catch (erro) {
    if (emTransacao) {
      await cliente.query('ROLLBACK').catch(() => undefined);
    }
    throw erro;
  } finally {
    cliente.release();
  }
}
