import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Pool } from 'pg';
import { criarAuth, provisionarAdministrador } from '../auth.ts';
import { criarPool } from '../db/pool.ts';
import { migrarBanco } from '../db/migracoes.ts';
import { ErroNaoEncontrado } from '../erros.ts';
import {
  criarContratoPainel,
  criarDevedorPainel,
  estornarPagamentoPainel,
  regenerarLinkPainel,
  registrarPagamentoPainel,
  revisarContratoPainel,
} from '../painel/escritas.ts';
import { consultarContratoPorCodigo } from './consulta.ts';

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
  const schema = `stage5_consulta_${randomUUID().replaceAll('-', '')}`;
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

async function cadastrarContrato(nomeDevedor: string, item: string, itens = termos) {
  const devedor = await criarDevedorPainel(contexto(cabecalhosValidos), nomeDevedor);
  return criarContratoPainel(contexto(cabecalhosValidos), {
    devedorId: devedor.id,
    item,
    termos: itens,
  }, referencia);
}

test('consulta resolve pelo código opaco ativo e expõe somente dados públicos do contrato', async () => {
  const contratoA = await cadastrarContrato('Devedora Secreta A', 'Bicicleta pública');
  const contratoB = await cadastrarContrato('Devedor Secreto B', 'Item de outro contrato');
  const chaveA = `consulta-a-${randomUUID()}`;
  const pagamentoA = await registrarPagamentoPainel(contexto(cabecalhosValidos), contratoA.id, {
    valorCentavos: 3333,
    dataPagamento: '2028-01-20',
    chaveIdempotencia: chaveA,
  }, referencia);
  await registrarPagamentoPainel(contexto(cabecalhosValidos), contratoA.id, {
    valorCentavos: 1000,
    dataPagamento: '2028-01-21',
    chaveIdempotencia: `consulta-a2-${randomUUID()}`,
  }, referencia);
  await estornarPagamentoPainel(contexto(cabecalhosValidos), contratoA.id, pagamentoA.id, referencia);
  await registrarPagamentoPainel(contexto(cabecalhosValidos), contratoB.id, {
    valorCentavos: 5000,
    dataPagamento: '2028-01-22',
    chaveIdempotencia: `consulta-b-${randomUUID()}`,
  }, referencia);

  const consulta = await consultarContratoPorCodigo(pool, contratoA.codigoAcesso, referencia);
  assert.deepEqual(Object.keys(consulta).sort(), ['cronograma', 'item', 'pagamentos', 'resumo']);
  assert.equal(consulta.item, 'Bicicleta pública');
  assert.deepEqual(Object.keys(consulta.resumo).sort(), [
    'estado',
    'primeiroVencimento',
    'quantidadeParcelas',
    'saldoCentavos',
    'totalCentavos',
    'totalPagoCentavos',
  ]);
  assert.deepEqual(consulta.resumo, {
    estado: 'Em andamento',
    totalCentavos: 10000,
    totalPagoCentavos: 1000,
    saldoCentavos: 9000,
    quantidadeParcelas: 3,
    primeiroVencimento: '2028-01-31',
  });
  assert.equal(consulta.cronograma.length, 3);
  for (const parcela of consulta.cronograma) {
    assert.deepEqual(Object.keys(parcela).sort(), [
      'estado',
      'numero',
      'pagoCentavos',
      'saldoCentavos',
      'valorCentavos',
      'vencimento',
    ]);
  }
  assert.deepEqual(consulta.cronograma.map(p => [p.numero, p.valorCentavos, p.pagoCentavos, p.saldoCentavos, p.estado]), [
    [1, 3333, 1000, 2333, 'Atrasada'],
    [2, 3333, 0, 3333, 'Em aberto'],
    [3, 3334, 0, 3334, 'Em aberto'],
  ]);
  assert.equal(consulta.pagamentos.length, 2);
  for (const pagamento of consulta.pagamentos) {
    assert.deepEqual(Object.keys(pagamento).sort(), [
      'dataPagamento',
      'estornado',
      'valorCentavos',
    ]);
  }
  assert.deepEqual(consulta.pagamentos.map(p => [p.valorCentavos, p.estornado]), [
    [3333, true],
    [1000, false],
  ]);

  const texto = JSON.stringify(consulta);
  for (const proibido of [
    'Devedora Secreta A',
    'Devedor Secreto B',
    'Item de outro contrato',
    contratoA.id,
    contratoA.codigoAcesso,
    chaveA,
    'chaveIdempotencia',
    'registradoEm',
    'estornadoEm',
    'registrado_em',
    'estornado_em',
    'revisoes',
    'devedor',
    'codigoAcesso',
  ]) {
    assert.equal(texto.includes(proibido), false, `consulta não deve expor ${proibido}`);
  }
});

