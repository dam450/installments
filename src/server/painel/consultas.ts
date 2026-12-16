import type { Pool } from 'pg';
import { lerDataCivil, projetarContrato } from '../../domain/contratos/calculo.ts';
import type { ContratoProjetado, TermosContrato } from '../../domain/contratos/calculo.ts';
import { ErroNaoEncontrado } from '../erros.ts';

export type DevedorPainel = {
  id: string;
  nome: string;
};

export type ResumoContratoPainel = {
  id: string;
  devedor: DevedorPainel;
  item: string;
  termos: TermosContrato;
  codigoAcessoAtivo: string | null;
  projecao: ContratoProjetado;
};

export type ListaPainel = {
  contratos: ResumoContratoPainel[];
};

export type RevisaoPainel = {
  id: number;
  devedorAnteriorId: string;
  devedorAnteriorNome: string;
  itemAnterior: string;
  totalCentavosAnterior: number;
  quantidadeParcelasAnterior: number;
  primeiroVencimentoAnterior: string;
  revisadoEm: string;
};

export type PagamentoPainel = {
  id: string;
  valorCentavos: number;
  dataPagamento: string;
  chaveIdempotencia: string;
  estornado: boolean;
  registradoEm: string;
  estornadoEm: string | null;
};

export type DetalheContratoPainel = {
  contrato: {
    id: string;
    devedor: DevedorPainel;
    item: string;
    termos: TermosContrato;
    codigoAcessoAtivo: string | null;
    criadoEm: string;
  };
  projecao: ContratoProjetado;
  revisoes: RevisaoPainel[];
  pagamentos: PagamentoPainel[];
};

function normalizarId(valor: string, campo: string): string {
  if (typeof valor !== 'string' || valor.length !== 36 || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(valor)) {
    throw new RangeError(`${campo} deve ser um UUID`);
  }
  return valor.toLowerCase();
}

function inteiroSeguro(valor: string): number {
  const inteiro = BigInt(valor);
  if (inteiro < 0n || inteiro > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Valor persistido fora do intervalo de inteiros seguros');
  }
  return Number(inteiro);
}

function dataReferenciaValida(data: string): string {
  lerDataCivil(data, 'Data de referência');
  return data;
}

function iso(valor: Date | string): string {
  return valor instanceof Date ? valor.toISOString() : new Date(valor).toISOString();
}

function isoOuNulo(valor: Date | string | null): string | null {
  return valor === null ? null : iso(valor);
}

const CAMPOS_CONTRATO = `
  ct.id,
  d.id AS devedor_id,
  d.nome AS devedor_nome,
  ct.item,
  ct.total_centavos::text AS total_centavos,
  ct.quantidade_parcelas::text AS quantidade_parcelas,
  to_char(ct.primeiro_vencimento::timestamp, 'YYYY-MM-DD') AS primeiro_vencimento,
  ca.codigo AS codigo_acesso_ativo,
  ct.criado_em
`;

const TOTAL_PAGO = `
  coalesce((
    SELECT sum(p.valor_centavos)
      FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
     WHERE p.contrato_id = ct.id AND e.pagamento_id IS NULL
  ), 0)::text AS total_pago
`;

type ContratoLinha = {
  id: string;
  devedor_id: string;
  devedor_nome: string;
  item: string;
  total_centavos: string;
  quantidade_parcelas: string;
  primeiro_vencimento: string;
  codigo_acesso_ativo: string | null;
  criado_em: Date;
  total_pago?: string;
};

function termosDe(linha: ContratoLinha): TermosContrato {
  return {
    totalCentavos: inteiroSeguro(linha.total_centavos),
    quantidadeParcelas: inteiroSeguro(linha.quantidade_parcelas),
    primeiroVencimento: linha.primeiro_vencimento,
  };
}

export async function listarDevedoresPainel(pool: Pool): Promise<DevedorPainel[]> {
  const { rows } = await pool.query<{ id: string; nome: string }>(`
    SELECT id, nome FROM devedores ORDER BY nome, id
  `);
  return rows;
}

export async function listarPainel(pool: Pool, dataReferencia: string): Promise<ListaPainel> {
  const referencia = dataReferenciaValida(dataReferencia);
  const { rows } = await pool.query<ContratoLinha>(`
    SELECT ${CAMPOS_CONTRATO}, ${TOTAL_PAGO}
      FROM contratos ct
      JOIN devedores d ON d.id = ct.devedor_id
      LEFT JOIN codigos_acesso ca ON ca.contrato_id = ct.id AND ca.revogado_em IS NULL
     ORDER BY ct.criado_em DESC, ct.id
  `);
  return {
    contratos: rows.map(linha => {
      const termos = termosDe(linha);
      return {
        id: linha.id,
        devedor: { id: linha.devedor_id, nome: linha.devedor_nome },
        item: linha.item,
        termos,
        codigoAcessoAtivo: linha.codigo_acesso_ativo ?? null,
        projecao: projetarContrato(termos, inteiroSeguro(linha.total_pago ?? '0'), referencia),
      };
    }),
  };
}

