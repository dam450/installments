import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as aguardar } from 'node:timers/promises';
import type { Pool } from 'pg';
import type { TermosContrato } from '../../domain/contratos/calculo.ts';
import { migrarBanco } from '../db/migracoes.ts';
import { criarPool } from '../db/pool.ts';
import { estornarPagamento, registrarPagamento } from './pagamentos.ts';
import { criarContrato, criarDevedor } from './servico.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url?.trim()) throw new Error('Defina TEST_DATABASE_URL para rodar os testes de integração.');
const admin = criarPool(url);
let banco: Awaited<ReturnType<typeof bancoIsolado>>;
let pool: Pool;

async function bancoIsolado(connectionString: string) {
  // O identificador é gerado internamente e contém apenas letras, dígitos e _.
  const schema = `stage3_${randomUUID().replaceAll('-', '')}`;
  const urlIsolada = new URL(connectionString);
  urlIsolada.searchParams.set('options', `-c search_path=${schema} -c DateStyle=SQL,DMY -c statement_timeout=15000`);
  urlIsolada.searchParams.set('application_name', schema);
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = criarPool(urlIsolada.href);
  return {
    schema,
    url: urlIsolada.href,
    pool,
    limpar: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    },
  };
}

before(async () => {
  banco = await bancoIsolado(url);
  pool = banco.pool;
  await migrarBanco(pool);
});

after(async () => {
  try {
    await banco?.limpar();
  } finally {
    await admin.end();
  }
});

const referencia = '2028-02-01';
const termos = { totalCentavos: 10000, quantidadeParcelas: 3, primeiroVencimento: '2028-01-31' };

async function novoContrato(alteracoes: Partial<TermosContrato> = {}) {
  const devedor = await criarDevedor(pool, 'Ceci');
  const contrato = await criarContrato(pool, {
    devedorId: devedor.id,
    item: 'Notebook',
    termos: { ...termos, ...alteracoes },
  }, referencia);
  return contrato;
}

async function estadoFinanceiro(contratoId: string) {
  const { rows: pagamentos } = await pool.query(`
    SELECT p.id, p.valor_centavos::text AS valor_centavos,
           to_char(p.data_pagamento::timestamp, 'YYYY-MM-DD') AS data_pagamento,
           p.chave_idempotencia, e.pagamento_id IS NOT NULL AS estornado
      FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
     WHERE p.contrato_id = $1
     ORDER BY p.registrado_em, p.id
  `, [contratoId]);
  const { rows: [totais] } = await pool.query(`
    SELECT count(*)::text AS quantidade,
           count(*) FILTER (WHERE e.pagamento_id IS NOT NULL)::text AS estornados,
           count(*) FILTER (WHERE p.valor_centavos < 0)::text AS negativos
      FROM pagamentos p LEFT JOIN estornos e ON e.pagamento_id = p.id
     WHERE p.contrato_id = $1
  `, [contratoId]);
  return { pagamentos, totais };
}

