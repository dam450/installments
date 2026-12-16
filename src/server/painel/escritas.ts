import type { Pool } from 'pg';
import type { criarAuth } from '../auth.ts';
import { emTransacao } from '../db/pool.ts';
import { registrarPagamento, estornarPagamento } from '../contratos/pagamentos.ts';
import type { DadosPagamento, PagamentoRegistrado } from '../contratos/pagamentos.ts';
import { criarContrato, criarDevedor, gerarCodigo, revisarContrato } from '../contratos/servico.ts';
import type { ContratoCadastrado, DadosContrato } from '../contratos/servico.ts';
import { ErroConflito, ErroNaoEncontrado } from '../erros.ts';

export type AuthPainel = ReturnType<typeof criarAuth>;

export type ContextoPainel = {
  pool: Pool;
  auth: AuthPainel;
  headers: Headers;
};

export class ErroNaoAutenticado extends Error {
  constructor() {
    super('Sessão ausente ou inválida');
    this.name = 'ErroNaoAutenticado';
  }
}

export async function exigirSessao(contexto: ContextoPainel): Promise<void> {
  const sessao = await contexto.auth.api.getSession({ headers: contexto.headers });
  if (!sessao) throw new ErroNaoAutenticado();
}

function normalizarId(valor: string, campo: string): string {
  if (typeof valor !== 'string' || valor.length !== 36 || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(valor)) {
    throw new RangeError(`${campo} deve ser um UUID`);
  }
  return valor.toLowerCase();
}

export async function criarDevedorPainel(contexto: ContextoPainel, nome: string): Promise<{ id: string; nome: string }> {
  await exigirSessao(contexto);
  return criarDevedor(contexto.pool, nome);
}

export async function criarContratoPainel(
  contexto: ContextoPainel,
  dados: DadosContrato,
  dataReferencia: string,
): Promise<ContratoCadastrado> {
  await exigirSessao(contexto);
  return criarContrato(contexto.pool, dados, dataReferencia);
}

export async function revisarContratoPainel(
  contexto: ContextoPainel,
  contratoId: string,
  dados: DadosContrato,
  dataReferencia: string,
): Promise<ContratoCadastrado> {
  await exigirSessao(contexto);
  return revisarContrato(contexto.pool, contratoId, dados, dataReferencia);
}

export async function registrarPagamentoPainel(
  contexto: ContextoPainel,
  contratoId: string,
  dados: DadosPagamento,
  dataReferencia: string,
): Promise<PagamentoRegistrado> {
  await exigirSessao(contexto);
  return registrarPagamento(contexto.pool, contratoId, dados, dataReferencia);
}

export async function estornarPagamentoPainel(
  contexto: ContextoPainel,
  contratoId: string,
  pagamentoId: string,
  dataReferencia: string,
): Promise<PagamentoRegistrado> {
  await exigirSessao(contexto);
  return estornarPagamento(contexto.pool, contratoId, pagamentoId, dataReferencia);
}

export type LinkRegenerado = {
  contratoId: string;
  codigoAcesso: string;
  substituiuCodigo: boolean;
};

export async function regenerarLinkPainel(contexto: ContextoPainel, contratoId: string): Promise<LinkRegenerado> {
  await exigirSessao(contexto);
  const id = normalizarId(contratoId, 'Contrato');
  return emTransacao(contexto.pool, async client => {
    const { rows: [contrato] } = await client.query<{ id: string }>(
      'SELECT id FROM contratos WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (!contrato) throw new ErroNaoEncontrado('Contrato não encontrado');
    const { rowCount } = await client.query(`
      UPDATE codigos_acesso SET revogado_em = clock_timestamp()
       WHERE contrato_id = $1 AND revogado_em IS NULL
    `, [id]);
    const revogados = rowCount ?? 0;
    if (revogados > 1) throw new ErroConflito('Contrato com mais de um código de acesso ativo');
    const codigoAcesso = await gerarCodigo(client, id);
    return { contratoId: id, codigoAcesso, substituiuCodigo: revogados === 1 };
  });
}
