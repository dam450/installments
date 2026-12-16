import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

// O parser padrão do pg só entende a saída ISO de timestamptz. Quando a sessão
// usa DateStyle=SQL,DMY (comum em testes de datas civis), o PostgreSQL devolve
// "16/12/2026 01:58:41.398 UTC" ou "15/12/2026 22:58:41.403 -03".
function analisarTimestampSql(valor: string): Date | null {
  const padrao = pg.types.getTypeParser(1184, 'text') as (texto: string) => Date | null;
  const iso = padrao(valor);
  if (iso !== null) return iso;
  const partes = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:\s*([+-]\d{2}(?::?\d{2})?|Z|UTC|GMT))?$/.exec(valor);
  if (!partes) return null;
  const [, dia, mes, ano, hora, minuto, segundo, fracao = '0', fuso] = partes;
  let deslocamentoMinutos = 0;
  if (fuso && fuso !== 'Z' && fuso !== 'UTC' && fuso !== 'GMT') {
    const sinal = fuso.startsWith('-') ? -1 : 1;
    const digitos = fuso.slice(1).replace(':', '');
    const horas = Number(digitos.slice(0, 2));
    const minutos = Number(digitos.slice(2, 4) || '00');
    deslocamentoMinutos = sinal * (horas * 60 + minutos);
  }
  const milissegundos = Number(fracao.padEnd(3, '0').slice(0, 3));
  const utc = Date.UTC(
    Number(ano),
    Number(mes) - 1,
    Number(dia),
    Number(hora),
    Number(minuto),
    Number(segundo),
    milissegundos,
  ) - deslocamentoMinutos * 60_000;
  return new Date(utc);
}

const tiposPostgres = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    if (format === 'text' && oid === 1184) return analisarTimestampSql;
    return pg.types.getTypeParser(
      oid as Parameters<typeof pg.types.getTypeParser>[0],
      format as Parameters<typeof pg.types.getTypeParser>[1],
    );
  }) as typeof pg.types.getTypeParser,
};

export function criarPool(databaseUrl = process.env.DATABASE_URL): Pool {
  if (!databaseUrl?.trim()) throw new Error('Defina DATABASE_URL para conectar ao PostgreSQL.');
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, types: tiposPostgres });
  pool.on('error', () => console.error('Conexão ociosa com PostgreSQL foi encerrada.'));
  return pool;
}

export async function emTransacao<T>(pool: Pool, operar: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let descartar = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const resultado = await operar(client);
    const commit = await client.query('COMMIT');
    if (commit.command !== 'COMMIT') {
      throw new Error(`O PostgreSQL não confirmou a transação (resultado: ${commit.command || 'vazio'}).`);
    }
    return resultado;
  } catch (erro) {
    try {
      await client.query('ROLLBACK');
    } catch (erroRollback) {
      descartar = true;
      throw new AggregateError([erro, erroRollback], 'Falha ao encerrar a transação');
    }
    throw erro;
  } finally {
    client.release(descartar);
  }
}