test('registra pagamento retroativo parcial e antecipado, recalculando o cronograma em FIFO', async () => {
  const contrato = await novoContrato();
  const chave = randomUUID();
  const pago = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 4000,
    dataPagamento: '2027-12-20',
    chaveIdempotencia: chave,
  }, referencia);
  assert.match(pago.id, /^[a-f\d-]{36}$/);
  assert.equal(pago.contratoId, contrato.id);
  assert.equal(pago.valorCentavos, 4000);
  assert.equal(pago.dataPagamento, '2027-12-20');
  assert.equal(pago.chaveIdempotencia, chave);
  assert.equal(pago.estornado, false);
  assert.deepEqual(pago.projecao.parcelas.map(p => [p.pagoCentavos, p.saldoCentavos, p.estado]), [
    [3333, 0, 'Paga'], [667, 2666, 'Parcial'], [0, 3334, 'Em aberto'],
  ]);
  assert.equal(pago.projecao.totalPagoCentavos, 4000);
  assert.equal(pago.projecao.saldoCentavos, 6000);
  assert.equal(pago.projecao.estado, 'Em andamento');

  const quitado = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 6000,
    dataPagamento: referencia,
    chaveIdempotencia: randomUUID(),
  }, referencia);
  assert.equal(quitado.projecao.totalPagoCentavos, 10000);
  assert.equal(quitado.projecao.saldoCentavos, 0);
  assert.equal(quitado.projecao.estado, 'Quitado');
  assert.deepEqual(await estadoFinanceiro(contrato.id), {
    pagamentos: [
      { id: pago.id, valor_centavos: '4000', data_pagamento: '2027-12-20', chave_idempotencia: chave, estornado: false },
      { id: quitado.id, valor_centavos: '6000', data_pagamento: '2028-02-01', chave_idempotencia: quitado.chaveIdempotencia, estornado: false },
    ],
    totais: { quantidade: '2', estornados: '0', negativos: '0' },
  });
});

