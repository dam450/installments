import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { hashPassword } from 'better-auth/crypto';
import { nextCookies } from 'better-auth/next-js';
import type { Pool } from 'pg';
import { emTransacao } from './db/pool.ts';

export type OpcoesAuth = {
  secret?: string;
  baseURL?: string;
  trustedOrigins?: string[];
};

export function criarAuth(pool: Pool, opcoes: OpcoesAuth = {}) {
  const secret = opcoes.secret ?? process.env.BETTER_AUTH_SECRET;
  if (!secret?.trim()) throw new Error('Defina BETTER_AUTH_SECRET para autenticação.');
  const baseURL = (opcoes.baseURL ?? process.env.BETTER_AUTH_URL)?.trim();
  if (!baseURL) throw new Error('Defina BETTER_AUTH_URL para autenticação.');
  return betterAuth({
    database: pool,
    secret,
    baseURL,
    trustedOrigins: opcoes.trustedOrigins ?? [baseURL],
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
    },
    plugins: [nextCookies()],
  });
}

export type DadosAdministrador = {
  nome: string;
  email: string;
  senha: string;
};

function validarAdministrador(dados: DadosAdministrador): DadosAdministrador {
  const nome = typeof dados.nome === 'string' ? dados.nome.trim() : '';
  if (!nome || nome.includes('\0')) throw new RangeError('Nome do administrador inválido');
  const email = typeof dados.email === 'string' ? dados.email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.includes('\0')) {
    throw new RangeError('E-mail do administrador inválido');
  }
  if (typeof dados.senha !== 'string' || dados.senha.length < 8) {
    throw new RangeError('Senha do administrador deve ter ao menos 8 caracteres');
  }
  return { nome, email, senha: dados.senha };
}

export async function provisionarAdministrador(pool: Pool, dados: DadosAdministrador): Promise<{ id: string; email: string }> {
  const { nome, email, senha } = validarAdministrador(dados);
  const senhaHash = await hashPassword(senha);
  return emTransacao(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('installments:administrador'))");
    const { rows: [{ total }] } = await client.query<{ total: string }>('SELECT count(*)::text AS total FROM "user"');
    if (total !== '0') throw new Error('Já existe um administrador provisionado');
    const id = randomUUID();
    await client.query(`
      INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
      VALUES ($1, $2, $3, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `, [id, nome, email]);
    await client.query(`
      INSERT INTO "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
      VALUES ($1, $2, 'credential', $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `, [randomUUID(), id, id, senhaHash]);
    return { id, email };
  });
}
