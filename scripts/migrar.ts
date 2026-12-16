import { migrarBanco } from '../src/server/db/migracoes.ts';
import { criarPool } from '../src/server/db/pool.ts';

const pool = criarPool();
try {
  const versoes = await migrarBanco(pool);
  console.log(versoes.length ? `Migrações aplicadas: ${versoes.join(', ')}` : 'Nenhuma migração pendente.');
} finally {
  await pool.end();
}
