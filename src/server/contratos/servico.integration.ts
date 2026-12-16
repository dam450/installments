import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as aguardar } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';
import type { TermosContrato } from '../../domain/contratos/calculo.ts';
import { migrarBanco } from '../db/migracoes.ts';
import { criarPool, emTransacao } from '../db/pool.ts';
import { criarContrato, criarDevedor, revisarContrato } from './servico.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url?.trim()) throw new Error('Defina TEST_DATABASE_URL para rodar os testes de integração.');
const admin = criarPool(url);
let banco: Awaited<ReturnType<typeof bancoIsolado>>;
let pool: Pool;

async function bancoIsolado(connectionString: string) {
  // O identificador é gerado internamente e contém apenas letras, dígitos e _.
  const schema = `stage2_${randomUUID().replaceAll('-', '')}`;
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

test('aplica cada versão uma vez, mesmo com dois executores concorrentes', async t => {
  const { pool, limpar } = await bancoIsolado(url);
  t.after(limpar);
  const aplicadas = await Promise.all([migrarBanco(pool), migrarBanco(pool)]);
  assert.deepEqual(aplicadas.flat(), ['001_contratos', '002_autenticacao']);
  assert.deepEqual(await migrarBanco(pool), []);
  const versoes = await pool.query('SELECT versao FROM schema_migrations ORDER BY versao');
  assert.deepEqual(versoes.rows, [{ versao: '001_contratos' }, { versao: '002_autenticacao' }]);
  const tabelas = await pool.query(`
    SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename
  `);
  assert.deepEqual(tabelas.rows.map(r => r.tablename), [
    'account', 'codigos_acesso', 'contratos', 'devedores', 'estornos', 'pagamentos',
    'revisoes_contrato', 'schema_migrations', 'session', 'user', 'verification',
  ]);
});

const referencia = '2028-02-01';
const termos = { totalCentavos: 10000, quantidadeParcelas: 3, primeiroVencimento: '2028-01-31' };

async function novoContrato(alteracoes: Partial<TermosContrato> = {}) {
  const devedor = await criarDevedor(pool, "  D'Ávila  ");
  const dados = { devedorId: devedor.id, item: '  Bicicleta  ', termos: { ...termos, ...alteracoes } };
  const contrato = await criarContrato(pool, dados, referencia);
  return { devedor, contrato };
}

async function estadoGravado(id: string) {
  const { rows: [contrato] } = await pool.query(`
    SELECT devedor_id, item, total_centavos::text, quantidade_parcelas::text,
           to_char(primeiro_vencimento, 'YYYY-MM-DD') AS primeiro_vencimento
      FROM contratos WHERE id = $1
  `, [id]);
  const { rows: revisoes } = await pool.query(`
    SELECT devedor_id_anterior, item_anterior, total_centavos_anterior::text, quantidade_parcelas_anterior::text,
           to_char(primeiro_vencimento_anterior, 'YYYY-MM-DD') AS primeiro_vencimento_anterior
      FROM revisoes_contrato WHERE contrato_id = $1 ORDER BY id
  `, [id]);
  const { rows: codigos } = await pool.query(`
    SELECT codigo, revogado_em IS NULL AS ativo FROM codigos_acesso
     WHERE contrato_id = $1 ORDER BY revogado_em NULLS LAST, codigo
  `, [id]);
  return { contrato, revisoes, codigos };
}

async function pagamento(id: string, valor: number, data = '2028-01-01', client: Pool | PoolClient = pool) {
  const { rows: [row] } = await client.query<{ id: string }>(`
    INSERT INTO pagamentos (contrato_id, valor_centavos, data_pagamento, chave_idempotencia)
    VALUES ($1, $2, $3, $4) RETURNING id
  `, [id, String(valor), data, randomUUID()]);
  return row.id;
}

test('cadastra devedor e contrato, com cronograma calculado e código ativo único', async () => {
  const { devedor, contrato } = await novoContrato();
  assert.match(contrato.codigoAcesso, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(contrato.codigoAcesso, (await novoContrato()).contrato.codigoAcesso);
  assert.deepEqual((await pool.query('SELECT nome FROM devedores WHERE id = $1', [devedor.id])).rows,
    [{ nome: "D'Ávila" }]);
  assert.deepEqual(await estadoGravado(contrato.id), {
    contrato: { devedor_id: devedor.id, item: 'Bicicleta', total_centavos: '10000', quantidade_parcelas: '3', primeiro_vencimento: '2028-01-31' },
    revisoes: [],
    codigos: [{ codigo: contrato.codigoAcesso, ativo: true }],
  });
  assert.deepEqual(contrato.projecao.parcelas.map(p => [p.vencimento, p.valorCentavos, p.estado]), [
    ['2028-01-31', 3333, 'Atrasada'], ['2028-02-29', 3333, 'Em aberto'], ['2028-03-31', 3334, 'Em aberto'],
  ]);
});

test('persiste os centavos no limite seguro e recupera data civil e valores sem coerção', async () => {
  const { contrato } = await novoContrato({ totalCentavos: Number.MAX_SAFE_INTEGER });
  assert.equal((await estadoGravado(contrato.id)).contrato.total_centavos, '9007199254740991');
  await pagamento(contrato.id, 9007199254740990);
  const resultado = await revisarContrato(pool, contrato.id, { ...contrato, item: 'Bicicleta azul' }, referencia);
  assert.deepEqual(resultado.termos, { ...termos, totalCentavos: 9007199254740991 });
  assert.equal(resultado.projecao.totalPagoCentavos, 9007199254740990);
  assert.equal(resultado.projecao.saldoCentavos, 1);
  assert.equal((await estadoGravado(contrato.id)).revisoes[0].primeiro_vencimento_anterior, '2028-01-31');
});

test('rejeita nome ou item em branco e contrato com termos ou referência inválidos', async () => {
  const devedoresAntes = (await pool.query('SELECT count(*)::text FROM devedores')).rows;
  await assert.rejects(criarDevedor(pool, '\t \n'), RangeError);
  assert.deepEqual((await pool.query('SELECT count(*)::text FROM devedores')).rows, devedoresAntes);
  const { id: devedorId } = await criarDevedor(pool, 'Ana');
  const dados = { devedorId, item: 'Livro', termos };
  const contratosAntes = (await pool.query('SELECT count(*)::text FROM contratos')).rows;
  await assert.rejects(criarContrato(pool, { ...dados, item: '   ' }, referencia), RangeError);
  for (const invalidos of [
    { totalCentavos: 0 }, { totalCentavos: 1.25 }, { totalCentavos: Number.MAX_SAFE_INTEGER + 1 }, { totalCentavos: 2 },
    { quantidadeParcelas: 0 }, { quantidadeParcelas: 1.5 }, { primeiroVencimento: '2027-02-29' },
  ]) {
    await assert.rejects(criarContrato(pool, { ...dados, termos: { ...termos, ...invalidos } }, referencia), RangeError);
  }
  await assert.rejects(criarContrato(pool, dados, '2028-02-30'), RangeError);
  await assert.rejects(criarContrato(pool, { ...dados, devedorId: randomUUID() }, referencia), { code: '23503' });
  assert.deepEqual((await pool.query('SELECT count(*)::text FROM contratos')).rows, contratosAntes);
});

test('R$59,99 é rejeitado sem alterar contrato ou histórico; R$60,00 quita e guarda os termos anteriores', async () => {
  const { contrato } = await novoContrato();
  await pagamento(contrato.id, 6000);
  const antes = await estadoGravado(contrato.id);
  const revisarTotal = (totalCentavos: number) => revisarContrato(pool, contrato.id,
    { ...contrato, termos: { totalCentavos, quantidadeParcelas: 2, primeiroVencimento: '2028-02-29' } }, referencia);
  await assert.rejects(revisarTotal(5999), /inferior ao valor já pago/);
  assert.deepEqual(await estadoGravado(contrato.id), antes);
  const revisado = await revisarTotal(6000);
  assert.equal(revisado.projecao.estado, 'Quitado');
  assert.equal(revisado.projecao.saldoCentavos, 0);
  assert.deepEqual(revisado.projecao.parcelas.map(p => p.pagoCentavos), [3000, 3000]);
  assert.deepEqual(await estadoGravado(contrato.id), {
    contrato: { ...antes.contrato, total_centavos: '6000', quantidade_parcelas: '2', primeiro_vencimento: '2028-02-29' },
    revisoes: [{ devedor_id_anterior: contrato.devedorId, item_anterior: 'Bicicleta', total_centavos_anterior: '10000', quantidade_parcelas_anterior: '3', primeiro_vencimento_anterior: '2028-01-31' }],
    codigos: antes.codigos,
  });
});

test('considera apenas os pagamentos não estornados no valor efetivo, independentemente da ordem', async () => {
  const { contrato } = await novoContrato();
  await pagamento(contrato.id, 4000, '2028-01-20');
  const estornado = await pagamento(contrato.id, 3000, '2028-01-15');
  await pagamento(contrato.id, 2000, '2028-01-02');
  await pool.query('INSERT INTO estornos (pagamento_id) VALUES ($1)', [estornado]);
  const revisado = await revisarContrato(pool, contrato.id,
    { ...contrato, termos: { ...termos, totalCentavos: 6001 } }, referencia);
  assert.equal(revisado.projecao.totalPagoCentavos, 6000);
  assert.equal(revisado.projecao.saldoCentavos, 1);
  assert.deepEqual(revisado.projecao.parcelas.map(p => p.pagoCentavos), [2000, 2000, 2000]);
});

test('troca devedor antes do primeiro pagamento, guarda devedor e item prévios e revoga código', async () => {
  const { contrato } = await novoContrato();
  const novo = await criarDevedor(pool, 'Rui');
  const revisado = await revisarContrato(pool, contrato.id, { ...contrato, devedorId: novo.id, item: 'Livro' }, referencia);
  assert.notEqual(revisado.codigoAcesso, contrato.codigoAcesso);
  const gravado = await estadoGravado(contrato.id);
  assert.equal(gravado.contrato.devedor_id, novo.id);
  assert.equal(gravado.contrato.item, 'Livro');
  assert.equal(gravado.revisoes[0].devedor_id_anterior, contrato.devedorId);
  assert.equal(gravado.revisoes[0].item_anterior, 'Bicicleta');
  assert.deepEqual(gravado.codigos, [
    { codigo: contrato.codigoAcesso, ativo: false }, { codigo: revisado.codigoAcesso, ativo: true },
  ]);
});

test('desfaz contrato, revisão e revogação do código quando a geração do novo código falha', async () => {
  const { contrato } = await novoContrato();
  const novo = await criarDevedor(pool, 'Nina');
  const antes = await estadoGravado(contrato.id);
  await pool.query(`
    CREATE OR REPLACE FUNCTION falhar_novo_codigo() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.contrato_id::text = TG_ARGV[0] THEN
        RAISE EXCEPTION 'falha injetada na geração do código';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER bloquear_codigo_novo BEFORE INSERT ON codigos_acesso
      FOR EACH ROW EXECUTE FUNCTION falhar_novo_codigo('${contrato.id}');
  `);
  try {
    await assert.rejects(
      revisarContrato(pool, contrato.id, { ...contrato, devedorId: novo.id, item: 'Livro' }, referencia),
      /falha injetada na geração do código/,
    );
  } finally {
    await pool.query('DROP TRIGGER bloquear_codigo_novo ON codigos_acesso; DROP FUNCTION falhar_novo_codigo();');
  }
  assert.deepEqual(await estadoGravado(contrato.id), antes);
});

test('reenvio sem alteração dos termos normalizados não grava revisão nem rota o código', async () => {
  const { contrato } = await novoContrato();
  await pagamento(contrato.id, 2000);
  const antes = await estadoGravado(contrato.id);
  const revisado = await revisarContrato(pool, contrato.id,
    { ...contrato, devedorId: contrato.devedorId.toUpperCase(), item: ' Bicicleta ' }, referencia);
  assert.equal(revisado.codigoAcesso, contrato.codigoAcesso);
  assert.equal(revisado.projecao.totalPagoCentavos, 2000);
  assert.deepEqual(await estadoGravado(contrato.id), antes);
});

test('rejeita troca de devedor mesmo após estorno integral, sem gravar nada', async () => {
  const { contrato } = await novoContrato();
  const novo = await criarDevedor(pool, 'Iara');
  const idPagamento = await pagamento(contrato.id, 6000);
  const antes = await estadoGravado(contrato.id);
  const trocar = () => revisarContrato(pool, contrato.id,
    { ...contrato, devedorId: novo.id, termos: { ...termos, totalCentavos: 12000 }, item: 'Livro' }, referencia);
  await assert.rejects(trocar(), /pagamento registrado/);
  await pool.query('INSERT INTO estornos (pagamento_id) VALUES ($1)', [idPagamento]);
  await assert.rejects(trocar(), /pagamento registrado/);
  assert.deepEqual(await estadoGravado(contrato.id), antes);
});

test('rejeita revisão inválida ou devedor inexistente sem gravar histórico nem rotacionar o código', async () => {
  const { contrato } = await novoContrato();
  const antes = await estadoGravado(contrato.id);
  await assert.rejects(revisarContrato(pool, contrato.id, { ...contrato, termos: { ...termos, quantidadeParcelas: 0 } }, referencia), RangeError);
  await assert.rejects(revisarContrato(pool, contrato.id, { ...contrato, devedorId: randomUUID() }, referencia), { code: '23503' });
  await assert.rejects(revisarContrato(pool, randomUUID(), contrato, referencia), /Contrato não encontrado/);
  assert.deepEqual(await estadoGravado(contrato.id), antes);
});

test('não retorna sucesso quando o PostgreSQL reverte o COMMIT após erro SQL capturado localmente', async () => {
  const nome = `Falha local ${randomUUID()}`;
  let operou = false;
  await assert.rejects(
    emTransacao(pool, async client => {
      await client.query('INSERT INTO devedores (nome) VALUES ($1)', [nome]);
      await assert.rejects(
        client.query('INSERT INTO devedores (nome) VALUES ($1)', ['   ']),
        { code: '23514' },
      );
      operou = true;
      return 'não deveria ser retornado';
    }),
    /não confirmou a transação/i,
  );
  assert.equal(operou, true);
  assert.deepEqual(
    (await pool.query('SELECT count(*)::text AS total FROM devedores WHERE nome = $1', [nome])).rows,
    [{ total: '0' }],
  );
});

test('confere os pagamentos depois de obter o bloqueio exclusivo do contrato', async () => {
  const { contrato } = await novoContrato();
  const client = await pool.connect();
  let revisao: Promise<unknown> | undefined;
  let bloqueada = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM contratos WHERE id = $1 FOR UPDATE', [contrato.id]);
    const { rows: [{ pid }] } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    revisao = assert.rejects(revisarContrato(pool, contrato.id,
      { ...contrato, termos: { ...termos, totalCentavos: 5999 } }, referencia), /inferior ao valor já pago/);
    void revisao.catch(() => {});
    // Observa o bloqueio real no servidor, em vez de inferi-lo por um atraso fixo.
    const prazo = Date.now() + 3000;
    while (Date.now() < prazo && !bloqueada) {
      const { rows } = await pool.query(`
        SELECT 1 FROM pg_stat_activity
         WHERE application_name = $1 AND $2 = ANY(pg_blocking_pids(pid)) AND query ~* 'FOR UPDATE'
      `, [banco.schema, pid]);
      bloqueada = rows.length > 0;
      if (!bloqueada) await aguardar(20);
    }
    assert.ok(bloqueada, 'a revisão deve esperar pelo FOR UPDATE do contrato');
    await pagamento(contrato.id, 6000, '2028-01-01', client);
    await client.query('COMMIT');
    await revisao;
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
      // Se uma asserção já falhou, aguarda a conexão que estava em disputa.
      await revisao?.catch(() => {});
    }
  }
  assert.equal((await estadoGravado(contrato.id)).contrato.total_centavos, '10000');
});
