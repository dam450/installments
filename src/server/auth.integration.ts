import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { criarAuth, provisionarAdministrador } from './auth.ts';
import { migrarBanco } from './db/migracoes.ts';
import { criarPool } from './db/pool.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url?.trim()) throw new Error('Defina TEST_DATABASE_URL para rodar os testes de integração.');
const admin = criarPool(url);
const executar = promisify(execFile);

const baseURL = 'http://localhost:3000';
const secret = 'segredo-de-teste-com-pelo-menos-32-caracteres';
const administrador = {
  nome: 'Administradora',
  email: 'admin@example.com',
  senha: 'senha-forte-de-teste',
};

let banco: Awaited<ReturnType<typeof bancoIsolado>>;
let pool: Pool;

async function bancoIsolado(connectionString: string, prefixo = 'stage4_auth') {
  // O identificador é gerado internamente e contém apenas letras, dígitos e _.
  const schema = `${prefixo}_${randomUUID().replaceAll('-', '')}`;
  const urlIsolada = new URL(connectionString);
  urlIsolada.searchParams.set('options', `-c search_path=${schema} -c DateStyle=SQL,DMY -c statement_timeout=15000`);
  urlIsolada.searchParams.set('application_name', schema);
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = criarPool(urlIsolada.href);
  return {
    schema,
    pool,
    urlIsolada: urlIsolada.href,
    limpar: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    },
  };
}

function cookiesDoCabecalho(resposta: Response): string {
  return resposta.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
}

async function entrar(auth: ReturnType<typeof criarAuth>, email = administrador.email, senha = administrador.senha) {
  return auth.handler(new Request(`${baseURL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseURL },
    body: JSON.stringify({ email, password: senha }),
  }));
}

before(async () => {
  banco = await bancoIsolado(url);
  pool = banco.pool;
  await migrarBanco(pool);
  await provisionarAdministrador(pool, administrador);
});

after(async () => {
  try {
    await banco?.limpar();
  } finally {
    await admin.end();
  }
});

test('provisiona um único administrador e rejeita um segundo provisionamento', async () => {
  const { rows: [antes] } = await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM "user"');
  assert.equal(antes.total, '1');
  await assert.rejects(
    provisionarAdministrador(pool, { nome: 'Outro', email: 'outro@example.com', senha: 'outra-senha-forte-123' }),
    /já existe um administrador/i,
  );
  const { rows: [depois] } = await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM "user"');
  assert.equal(depois.total, '1');

  const { rows: [usuario] } = await pool.query<{
    id: string;
    email: string;
    emailVerified: boolean;
  }>('SELECT id, email, "emailVerified" FROM "user"');
  assert.equal(usuario.email, administrador.email);
  assert.equal(usuario.emailVerified, true);
  const { rows: [conta] } = await pool.query<{
    accountId: string;
    providerId: string;
    password: string;
  }>('SELECT "accountId", "providerId", password FROM account WHERE "userId" = $1', [usuario.id]);
  assert.equal(conta.accountId, usuario.id);
  assert.equal(conta.providerId, 'credential');
  assert.ok(conta.password.length > 20);
  assert.notEqual(conta.password, administrador.senha);
});

test('desabilita cadastro público no Better Auth sem criar usuário', async () => {
  const { rows: [antes] } = await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM "user"');
  const resposta = await aliasesCadastro().handler(new Request(`${baseURL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseURL },
    body: JSON.stringify({ name: 'Invasor', email: 'invasor@example.com', password: 'senha-invasor-123' }),
  }));
  assert.equal(resposta.status, 400);
  const corpo = await resposta.json() as { code?: string };
  assert.equal(corpo.code, 'EMAIL_PASSWORD_SIGN_UP_DISABLED');
  const { rows: [depois] } = await pool.query<{ total: string }>('SELECT count(*)::text AS total FROM "user"');
  assert.equal(depois.total, antes.total);
});