export async function obterDetalheContrato(
  pool: Pool,
  contratoId: string,
  dataReferencia: string,
): Promise<DetalheContratoPainel> {
  const id = normalizarId(contratoId, 'Contrato');
  const referencia = dataReferenciaValida(dataReferencia);
  const { rows: [linha] } = await pool.query<ContratoLinha>(`
    SELECT ${CAMPOS_CONTRATO}, ${TOTAL_PAGO}
      FROM contratos ct
      JOIN devedores d ON d.id = ct.devedor_id
      LEFT JOIN codigos_acesso ca ON ca.contrato_id = ct.id AND ca.revogado_em IS NULL
     WHERE ct.id = $1
  `, [id]);
  if (!linha) throw new ErroNaoEncontrado('Contrato não encontrado');
  const termos = termosDe(linha);

  const { rows: revisoesLinha } = await pool.query<{
    id: string;
    devedor_anterior_id: string;
    devedor_anterior_nome: string;
    item_anterior: string;
    total_centavos_anterior: string;
    quantidade_parcelas_anterior: string;
    primeiro_vencimento_anterior: string;
    revisado_em: Date;
  }>(`
    SELECT r.id::text AS id,
           r.devedor_id_anterior AS devedor_anterior_id,
           d.nome AS devedor_anterior_nome,
           r.item_anterior,
           r.total_centavos_anterior::text AS total_centavos_anterior,
           r.quantidade_parcelas_anterior::text AS quantidade_parcelas_anterior,
           to_char(r.primeiro_vencimento_anterior::timestamp, 'YYYY-MM-DD') AS primeiro_vencimento_anterior,
           r.revisado_em
      FROM revisoes_contrato r
      JOIN devedores d ON d.id = r.devedor_id_anterior
     WHERE r.contrato_id = $1
     ORDER BY r.id
  `, [id]);

  const { rows: pagamentosLinha } = await pool.query<{
    id: string;
    valor_centavos: string;
    data_pagamento: string;
    chave_idempotencia: string;
    estornado: boolean;
    registrado_em: Date;
    estornado_em: Date | null;
  }>(`
    SELECT p.id,
           p.valor_centavos::text AS valor_centavos,
           to_char(p.data_pagamento::timestamp, 'YYYY-MM-DD') AS data_pagamento,
           p.chave_idempotencia,
           e.pagamento_id IS NOT NULL AS estornado,
           p.registrado_em,
           e.estornado_em
      FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
     WHERE p.contrato_id = $1
     ORDER BY p.registrado_em, p.id
  `, [id]);

  const revisoes: RevisaoPainel[] = revisoesLinha.map(linhaRevisao => ({
    id: inteiroSeguro(linhaRevisao.id),
    devedorAnteriorId: linhaRevisao.devedor_anterior_id,
    devedorAnteriorNome: linhaRevisao.devedor_anterior_nome,
    itemAnterior: linhaRevisao.item_anterior,
    totalCentavosAnterior: inteiroSeguro(linhaRevisao.total_centavos_anterior),
    quantidadeParcelasAnterior: inteiroSeguro(linhaRevisao.quantidade_parcelas_anterior),
    primeiroVencimentoAnterior: linhaRevisao.primeiro_vencimento_anterior,
    revisadoEm: iso(linhaRevisao.revisado_em),
  }));

  const pagamentos: PagamentoPainel[] = pagamentosLinha.map(pagamento => ({
    id: pagamento.id,
    valorCentavos: inteiroSeguro(pagamento.valor_centavos),
    dataPagamento: pagamento.data_pagamento,
    chaveIdempotencia: pagamento.chave_idempotencia,
    estornado: pagamento.estornado,
    registradoEm: iso(pagamento.registrado_em),
    estornadoEm: isoOuNulo(pagamento.estornado_em),
  }));

  return {
    contrato: {
      id: linha.id,
      devedor: { id: linha.devedor_id, nome: linha.devedor_nome },
      item: linha.item,
      termos,
      codigoAcessoAtivo: linha.codigo_acesso_ativo ?? null,
      criadoEm: iso(linha.criado_em),
    },
    projecao: projetarContrato(termos, inteiroSeguro(linha.total_pago ?? '0'), referencia),
    revisoes,
    pagamentos,
  };
}
