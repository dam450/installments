import type { Pool, PoolClient } from 'pg';
import { projetarContrato } from '../../domain/contratos/calculo.ts';
import type { ContratoProjetado, TermosContrato } from '../../domain/contratos/calculo.ts';
import { emTransacao } from '../db/pool.ts';

export type DadosPagamento = {
  valorCentavos: number;
  dataPagamento: string;
  chaveIdempotencia: string;
};

export type PagamentoRegistrado = {
  id: string;
  contratoId: string;
  valorCentavos: number;
  dataPagamento: string;
  chaveIdempotencia: string;
  estornado: boolean;
  projecao: ContratoProjetado;
};

function normalizarId(valor: string, campo: string): string {
  if (typeof valor !== 'string' || valor.length !== 36 || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(valor)) {
    throw new RangeError(`${campo} deve ser um UUID`);
  }
  return valor.toLowerCase();
}

function diasNoMes(ano: number, mes: number): number {
  if (mes === 2) {
    return ano % 4 === 0 && (ano % 100 !== 0 || ano % 400 === 0) ? 29 : 28;
  }
  return mes === 4 || mes === 6 || mes === 9 || mes === 11 ? 30 : 31;
}

function validarDataCivil(data: string, campo: string): string {
  if (typeof data !== 'string' || data.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(data)) {
    throw new RangeError(`${campo} deve estar no formato YYYY-MM-DD`);
  }
  const ano = Number(data.slice(0, 4));
  const mes = Number(data.slice(5, 7));
  const dia = Number(data.slice(8, 10));
  if (ano === 0 || mes < 1 || mes > 12 || dia < 1 || dia > diasNoMes(ano, mes)) {
    throw new RangeError(`${campo} inválida`);
  }
  return data;
}

function normalizarPagamento(dados: DadosPagamento, dataReferencia: string) {
  const { valorCentavos, dataPagamento, chaveIdempotencia } = dados;
  if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0) {
    throw new RangeError('Valor do pagamento deve ser um inteiro positivo em centavos');
  }
  const data = validarDataCivil(dataPagamento, 'Data do pagamento');
  const referencia = validarDataCivil(dataReferencia, 'Data de referência');
  if (data > referencia) {
    throw new RangeError('Data do pagamento não pode ser futura');
  }
  if (typeof chaveIdempotencia !== 'string' || !chaveIdempotencia.trim() || chaveIdempotencia.includes('\0')) {
    throw new RangeError('Chave de idempotência deve conter texto válido e não pode estar em branco');
  }
  return {
    valorCentavos,
    dataPagamento: data,
    chaveIdempotencia: chaveIdempotencia.trim(),
  };
}

type ContratoGravado = {
  total_centavos: string;
  quantidade_parcelas: string;
  primeiro_vencimento: string;
};

type PagamentoGravado = {
  id: string;
  valor_centavos: string;
  data_pagamento: string;
  chave_idempotencia: string;
  estornado: boolean;
};

function inteiroSeguro(valor: string): number {
  const inteiro = BigInt(valor);
  if (inteiro < 0n || inteiro > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Valor persistido fora do intervalo de inteiros seguros');
  }
  return Number(inteiro);
}

function termosDe(contrato: ContratoGravado): TermosContrato {
  return {
    totalCentavos: inteiroSeguro(contrato.total_centavos),
    quantidadeParcelas: inteiroSeguro(contrato.quantidade_parcelas),
    primeiroVencimento: contrato.primeiro_vencimento,
  };
}

function pagamentoDe(contratoId: string, gravado: PagamentoGravado, projecao: ContratoProjetado): PagamentoRegistrado {
  return {
    id: gravado.id,
    contratoId,
    valorCentavos: inteiroSeguro(gravado.valor_centavos),
    dataPagamento: gravado.data_pagamento,
    chaveIdempotencia: gravado.chave_idempotencia,
    estornado: gravado.estornado,
    projecao,
  };
}

async function bloquearContrato(client: PoolClient, id: string): Promise<ContratoGravado> {
  const { rows: [contrato] } = await client.query<ContratoGravado>(`
    SELECT total_centavos::text, quantidade_parcelas::text,
           to_char(primeiro_vencimento::timestamp, 'YYYY-MM-DD') AS primeiro_vencimento
      FROM contratos WHERE id = $1 FOR UPDATE
  `, [id]);
  if (!contrato) throw new Error('Contrato não encontrado');
  return contrato;
}

