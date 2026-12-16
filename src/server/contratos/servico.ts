import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { projetarContrato } from '../../domain/contratos/calculo.ts';
import type { ContratoProjetado, TermosContrato } from '../../domain/contratos/calculo.ts';
import { emTransacao } from '../db/pool.ts';
import { ErroConflito, ErroNaoEncontrado } from '../erros.ts';

export type DadosContrato = { devedorId: string; item: string; termos: TermosContrato };

export type ContratoCadastrado = DadosContrato & {
  id: string;
  codigoAcesso: string;
  projecao: ContratoProjetado;
};

function textoObrigatorio(valor: string, campo: string): string {
  if (typeof valor !== 'string' || !valor.trim() || valor.includes('\0')) {
    throw new RangeError(`${campo} deve conter texto válido e não pode estar em branco`);
  }
  return valor.trim();
}

function normalizarId(valor: string, campo: string): string {
  if (typeof valor !== 'string' || valor.length !== 36 || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(valor)) {
    throw new RangeError(`${campo} deve ser um UUID`);
  }
  return valor.toLowerCase();
}

function normalizarDados(dados: DadosContrato): DadosContrato {
  const { totalCentavos, quantidadeParcelas, primeiroVencimento } = dados.termos;
  return {
    devedorId: normalizarId(dados.devedorId, 'Devedor'),
    item: textoObrigatorio(dados.item, 'Item'),
    termos: { totalCentavos, quantidadeParcelas, primeiroVencimento },
  };
}

function valores(dados: DadosContrato) {
  const { totalCentavos, quantidadeParcelas, primeiroVencimento } = dados.termos;
  return [dados.devedorId, dados.item, String(totalCentavos), String(quantidadeParcelas), primeiroVencimento];
}

export async function gerarCodigo(client: PoolClient, contratoId: string): Promise<string> {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const codigo = randomBytes(32).toString('base64url');
    const { rowCount } = await client.query(`
      INSERT INTO codigos_acesso (codigo, contrato_id) VALUES ($1, $2)
      ON CONFLICT (codigo) DO NOTHING
    `, [codigo, contratoId]);
    if (rowCount === 1) return codigo;
  }
  throw new Error('Não foi possível gerar um código de acesso único');
}

export async function criarDevedor(pool: Pool, nome: string): Promise<{ id: string; nome: string }> {
  const { rows: [devedor] } = await pool.query<{ id: string; nome: string }>(`
    INSERT INTO devedores (nome) VALUES ($1) RETURNING id, nome
  `, [textoObrigatorio(nome, 'Nome')]);
  return devedor;
}

export async function criarContrato(pool: Pool, dados: DadosContrato, dataReferencia: string): Promise<ContratoCadastrado> {
  const entrada = normalizarDados(dados);
  const projecao = projetarContrato(entrada.termos, 0, dataReferencia);
  return emTransacao(pool, async client => {
    const { rows: [{ id }] } = await client.query<{ id: string }>(`
      INSERT INTO contratos (devedor_id, item, total_centavos, quantidade_parcelas, primeiro_vencimento)
      VALUES ($1, $2, $3, $4, $5) RETURNING id
    `, valores(entrada));
    const codigoAcesso = await gerarCodigo(client, id);
    return { ...entrada, id, codigoAcesso, projecao };
  });
}

type ContratoGravado = {
  devedor_id: string;
  item: string;
  total_centavos: string;
  quantidade_parcelas: string;
  primeiro_vencimento: string;
};

function inteiroSeguro(valor: string): number {
  const inteiro = BigInt(valor);
  if (inteiro < 0n || inteiro > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Valor persistido fora do intervalo de inteiros seguros');
  }
  return Number(inteiro);
}

export async function revisarContrato(pool: Pool, contratoId: string, dados: DadosContrato, dataReferencia: string): Promise<ContratoCadastrado> {
  const id = normalizarId(contratoId, 'Contrato');
  const entrada = normalizarDados(dados);
  const { termos } = entrada;
  return emTransacao(pool, async client => {
    // Pagamentos e estornos devem adquirir o mesmo bloqueio antes de ler ou escrever.
    const { rows: [anterior] } = await client.query<ContratoGravado>(`
      SELECT devedor_id, item, total_centavos::text, quantidade_parcelas::text,
             to_char(primeiro_vencimento::timestamp, 'YYYY-MM-DD') AS primeiro_vencimento
        FROM contratos WHERE id = $1 FOR UPDATE
    `, [id]);
    if (!anterior) throw new ErroNaoEncontrado('Contrato não encontrado');

    const { rows: [pagamentos] } = await client.query<{ tem_pagamentos: boolean; total_pago: string }>(`
      SELECT count(*) > 0 AS tem_pagamentos,
             coalesce(sum(p.valor_centavos) FILTER (WHERE e.pagamento_id IS NULL), 0)::text AS total_pago
        FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
       WHERE p.contrato_id = $1
    `, [id]);
    const trocouDevedor = anterior.devedor_id !== entrada.devedorId;
    if (trocouDevedor && pagamentos.tem_pagamentos) {
      throw new ErroConflito('Não é permitido trocar o devedor após um pagamento registrado');
    }
    const totalPago = inteiroSeguro(pagamentos.total_pago);
    if (Number.isSafeInteger(termos.totalCentavos) && termos.totalCentavos > 0 && termos.totalCentavos < totalPago) {
      throw new RangeError('Novo total inferior ao valor já pago');
    }
    const projecao = projetarContrato(termos, totalPago, dataReferencia);
    const alterado = trocouDevedor || anterior.item !== entrada.item
      || inteiroSeguro(anterior.total_centavos) !== termos.totalCentavos
      || inteiroSeguro(anterior.quantidade_parcelas) !== termos.quantidadeParcelas
      || anterior.primeiro_vencimento !== termos.primeiroVencimento;

    if (alterado) {
      await client.query(`
        INSERT INTO revisoes_contrato (contrato_id, devedor_id_anterior, item_anterior, total_centavos_anterior,
                                      quantidade_parcelas_anterior, primeiro_vencimento_anterior)
        SELECT id, devedor_id, item, total_centavos, quantidade_parcelas, primeiro_vencimento
          FROM contratos WHERE id = $1
      `, [id]);
      await client.query(`
        UPDATE contratos SET devedor_id = $1, item = $2, total_centavos = $3,
                             quantidade_parcelas = $4, primeiro_vencimento = $5
         WHERE id = $6
      `, [...valores(entrada), id]);
    }

    let codigoAcesso: string;
    if (trocouDevedor) {
      const { rowCount } = await client.query(`
        UPDATE codigos_acesso SET revogado_em = clock_timestamp()
         WHERE contrato_id = $1 AND revogado_em IS NULL
      `, [id]);
      if (rowCount !== null && rowCount > 1) throw new ErroConflito('Contrato com mais de um código de acesso ativo');
      if (rowCount !== 1) throw new ErroConflito('Contrato sem código de acesso ativo');
      codigoAcesso = await gerarCodigo(client, id);
    } else {
      const { rows: [ativo] } = await client.query<{ codigo: string }>(`
        SELECT codigo FROM codigos_acesso WHERE contrato_id = $1 AND revogado_em IS NULL FOR UPDATE
      `, [id]);
      if (!ativo) throw new ErroConflito('Contrato sem código de acesso ativo');
      codigoAcesso = ativo.codigo;
    }
    return { ...entrada, id, codigoAcesso, projecao };
  });
}