test('dois pagamentos simultâneos de R$60,00 sobre saldo de R$100,00 resultam em um aceito e um rejeitado', async t => {
  const contrato = await novoContrato();
  const poolB = criarPool(banco.url);
  t.after(() => poolB.end());
  const bloqueio = await pool.connect();
  let resultados: Promise<PromiseSettledResult<Awaited<ReturnType<typeof registrarPagamento>>>[]> | undefined;
  let commitou = false;
  try {
    await bloqueio.query('BEGIN');
    await bloqueio.query('SELECT id FROM contratos WHERE id = $1 FOR UPDATE', [contrato.id]);
    const { rows: [{ pid }] } = await bloqueio.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    resultados = Promise.allSettled([
      registrarPagamento(pool, contrato.id, { valorCentavos: 6000, dataPagamento: '2028-01-15', chaveIdempotencia: randomUUID() }, referencia),
      registrarPagamento(poolB, contrato.id, { valorCentavos: 6000, dataPagamento: '2028-01-15', chaveIdempotencia: randomUUID() }, referencia),
    ]);
    // Espera as duas conexões de pagamento ficarem bloqueadas no contrato antes de liberar.
    const prazo = Date.now() + 10000;
    let bloqueadas = 0;
    while (Date.now() < prazo && bloqueadas < 2) {
      const { rows: [{ total }] } = await pool.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM pg_stat_activity
         WHERE application_name = $1 AND pid <> $2
           AND state = 'active' AND wait_event_type = 'Lock'
      `, [banco.schema, pid]);
      bloqueadas = total;
      if (bloqueadas < 2) await aguardar(20);
    }
    assert.equal(bloqueadas, 2, 'os dois pagamentos devem aguardar o bloqueio do contrato');
    await bloqueio.query('COMMIT');
    commitou = true;
  } finally {
    try {
      if (!commitou) await bloqueio.query('ROLLBACK');
    } finally {
      bloqueio.release();
      await resultados;
    }
  }
  const resolvidos = await resultados!;
  const aceitos = resolvidos.filter(r => r.status === 'fulfilled');
  const rejeitados = resolvidos.filter(r => r.status === 'rejected');
  assert.equal(aceitos.length, 1);
  assert.equal(rejeitados.length, 1);
  assert.match(String((rejeitados[0] as PromiseRejectedResult).reason), /excede o saldo/);
  const aceito = (aceitos[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof registrarPagamento>>>).value;
  assert.equal(aceito.projecao.totalPagoCentavos, 6000);
  assert.equal(aceito.projecao.saldoCentavos, 4000);
  const gravado = await estadoFinanceiro(contrato.id);
  assert.equal(gravado.totais.quantidade, '1');
  assert.equal(gravado.pagamentos[0].valor_centavos, '6000');
});

test('reenvio com a mesma chave não duplica o pagamento e chave reutilizada com outros dados é rejeitada', async () => {
  const contrato = await novoContrato();
  const chave = randomUUID();
  const dados = { valorCentavos: 4000, dataPagamento: '2028-01-10', chaveIdempotencia: chave };
  const primeiro = await registrarPagamento(pool, contrato.id, dados, referencia);
  const depoisOutro = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 2000,
    dataPagamento: '2028-01-11',
    chaveIdempotencia: randomUUID(),
  }, referencia);
  const reenvio = await registrarPagamento(pool, contrato.id, { ...dados }, referencia);
  assert.equal(reenvio.id, primeiro.id);
  assert.equal(reenvio.valorCentavos, 4000);
  assert.equal(reenvio.projecao.totalPagoCentavos, 6000);
  assert.equal(reenvio.projecao.saldoCentavos, 4000);
  assert.equal(depoisOutro.id !== primeiro.id, true);

  const antes = await estadoFinanceiro(contrato.id);
  for (const conflito of [
    { ...dados, valorCentavos: 5000 },
    { ...dados, dataPagamento: '2028-01-12' },
  ]) {
    await assert.rejects(registrarPagamento(pool, contrato.id, conflito, referencia), /dados diferentes/);
  }
  assert.deepEqual(await estadoFinanceiro(contrato.id), antes);
  assert.equal(antes.totais.quantidade, '2');
});

test('reenvios simultâneos da mesma chave retornam o mesmo lançamento sem duplicata', async t => {
  const contrato = await novoContrato();
  const poolB = criarPool(banco.url);
  t.after(() => poolB.end());
  const bloqueio = await pool.connect();
  let resultados: Promise<PromiseSettledResult<Awaited<ReturnType<typeof registrarPagamento>>>[]> | undefined;
  let commitou = false;
  try {
    await bloqueio.query('BEGIN');
    await bloqueio.query('SELECT id FROM contratos WHERE id = $1 FOR UPDATE', [contrato.id]);
    const { rows: [{ pid }] } = await bloqueio.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const dados = { valorCentavos: 3000, dataPagamento: '2028-01-05', chaveIdempotencia: randomUUID() };
    resultados = Promise.allSettled([
      registrarPagamento(pool, contrato.id, dados, referencia),
      registrarPagamento(poolB, contrato.id, dados, referencia),
    ]);
    const prazo = Date.now() + 10000;
    let bloqueadas = 0;
    while (Date.now() < prazo && bloqueadas < 2) {
      const { rows: [{ total }] } = await pool.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM pg_stat_activity
         WHERE application_name = $1 AND pid <> $2
           AND state = 'active' AND wait_event_type = 'Lock'
      `, [banco.schema, pid]);
      bloqueadas = total;
      if (bloqueadas < 2) await aguardar(20);
    }
    assert.equal(bloqueadas, 2, 'os dois reenvios devem aguardar o bloqueio do contrato');
    await bloqueio.query('COMMIT');
    commitou = true;
  } finally {
    try {
      if (!commitou) await bloqueio.query('ROLLBACK');
    } finally {
      bloqueio.release();
      await resultados;
    }
  }
  const resolvidos = await resultados!;
  assert.equal(resolvidos.every(r => r.status === 'fulfilled'), true);
  const [a, b] = resolvidos.map(r => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof registrarPagamento>>>).value);
  assert.equal(a.id, b.id);
  assert.equal(a.projecao.totalPagoCentavos, 3000);
  assert.equal(b.projecao.totalPagoCentavos, 3000);
  const gravado = await estadoFinanceiro(contrato.id);
  assert.equal(gravado.totais.quantidade, '1');
  assert.equal(gravado.pagamentos[0].id, a.id);
});