function aliasesCadastro() {
  return criarAuth(pool, { secret, baseURL });
}

test('autentica com a senha provisionada, mantém sessão e encerra no logout', async () => {
  const auth = criarAuth(pool, { secret, baseURL });
  const incorreta = await entrar(auth, administrador.email, 'senha-errada-123');
  assert.equal(incorreta.status, 401);
  assert.equal(incorreta.headers.getSetCookie().length, 0);
  const { rows: sessoesAntes } = await pool.query('SELECT id FROM "session"');
  assert.equal(sessoesAntes.length, 0);

  const resposta = await entrar(auth);
  assert.equal(resposta.status, 200);
  const cookie = cookiesDoCabecalho(resposta);
  assert.match(cookie, /better-auth\.session_token=/);
  const cabecalhos = new Headers({ cookie });
  const sessao = await auth.api.getSession({ headers: cabecalhos });
  assert.equal(sessao?.user.email, administrador.email);
  assert.equal(sessao?.user.name, administrador.nome);
  const { rows: sessoes } = await pool.query<{ userId: string }>('SELECT "userId" FROM "session"');
  assert.equal(sessoes.length, 1);
  assert.equal(sessoes[0].userId, sessao?.user.id);

  const saida = await auth.handler(new Request(`${baseURL}/api/auth/sign-out`, {
    method: 'POST',
    headers: { cookie, origin: baseURL, 'content-type': 'application/json' },
    body: '{}',
  }));
  assert.equal(saida.status, 200);
  const limpeza = saida.headers.getSetCookie().find(cookie => cookie.startsWith('better-auth.session_token='));
  assert.ok(limpeza, 'logout deve enviar Set-Cookie para limpar a sessão no navegador');
  assert.match(limpeza, /^better-auth\.session_token=;/);
  assert.match(limpeza, /(?:Max-Age=0|Expires=Thu, 01 Jan 1970)/i);
  assert.equal(await auth.api.getSession({ headers: cabecalhos }), null);
  const { rows: sessoesDepois } = await pool.query('SELECT id FROM "session"');
  assert.equal(sessoesDepois.length, 0);
});

test('CLI provisiona o administrador em banco migrado, permite login e recusa segundo uso', async t => {
  const isolado = await bancoIsolado(url, 'stage4_cli');
  t.after(isolado.limpar);
  await migrarBanco(isolado.pool);

  const env = {
    ...process.env,
    DATABASE_URL: isolado.urlIsolada,
    ADMIN_NOME: 'Administrador CLI',
    ADMIN_EMAIL: 'cli@example.com',
    ADMIN_SENHA: 'senha-cli-forte-123',
  };
  const raiz = fileURLToPath(new URL('../../', import.meta.url));
  const primeira = await executar(process.execPath, ['scripts/provisionar-admin.ts'], { cwd: raiz, env });
  assert.match(primeira.stdout, /cli@example\.com/);
  assert.doesNotMatch(primeira.stdout + primeira.stderr, /senha-cli-forte-123/);

  const auth = criarAuth(isolado.pool, { secret, baseURL });
  const resposta = await entrar(auth, 'cli@example.com', 'senha-cli-forte-123');
  assert.equal(resposta.status, 200);
  const sessao = await auth.api.getSession({ headers: new Headers({ cookie: cookiesDoCabecalho(resposta) }) });
  assert.equal(sessao?.user.email, 'cli@example.com');

  await assert.rejects(
    executar(process.execPath, ['scripts/provisionar-admin.ts'], { cwd: raiz, env }),
    (erro: unknown) => {
      const falha = erro as { stdout?: string; stderr?: string };
      assert.doesNotMatch(`${falha.stdout ?? ''}${falha.stderr ?? ''}`, /senha-cli-forte-123/);
      return true;
    },
  );
  const { rows: [total] } = await isolado.pool.query<{ total: string }>('SELECT count(*)::text AS total FROM "user"');
  assert.equal(total.total, '1');
});
