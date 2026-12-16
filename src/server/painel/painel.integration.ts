import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Pool } from 'pg';
import { criarAuth, provisionarAdministrador } from '../auth.ts';
import { criarPool } from '../db/pool.ts';
import { migrarBanco } from '../db/migracoes.ts';
import {
  ErroNaoAutenticado,
  criarContratoPainel,
  criarDevedorPainel,
  estornarPagamentoPainel,
  regenerarLinkPainel,
  registrarPagamentoPainel,
  revisarContratoPainel,
} from './escritas.ts';
import { listarPainel, obterDetalheContrato } from './consultas.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url?.trim()) throw new Error('Defina TEST_DATABASE_URL para rodar os testes de integração.');
const admin = criarPool(url);

const baseURL = 'http://localhost:3000';
const secret = 'segredo-de-teste-com-pelo-menos-32-caracteres';
const administrador = {
  nome: 'Administradora',
  email: 'admin@example.com',
  senha: 'senha-forte-de-teste',
};
const referencia = '2028-02-01';
const termos = { totalCentavos: 10000, quantidadeParcelas: 3, primeiroVencimento: '2028-01-31' };

let banco: Awaited<ReturnType<typeof bancoIsolado>>;
let pool: Pool;
let auth: ReturnType<typeof criarAuth>;
let cabecalhosValidos: Headers;

async function bancoIsolado(connectionString: string) {
  // O identificador é gerado internamente e contém apenas letras, dígitos e _.
  const schema = `stage4_painel_${randomUUID().replaceAll('-', '')}`;
  const urlIsolada = new URL(connectionString);
  urlIsolada.searchParams.set('options', `-c search_path=${schema} -c DateStyle=SQL,DMY -c statement_timeout=15000`);
  urlIsolada.searchParams.set('application_name', schema);
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = criarPool(urlIsolada.href);
  return {
    schema,
    pool,
    limpar: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    },
  };
}

function cookiesDoCabecalho(resposta: Response): string {
  return resposta.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
}