test('estorno preserva o lançamento original, recalcula o saldo e rejeita um segundo estorno', async () => {
  const contrato = await novoContrato();
  const primeiro = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 4000,
    dataPagamento: '2028-01-10',
    chaveIdempotencia: randomUUID(),
  }, referencia);
  const segundo = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 2000,
    dataPagamento: '2028-01-11',
    chaveIdempotencia: randomUUID(),
  }, referencia);
  const estornado = await estornarPagamento(pool, contrato.id, primeiro.id, referencia);
  assert.equal(estornado.id, primeiro.id);
  assert.equal(estornado.valorCentavos, 4000);
  assert.equal(estornado.estornado, true);
  assert.equal(estornado.projecao.totalPagoCentavos, 2000);
  assert.equal(estornado.projecao.saldoCentavos, 8000);
  assert.deepEqual(estornado.projecao.parcelas.map(p => [p.pagoCentavos, p.saldoCentavos, p.estado]), [
    [2000, 1333, 'Atrasada'], [0, 3333, 'Em aberto'], [0, 3334, 'Em aberto'],
  ]);

  const antes = await estadoFinanceiro(contrato.id);
  assert.deepEqual(antes, {
    pagamentos: [
      { id: primeiro.id, valor_centavos: '4000', data_pagamento: '2028-01-10', chave_idempotencia: primeiro.chaveIdempotencia, estornado: true },
      { id: segundo.id, valor_centavos: '2000', data_pagamento: '2028-01-11', chave_idempotencia: segundo.chaveIdempotencia, estornado: false },
    ],
    totais: { quantidade: '2', estornados: '1', negativos: '0' },
  });
  await assert.rejects(estornarPagamento(pool, contrato.id, primeiro.id, referencia), /já estornado/);
  assert.deepEqual(await estadoFinanceiro(contrato.id), antes);

  const reenvio = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 4000,
    dataPagamento: '2028-01-10',
    chaveIdempotencia: primeiro.chaveIdempotencia,
  }, referencia);
  assert.equal(reenvio.id, primeiro.id);
  assert.equal(reenvio.estornado, true);
  assert.equal(reenvio.projecao.totalPagoCentavos, 2000);
  assert.deepEqual(await estadoFinanceiro(contrato.id), antes);
});