test('consulta rejeita código inexistente, malformado ou de contrato sem código ativo', async () => {
  const contrato = await cadastrarContrato('Sem código', 'Contrato sem link');
  await pool.query('UPDATE codigos_acesso SET revogado_em = clock_timestamp() WHERE contrato_id = $1', [contrato.id]);

  for (const codigo of [
    contrato.codigoAcesso,
    'A'.repeat(43),
    'codigo-curto',
    '',
    `${contrato.codigoAcesso}x`,
  ]) {
    await assert.rejects(
      consultarContratoPorCodigo(pool, codigo, referencia),
      erro => erro instanceof ErroNaoEncontrado && erro.message === 'Contrato não encontrado',
    );
  }
});

test('regenerar o link invalida o código anterior imediatamente', async () => {
  const contrato = await cadastrarContrato('Regenerado', 'Contrato com novo código');
  const original = contrato.codigoAcesso;
  const novo = await regenerarLinkPainel(contexto(cabecalhosValidos), contrato.id);

  await assert.rejects(consultarContratoPorCodigo(pool, original, referencia), ErroNaoEncontrado);
  const consulta = await consultarContratoPorCodigo(pool, novo.codigoAcesso, referencia);
  assert.equal(consulta.item, 'Contrato com novo código');
});

test('troca de devedor antes do primeiro pagamento revoga o código anterior', async () => {
  const contrato = await cadastrarContrato('Devedor Original', 'Troca concluída');
  const outro = await criarDevedorPainel(contexto(cabecalhosValidos), 'Devedor Novo');
  const revisado = await revisarContratoPainel(contexto(cabecalhosValidos), contrato.id, {
    devedorId: outro.id,
    item: 'Troca concluída',
    termos,
  }, referencia);

  await assert.rejects(consultarContratoPorCodigo(pool, contrato.codigoAcesso, referencia), ErroNaoEncontrado);
  const consulta = await consultarContratoPorCodigo(pool, revisado.codigoAcesso, referencia);
  assert.equal(consulta.item, 'Troca concluída');
  assert.equal(JSON.stringify(consulta).includes('Devedor'), false);
});

test('consulta reflete imediatamente pagamentos e estornos sem cache e rejeita data inválida', async () => {
  const contrato = await cadastrarContrato('Sem cache', 'Contrato sem cache');
  const inicial = await consultarContratoPorCodigo(pool, contrato.codigoAcesso, referencia);
  assert.equal(inicial.resumo.saldoCentavos, 10000);

  const pagamento = await registrarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, {
    valorCentavos: 10000,
    dataPagamento: '2028-01-25',
    chaveIdempotencia: `sem-cache-${randomUUID()}`,
  }, referencia);
  const quitado = await consultarContratoPorCodigo(pool, contrato.codigoAcesso, referencia);
  assert.equal(quitado.resumo.estado, 'Quitado');
  assert.equal(quitado.resumo.saldoCentavos, 0);
  assert.equal(quitado.pagamentos.length, 1);

  await estornarPagamentoPainel(contexto(cabecalhosValidos), contrato.id, pagamento.id, referencia);
  const estornado = await consultarContratoPorCodigo(pool, contrato.codigoAcesso, referencia);
  assert.equal(estornado.resumo.estado, 'Em andamento');
  assert.equal(estornado.resumo.saldoCentavos, 10000);
  assert.equal(estornado.pagamentos[0].estornado, true);

  await assert.rejects(
    consultarContratoPorCodigo(pool, contrato.codigoAcesso, '2028-02-30'),
    /Data de referência inválida/,
  );
});
