import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { emTransacao } from './pool.ts';

const diretorio = new URL('../../../db/migrations/', import.meta.url);

export async function migrarBanco(pool: Pool): Promise<string[]> {
  const arquivos = (await readdir(diretorio)).filter(nome => /^\d{3}_[a-z0-9_]+\.sql$/.test(nome)).sort();
  return emTransacao(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('installments:migrations'), hashtext(current_schema()))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        versao text PRIMARY KEY,
        aplicada_em timestamptz NOT NULL DEFAULT now()
      )
    `);
    const { rows } = await client.query<{ versao: string }>('SELECT versao FROM schema_migrations');
    const jaAplicadas = new Set(rows.map(row => row.versao));
    const aplicadas: string[] = [];
    for (const arquivo of arquivos) {
      const versao = arquivo.slice(0, -4);
      if (jaAplicadas.has(versao)) continue;
      await client.query(await readFile(new URL(arquivo, diretorio), 'utf8'));
      await client.query('INSERT INTO schema_migrations (versao) VALUES ($1)', [versao]);
      aplicadas.push(versao);
    }
    return aplicadas;
  });
}
