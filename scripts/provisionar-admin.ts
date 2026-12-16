import { provisionarAdministrador } from '../src/server/auth.ts';
import { criarPool } from '../src/server/db/pool.ts';

const nome = process.env.ADMIN_NOME;
const email = process.env.ADMIN_EMAIL;
const senha = process.env.ADMIN_SENHA;

if (!nome || !email || !senha) {
  console.error('Defina ADMIN_NOME, ADMIN_EMAIL e ADMIN_SENHA para provisionar o administrador.');
  process.exitCode = 1;
} else {
  const pool = criarPool();
  try {
    const administrador = await provisionarAdministrador(pool, { nome, email, senha });
    console.log(`Administrador provisionado: ${administrador.email}`);
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : 'Falha ao provisionar administrador');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
