import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

export function criarPool(databaseUrl = process.env.DATABASE_URL): Pool {
  if (!databaseUrl?.trim()) throw new Error('Defina DATABASE_URL para conectar ao PostgreSQL.');
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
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