async function totalPagoDoContrato(client: PoolClient, contratoId: string): Promise<number> {
  const { rows: [total] } = await client.query<{ total_pago: string }>(`
    SELECT coalesce(sum(p.valor_centavos) FILTER (WHERE e.pagamento_id IS NULL), 0)::text AS total_pago
      FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
     WHERE p.contrato_id = $1
  `, [contratoId]);
  return inteiroSeguro(total.total_pago);
}

const CAMPOS_PAGAMENTO = `
  p.id, p.valor_centavos::text AS valor_centavos,
  to_char(p.data_pagamento::timestamp, 'YYYY-MM-DD') AS data_pagamento,
  p.chave_idempotencia, e.pagamento_id IS NOT NULL AS estornado
`;

export async function registrarPagamento(
  pool: Pool,
  contratoId: string,
  dados: DadosPagamento,
  dataReferencia: string,
): Promise<PagamentoRegistrado> {
  const id = normalizarId(contratoId, 'Contrato');
  const entrada = normalizarPagamento(dados, dataReferencia);
  return emTransacao(pool, async client => {
    const contrato = await bloquearContrato(client, id);
    const termos = termosDe(contrato);

    const { rows: [existente] } = await client.query<PagamentoGravado>(`
      SELECT ${CAMPOS_PAGAMENTO}
        FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
       WHERE p.contrato_id = $1 AND p.chave_idempotencia = $2
    `, [id, entrada.chaveIdempotencia]);
    if (existente) {
      if (inteiroSeguro(existente.valor_centavos) !== entrada.valorCentavos
        || existente.data_pagamento !== entrada.dataPagamento) {
        throw new Error('Chave de idempotência já utilizada com dados diferentes');
      }
      const totalPago = await totalPagoDoContrato(client, id);
      return pagamentoDe(id, existente, projetarContrato(termos, totalPago, dataReferencia));
    }

    const totalPago = await totalPagoDoContrato(client, id);
    if (entrada.valorCentavos > termos.totalCentavos - totalPago) {
      throw new Error('Valor do pagamento excede o saldo do contrato');
    }

    const { rows: [inserido] } = await client.query<PagamentoGravado>(`
      INSERT INTO pagamentos (contrato_id, valor_centavos, data_pagamento, chave_idempotencia)
      VALUES ($1, $2, $3, $4)
      RETURNING id, valor_centavos::text AS valor_centavos,
                to_char(data_pagamento::timestamp, 'YYYY-MM-DD') AS data_pagamento,
                chave_idempotencia
    `, [id, String(entrada.valorCentavos), entrada.dataPagamento, entrada.chaveIdempotencia]);
    const gravado: PagamentoGravado = { ...inserido, estornado: false };
    return pagamentoDe(id, gravado, projetarContrato(termos, totalPago + entrada.valorCentavos, dataReferencia));
  });
}

export async function estornarPagamento(
  pool: Pool,
  contratoId: string,
  pagamentoId: string,
  dataReferencia: string,
): Promise<PagamentoRegistrado> {
  const contratoNormalizado = normalizarId(contratoId, 'Contrato');
  const pagamentoNormalizado = normalizarId(pagamentoId, 'Pagamento');
  const referencia = validarDataCivil(dataReferencia, 'Data de referência');
  return emTransacao(pool, async client => {
    const contrato = await bloquearContrato(client, contratoNormalizado);
    const { rows: [pagamento] } = await client.query<PagamentoGravado>(`
      SELECT ${CAMPOS_PAGAMENTO}
        FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
       WHERE p.id = $1 AND p.contrato_id = $2
    `, [pagamentoNormalizado, contratoNormalizado]);
    if (!pagamento) throw new Error('Pagamento não encontrado');
    if (pagamento.estornado) throw new Error('Pagamento já estornado');

    await client.query('INSERT INTO estornos (pagamento_id) VALUES ($1)', [pagamentoNormalizado]);
    const totalPago = await totalPagoDoContrato(client, contratoNormalizado);
    const projecao = projetarContrato(termosDe(contrato), totalPago, referencia);
    return pagamentoDe(contratoNormalizado, { ...pagamento, estornado: true }, projecao);
  });
}