test('estornos simultâneos do mesmo pagamento resultam em um aceito e um rejeitado', async t => {
  const contrato = await novoContrato();
  const pagamento = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 4000,
    dataPagamento: '2028-01-10',
    chaveIdempotencia: randomUUID(),
  }, referencia);
  const poolB = criarPool(banco.url);
  t.after(() => poolB.end());
  const bloqueio = await pool.connect();
  let resultados: Promise<PromiseSettledResult<Awaited<ReturnType<typeof estornarPagamento>>>[]> | undefined;
  let commitou = false;
  try {
    await bloqueio.query('BEGIN');
    await bloqueio.query('SELECT id FROM contratos WHERE id = $1 FOR UPDATE', [contrato.id]);
    const { rows: [{ pid }] } = await bloqueio.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    resultados = Promise.allSettled([
      estornarPagamento(pool, contrato.id, pagamento.id, referencia),
      estornarPagamento(poolB, contrato.id, pagamento.id, referencia),
    ]);
    const prazo = Date.now() + 10000;
    let bloqueadas = 0;
    while (Date.now() < prazo && bloqueadas < 2) {
      const { rows: [{ total }] } = await pool.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM pg_stat_activity
         WHERE application_name = $1 AND pid <> $2
           AND state = 'active' AND wait_event_type = 'Lock'
      `, [banco.schema, pid]);
      bloqueadas = total;
      if (bloqueadas < 2) await aguardar(20);
    }
    assert.equal(bloqueadas, 2, 'os dois estornos devem aguardar o bloqueio do contrato');
    await bloqueio.query('COMMIT');
    commitou = true;
  } finally {
    try {
      if (!commitou) await bloqueio.query('ROLLBACK');
    } finally {
      bloqueio.release();
      await resultados;
    }
  }
  const resolvidos = await resultados!;
  const aceitos = resolvidos.filter(r => r.status === 'fulfilled');
  const rejeitados = resolvidos.filter(r => r.status === 'rejected');
  assert.equal(aceitos.length, 1);
  assert.equal(rejeitados.length, 1);
  assert.match(String((rejeitados[0] as PromiseRejectedResult).reason), /já estornado/);
  const aceito = (aceitos[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof estornarPagamento>>>).value;
  assert.equal(aceito.estornado, true);
  assert.equal(aceito.projecao.totalPagoCentavos, 0);
  assert.equal(aceito.projecao.saldoCentavos, 10000);
  const gravado = await estadoFinanceiro(contrato.id);
  assert.equal(gravado.totais.quantidade, '1');
  assert.equal(gravado.totais.estornados, '1');
  assert.equal(gravado.totais.negativos, '0');
});

test('rejeita valor, chave, data futura, data inválida e pagamento acima do saldo sem gravar lançamentos', async () => {
  const contrato = await novoContrato();
  const base = { valorCentavos: 1000, dataPagamento: '2028-01-15', chaveIdempotencia: randomUUID() };
  for (const valorCentavos of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(registrarPagamento(pool, contrato.id, { ...base, valorCentavos }, referencia), RangeError);
  }
  for (const chaveIdempotencia of ['', ' \t\n ']) {
    await assert.rejects(registrarPagamento(pool, contrato.id, { ...base, chaveIdempotencia }, referencia), RangeError);
  }
  for (const dataPagamento of ['2028-02-30', '2028-2-15']) {
    await assert.rejects(registrarPagamento(pool, contrato.id, { ...base, dataPagamento }, referencia), RangeError);
  }
  await assert.rejects(registrarPagamento(pool, contrato.id, { ...base, dataPagamento: '2028-02-02' }, referencia), /não pode ser futura/);
  await assert.rejects(registrarPagamento(pool, contrato.id, base, '2028-02-31'), RangeError);
  await assert.rejects(registrarPagamento(pool, 'invalido', base, referencia), RangeError);
  await assert.rejects(registrarPagamento(pool, randomUUID(), base, referencia), /Contrato não encontrado/);
  await assert.rejects(registrarPagamento(pool, contrato.id, { ...base, valorCentavos: 10001 }, referencia), /excede o saldo/);
  assert.equal((await estadoFinanceiro(contrato.id)).totais.quantidade, '0');

  await registrarPagamento(pool, contrato.id, { ...base, valorCentavos: 10000 }, referencia);
  await assert.rejects(registrarPagamento(pool, contrato.id, { ...base, chaveIdempotencia: randomUUID(), valorCentavos: 1 }, referencia), /excede o saldo/);
  assert.equal((await estadoFinanceiro(contrato.id)).totais.quantidade, '1');
});

test('rejeita estorno de pagamento inexistente, de outro contrato ou com identificador inválido', async () => {
  const contrato = await novoContrato();
  const outro = await novoContrato();
  const pagamento = await registrarPagamento(pool, contrato.id, {
    valorCentavos: 2000,
    dataPagamento: '2028-01-10',
    chaveIdempotencia: randomUUID(),
  }, referencia);
  await assert.rejects(estornarPagamento(pool, outro.id, pagamento.id, referencia), /Pagamento não encontrado/);
  await assert.rejects(estornarPagamento(pool, contrato.id, randomUUID(), referencia), /Pagamento não encontrado/);
  await assert.rejects(estornarPagamento(pool, contrato.id, 'invalido', referencia), RangeError);
  await assert.rejects(estornarPagamento(pool, contrato.id, pagamento.id, '2028-02-31'), RangeError);
  assert.deepEqual(await estadoFinanceiro(contrato.id), {
    pagamentos: [{
      id: pagamento.id,
      valor_centavos: '2000',
      data_pagamento: '2028-01-10',
      chave_idempotencia: pagamento.chaveIdempotencia,
      estornado: false,
    }],
    totais: { quantidade: '1', estornados: '0', negativos: '0' },
  });
});