async function entrar(email = administrador.email, senha = administrador.senha) {
  const resposta = await auth.handler(new Request(`${baseURL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseURL },
    body: JSON.stringify({ email, password: senha }),
  }));
  assert.equal(resposta.status, 200);
  return cookiesDoCabecalho(resposta);
}

function contexto(headers: Headers) {
  return { pool, auth, headers };
}

before(async () => {
  banco = await bancoIsolado(url);
  pool = banco.pool;
  await migrarBanco(pool);
  await provisionarAdministrador(pool, administrador);
  auth = criarAuth(pool, { secret, baseURL });
  cabecalhosValidos = new Headers({ cookie: await entrar() });
});

after(async () => {
  try {
    await banco?.limpar();
  } finally {
    await admin.end();
  }
});

async function cadastrarContrato(nomeDevedor = 'Ana', itens = termos) {
  const devedor = await criarDevedorPainel(contexto(cabecalhosValidos), nomeDevedor);
  return criarContratoPainel(contexto(cabecalhosValidos), {
    devedorId: devedor.id,
    item: 'Bicicleta',
    termos: itens,
  }, referencia);
}

test('sessão ausente ou inválida não executa nenhuma escrita do painel', async () => {
  const devedor = await criarDevedorPainel(contexto(cabecalhosValidos), 'Base');
  const contrato = await criarContratoPainel(contexto(cabecalhosValidos), {
    devedorId: devedor.id,
    item: 'Base',
    termos,
  }, referencia);
  const pagamento = await registrarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, {
    valorCentavos: 3000,
    dataPagamento: '2028-01-15',
    chaveIdempotencia: `base-${randomUUID()}`,
  }, referencia);

  const antes = await obterDetalheContrato(pool, contrato.id, referencia);
  const devedoresAntes = (await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM devedores')).rows[0].total;
  const contratosAntes = (await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM contratos')).rows[0].total;
  const pagamentosAntes = (await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM pagamentos')).rows[0].total;

  const cenarios = [
    new Headers(),
    new Headers({ cookie: 'better-auth.session_token=invalido' }),
  ];
  for (const headers of cenarios) {
    const ctx = contexto(headers);
    await assert.rejects(criarDevedorPainel(ctx, 'Invasor'), ErroNaoAutenticado);
    await assert.rejects(criarContratoPainel(ctx, {
      devedorId: devedor.id,
      item: 'Invasor',
      termos: { ...termos, totalCentavos: 5000 },
    }, referencia), ErroNaoAutenticado);
    await assert.rejects(revisarContratoPainel(ctx, contrato.id, {
      devedorId: devedor.id,
      item: 'Revisado por invasor',
      termos: { ...termos, totalCentavos: 20000 },
    }, referencia), ErroNaoAutenticado);
    await assert.rejects(registrarPagamentoPainel(ctx, contrato.id, {
      valorCentavos: 1000,
      dataPagamento: '2028-01-20',
      chaveIdempotencia: `invasor-${randomUUID()}`,
    }, referencia), ErroNaoAutenticado);
    await assert.rejects(estornarPagamentoPainel(ctx, contrato.id, pagamento.id, referencia), ErroNaoAutenticado);
    await assert.rejects(regenerarLinkPainel(ctx, contrato.id), ErroNaoAutenticado);
  }

  const detalheDepois = await obterDetalheContrato(pool, contrato.id, referencia);
  assert.deepEqual(detalheDepois, antes);
  assert.equal((await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM devedores')).rows[0].total, devedoresAntes);
  assert.equal((await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM contratos')).rows[0].total, contratosAntes);
  assert.equal((await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM pagamentos')).rows[0].total, pagamentosAntes);
  assert.equal((await pool.query('SELECT count(*)::text AS total FROM estornos')).rows[0].total, '0');
  assert.equal(await auth.api.getSession({ headers: cenarios[0] }), null);
});

test('fluxo do painel paga parcialmente, antecipa, quita, estorna e recalcula o estado a partir do banco', async () => {
  const contrato = await cadastrarContrato('Fluxo');
  assert.deepEqual(contrato.projecao.parcelas.map(p => [p.numero, p.valorCentavos, p.estado]), [
    [1, 3333, 'Atrasada'], [2, 3333, 'Em aberto'], [3, 3334, 'Em aberto'],
  ]);

  const parcial = await registrarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, {
    valorCentavos: 3333,
    dataPagamento: '2028-01-20',
    chaveIdempotencia: `parcial-${randomUUID()}`,
  }, referencia);
  assert.equal(parcial.projecao.saldoCentavos, 6667);
  assert.deepEqual(parcial.projecao.parcelas.map(p => p.estado), ['Paga', 'Em aberto', 'Em aberto']);

  const antecipado = await registrarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, {
    valorCentavos: 3333,
    dataPagamento: '2028-01-25',
    chaveIdempotencia: `antecipado-${randomUUID()}`,
  }, referencia);
  assert.deepEqual(antecipado.projecao.parcelas.map(p => p.estado), ['Paga', 'Paga', 'Em aberto']);

  const quitacao = await registrarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, {
    valorCentavos: 3334,
    dataPagamento: '2028-01-30',
    chaveIdempotencia: `quitacao-${randomUUID()}`,
  }, referencia);
  assert.equal(quitacao.projecao.estado, 'Quitado');
  assert.equal(quitacao.projecao.saldoCentavos, 0);

  const estorno = await estornarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, quitacao.id, referencia);
  assert.equal(estorno.estornado, true);
  assert.equal(estorno.projecao.estado, 'Em andamento');
  assert.equal(estorno.projecao.saldoCentavos, 3334);
  assert.deepEqual(estorno.projecao.parcelas.map(p => p.estado), ['Paga', 'Paga', 'Em aberto']);

  const detalhe = await obterDetalheContrato(pool, contrato.id, referencia);
  assert.equal(detalhe.contrato.codigoAcessoAtivo, contrato.codigoAcesso);
  assert.equal(detalhe.projecao.totalPagoCentavos, 6666);
  assert.equal(detalhe.projecao.saldoCentavos, 3334);
  assert.equal(detalhe.pagamentos.length, 3);
  assert.deepEqual(detalhe.pagamentos.map(p => [p.valorCentavos, p.estornado]), [
    [3333, false], [3333, false], [3334, true],
  ]);
  const resumo = await listarPainel(pool, referencia);
  const item = resumo.contratos.find(c => c.id === contrato.id);
  assert.ok(item);
  assert.equal(item.projecao.saldoCentavos, 3334);
  assert.equal(item.codigoAcessoAtivo, contrato.codigoAcesso);
});

test('revisão rejeita total inferior ao pago e, ao quitar, guarda as condições anteriores', async () => {
  const contrato = await cadastrarContrato('Revisão');
  await registrarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, {
    valorCentavos: 6000,
    dataPagamento: '2028-01-20',
    chaveIdempotencia: `revisao-${randomUUID()}`,
  }, referencia);

  const antes = await obterDetalheContrato(pool, contrato.id, referencia);
  await assert.rejects(revisarContratoPainel(contexto(cabecalhosValidos), contrato.id, {
    devedorId: contrato.devedorId,
    item: contrato.item,
    termos: { totalCentavos: 5999, quantidadeParcelas: 3, primeiroVencimento: '2028-01-31' },
  }, referencia), /inferior ao valor já pago/i);
  assert.deepEqual(await obterDetalheContrato(pool, contrato.id, referencia), antes);

  const revisado = await revisarContratoPainel(contexto(cabecalhosValidos), contrato.id, {
    devedorId: contrato.devedorId,
    item: 'Bicicleta revista',
    termos: { totalCentavos: 6000, quantidadeParcelas: 2, primeiroVencimento: '2028-02-10' },
  }, referencia);
  assert.equal(revisado.projecao.estado, 'Quitado');
  assert.equal(revisado.projecao.saldoCentavos, 0);
  assert.equal(revisado.projecao.parcelas.length, 2);

  const detalhe = await obterDetalheContrato(pool, contrato.id, referencia);
  assert.equal(detalhe.contrato.item, 'Bicicleta revista');
  assert.deepEqual(detalhe.contrato.termos, { totalCentavos: 6000, quantidadeParcelas: 2, primeiroVencimento: '2028-02-10' });
  assert.equal(detalhe.revisoes.length, 1);
  assert.equal(detalhe.revisoes[0].devedorAnteriorNome, 'Revisão');
  assert.equal(detalhe.revisoes[0].itemAnterior, 'Bicicleta');
  assert.equal(detalhe.revisoes[0].totalCentavosAnterior, 10000);
  assert.equal(detalhe.revisoes[0].quantidadeParcelasAnterior, 3);
  assert.equal(detalhe.revisoes[0].primeiroVencimentoAnterior, '2028-01-31');
});

test('regenerar o link invalida o código anterior e mantém apenas o novo ativo', async () => {
  const contrato = await cadastrarContrato('Link');
  const original = contrato.codigoAcesso;

  const novo = await regenerarLinkPainel(contexto(cabecalhosValidos), contrato.id);
  assert.equal(novo.contratoId, contrato.id);
  assert.notEqual(novo.codigoAcesso, original);
  assert.match(novo.codigoAcesso, /^[A-Za-z0-9_-]{43}$/);

  const { rows: codigos } = await pool.query<{ codigo: string; ativo: boolean }>(`
    SELECT codigo, revogado_em IS NULL AS ativo FROM codigos_acesso
     WHERE contrato_id = $1 ORDER BY criado_em
  `, [contrato.id]);
  assert.deepEqual(codigos, [
    { codigo: original, ativo: false },
    { codigo: novo.codigoAcesso, ativo: true },
  ]);
  const detalhe = await obterDetalheContrato(pool, contrato.id, referencia);
  assert.equal(detalhe.contrato.codigoAcessoAtivo, novo.codigoAcesso);
});

test('contrato sem código ativo é listado e detalhado com código nulo', async () => {
  const contrato = await cadastrarContrato('Sem link');
  await pool.query('UPDATE codigos_acesso SET revogado_em = clock_timestamp() WHERE contrato_id = $1', [contrato.id]);

  const detalhe = await obterDetalheContrato(pool, contrato.id, referencia);
  assert.equal(detalhe.contrato.codigoAcessoAtivo, null);
  const resumo = await listarPainel(pool, referencia);
  const item = resumo.contratos.find(c => c.id === contrato.id);
  assert.ok(item);
  assert.equal(item.codigoAcessoAtivo, null);
});

test('regenerar link sem código ativo cria um novo código', async () => {
  const contrato = await cadastrarContrato('Link ausente');
  await pool.query('UPDATE codigos_acesso SET revogado_em = clock_timestamp() WHERE contrato_id = $1', [contrato.id]);

  const novo = await regenerarLinkPainel(contexto(cabecalhosValidos), contrato.id);
  assert.equal(novo.substituiuCodigo, false);
  assert.match(novo.codigoAcesso, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(novo.codigoAcesso, contrato.codigoAcesso);
  const detalhe = await obterDetalheContrato(pool, contrato.id, referencia);
  assert.equal(detalhe.contrato.codigoAcessoAtivo, novo.codigoAcesso);
});

test('consultas do painel rejeitam data de referência inválida', async () => {
  const contrato = await cadastrarContrato('Data inválida');
  await assert.rejects(obterDetalheContrato(pool, contrato.id, '2028-02-30'), /Data de referência inválida/);
  await assert.rejects(obterDetalheContrato(pool, contrato.id, '31/01/2028'), /Data de referência deve estar no formato YYYY-MM-DD/);
  await assert.rejects(listarPainel(pool, '2028-13-01'), /Data de referência inválida/);
});
