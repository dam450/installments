import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { migrarBanco } from '../db/migracoes.ts';
import { criarPool } from '../db/pool.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url?.trim()) throw new Error('Defina TEST_DATABASE_URL para rodar os testes de produção.');

const raiz = fileURLToPath(new URL('../../..', import.meta.url));
const buildId = resolve(raiz, '.next', 'BUILD_ID');
const nextBin = resolve(raiz, 'node_modules', 'next', 'dist', 'bin', 'next');

const admin = criarPool(url);
const codigoAtivo = randomBytes(32).toString('base64url');
const codigoRevogado = randomBytes(32).toString('base64url');
const codigoInexistente = randomBytes(32).toString('base64url');
const item = 'Bicicleta de teste de produção';
const devedor = 'Devedora Oculta';
const origemConfigurada = 'https://consulta.exemplo.test';

function atributoMeta(html: string, nome: string): string | null {
  const tags = html.match(/<meta\b[^>]*>/g) ?? [];
  for (const tag of tags) {
    const ident = tag.match(/\b(?:property|name)="([^"]+)"/);
    if (ident?.[1] !== nome) continue;
    return tag.match(/\bcontent="([^"]*)"/)?.[1] ?? null;
  }
  return null;
}

function verificarMetadataOpenGraph(html: string, contexto: string) {
  const head = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  assert.ok(head.length > 0, `${contexto}: deve ter <head>`);
  const titulo = 'Consulta de contrato — Controle de empréstimos';
  const descricao = 'Consulta pública e somente leitura de contrato de empréstimo.';
  assert.equal(head.includes(`<title>${titulo}</title>`), true, `${contexto}: title`);
  assert.equal(atributoMeta(head, 'robots'), 'noindex, nofollow', `${contexto}: robots`);
  assert.equal(atributoMeta(head, 'og:type'), 'website', `${contexto}: og:type`);
  assert.equal(atributoMeta(head, 'og:locale'), 'pt_BR', `${contexto}: og:locale`);
  assert.equal(atributoMeta(head, 'og:site_name'), 'Controle de empréstimos', `${contexto}: og:site_name`);
  assert.equal(atributoMeta(head, 'og:title'), titulo, `${contexto}: og:title`);
  assert.equal(atributoMeta(head, 'og:description'), descricao, `${contexto}: og:description`);
  assert.equal(atributoMeta(head, 'og:url'), null, `${contexto}: og:url não deve ser publicado`);
  assert.equal(atributoMeta(head, 'og:image'), `${origemConfigurada}/og/consulta.png`, `${contexto}: og:image`);
  assert.equal(atributoMeta(head, 'og:image:type'), 'image/png', `${contexto}: og:image:type`);
  assert.equal(atributoMeta(head, 'og:image:width'), '1200', `${contexto}: og:image:width`);
  assert.equal(atributoMeta(head, 'og:image:height'), '630', `${contexto}: og:image:height`);
  assert.equal(atributoMeta(head, 'og:image:alt'), titulo, `${contexto}: og:image:alt`);
  assert.equal(atributoMeta(head, 'twitter:card'), 'summary_large_image', `${contexto}: twitter:card`);
  assert.equal(atributoMeta(head, 'twitter:title'), titulo, `${contexto}: twitter:title`);
  assert.equal(atributoMeta(head, 'twitter:description'), descricao, `${contexto}: twitter:description`);
  assert.equal(atributoMeta(head, 'twitter:image'), `${origemConfigurada}/og/consulta.png`, `${contexto}: twitter:image`);
  assert.equal(head.includes(item), false, `${contexto}: metadata não deve expor o item`);
  assert.equal(head.includes(devedor), false, `${contexto}: metadata não deve expor o devedor`);
  assert.equal(head.includes(codigoAtivo), false, `${contexto}: metadata não deve expor o código`);
  assert.equal(head.includes(codigoRevogado), false, `${contexto}: metadata não deve expor o código`);
  assert.equal(head.includes(codigoInexistente), false, `${contexto}: metadata não deve expor o código`);
}

let banco: Awaited<ReturnType<typeof bancoIsolado>>;
let servidor: ChildProcess | null = null;
let saidaServidor = '';
let base = '';
let porta = 0;

async function bancoIsolado(connectionString: string) {
  // O identificador é gerado internamente e contém apenas letras, dígitos e _.
  const schema = `producao_cache_${randomUUID().replaceAll('-', '')}`;
  const urlIsolada = new URL(connectionString);
  urlIsolada.searchParams.set('options', `-c search_path=${schema} -c statement_timeout=15000`);
  urlIsolada.searchParams.set('application_name', schema);
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = criarPool(urlIsolada.href);
  return {
    schema,
    urlIsolada: urlIsolada.href,
    pool,
    limpar: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    },
  };
}

function portaLivre(): Promise<number> {
  return new Promise((resolvePorta, rejeitar) => {
    const servidorNet = createServer();
    servidorNet.once('error', rejeitar);
    servidorNet.listen(0, '127.0.0.1', () => {
      const endereco = servidorNet.address();
      if (!endereco || typeof endereco === 'string') {
        servidorNet.close();
        rejeitar(new Error('Não foi possível reservar uma porta livre.'));
        return;
      }
      const livre = endereco.port;
      servidorNet.close(erro => (erro ? rejeitar(erro) : resolvePorta(livre)));
    });
  });
}

async function prepararDados(pool: Pool) {
  const { rows: [devedorLinha] } = await pool.query<{ id: string }>(
    'INSERT INTO devedores (nome) VALUES ($1) RETURNING id',
    [devedor],
  );
  const { rows: [contratoLinha] } = await pool.query<{ id: string }>(`
    INSERT INTO contratos (devedor_id, item, total_centavos, quantidade_parcelas, primeiro_vencimento)
    VALUES ($1, $2, 9000, 3, DATE '2030-01-31')
    RETURNING id
  `, [devedorLinha.id, item]);
  await pool.query(`
    INSERT INTO codigos_acesso (codigo, contrato_id, revogado_em)
    VALUES ($1, $2, NULL), ($3, $2, clock_timestamp())
  `, [codigoAtivo, contratoLinha.id, codigoRevogado]);
}

async function iniciarServidor() {
  porta = await portaLivre();
  base = `http://127.0.0.1:${porta}`;
  saidaServidor = '';
  servidor = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(porta)], {
    cwd: raiz,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: banco.urlIsolada,
      BETTER_AUTH_SECRET: 'segredo-de-teste-de-producao-com-pelo-menos-32-caracteres',
      BETTER_AUTH_URL: origemConfigurada,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const capturar = (pedaco: Buffer | string) => {
    saidaServidor = `${saidaServidor}${pedaco}`.slice(-8000);
  };
  servidor.stdout?.on('data', capturar);
  servidor.stderr?.on('data', capturar);

  const inicio = Date.now();
  while (Date.now() - inicio < 30_000) {
    if (servidor.exitCode !== null) {
      throw new Error(`O servidor de produção encerrou antes de responder.\n${saidaServidor}`);
    }
    try {
      const resposta = await fetch(`${base}/login`, { redirect: 'manual' });
      await resposta.body?.cancel();
      if (resposta.status < 500) return;
    } catch {
      // O servidor ainda não abriu a porta; tenta novamente.
    }
    await new Promise(resolveEspera => setTimeout(resolveEspera, 200));
  }
  throw new Error(`O servidor de produção não respondeu em 30 segundos.\n${saidaServidor}`);
}

async function encerrarServidor() {
  const atual = servidor;
  if (!atual || atual.exitCode !== null) return;
  const encerrou = new Promise<void>(resolveSaida => atual.once('exit', () => resolveSaida()));
  atual.kill('SIGTERM');
  const limite = setTimeout(() => {
    if (atual.exitCode === null) atual.kill('SIGKILL');
  }, 5000);
  await encerrou;
  clearTimeout(limite);
}

async function verificarCabecalhosDeCache(resposta: Response, contexto: string) {
  assert.equal(
    resposta.headers.get('cache-control'),
    'no-store, no-cache, must-revalidate, private',
    `${contexto}: Cache-Control`,
  );
  assert.equal(resposta.headers.get('pragma'), 'no-cache', `${contexto}: Pragma`);
  assert.equal(resposta.headers.get('expires'), '0', `${contexto}: Expires`);
  assert.equal(resposta.headers.get('x-accel-buffering'), 'no', `${contexto}: X-Accel-Buffering`);
  assert.equal(resposta.headers.get('x-content-type-options'), 'nosniff', `${contexto}: X-Content-Type-Options`);
  assert.equal(resposta.headers.get('x-frame-options'), 'DENY', `${contexto}: X-Frame-Options`);
  assert.equal(resposta.headers.get('referrer-policy'), 'no-referrer', `${contexto}: Referrer-Policy`);
  assert.equal(
    resposta.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=()',
    `${contexto}: Permissions-Policy`,
  );
}

function comLimite<T>(promessa: Promise<T>, ms: number, mensagem: string): Promise<T> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rejeitar) => {
    temporizador = setTimeout(() => rejeitar(new Error(mensagem)), ms);
  });
  return Promise.race([promessa, limite]).finally(() => {
    if (temporizador) clearTimeout(temporizador);
  });
}

before(async () => {
  if (!existsSync(buildId) || !existsSync(nextBin)) {
    throw new Error('Execute `npm run build` antes de `npm run test:prod`.');
  }
  banco = await bancoIsolado(url);
  await migrarBanco(banco.pool);
  await prepararDados(banco.pool);
  await iniciarServidor();
});

after(async () => {
  try {
    await encerrarServidor();
  } finally {
    try {
      await banco?.limpar();
    } finally {
      await admin.end();
    }
  }
});

test('código ativo retorna 200 com conteúdo, sem devedor e com cabeçalhos de não-cache', async () => {
  const ativa = await fetch(`${base}/consulta/${codigoAtivo}`);
  const html = await ativa.text();
  assert.equal(ativa.status, 200);
  await verificarCabecalhosDeCache(ativa, 'código ativo');
  verificarMetadataOpenGraph(html, 'código ativo');
  assert.equal(html.includes(item), true, 'a página deve exibir o item do contrato');
  assert.equal(html.includes(devedor), false, 'a página não deve expor o devedor');
});

test('imagem Open Graph genérica é pública, estática e 1200x630', async () => {
  const resposta = await fetch(`${base}/og/consulta.png`);
  assert.equal(resposta.status, 200);
  assert.equal(resposta.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await resposta.arrayBuffer());
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'deve ser um PNG');
  assert.equal(bytes.readUInt32BE(16), 1200, 'largura da imagem');
  assert.equal(bytes.readUInt32BE(20), 630, 'altura da imagem');
});

test('códigos malformados retornam 404 com cabeçalhos de não-cache', async () => {
  const casos = [
    ['código malformado (tamanho)', `${codigoAtivo}x`],
    ['código malformado (caracteres)', 'codigo-curto'],
  ] as const;
  for (const [rotulo, codigo] of casos) {
    const resposta = await fetch(`${base}/consulta/${codigo}`);
    const html = await resposta.text();
    assert.equal(resposta.status, 404, `${rotulo}: status`);
    await verificarCabecalhosDeCache(resposta, rotulo);
    assert.equal(html.includes(item), false, `${rotulo}: não deve expor o item`);
    assert.equal(html.includes(devedor), false, `${rotulo}: não deve expor o devedor`);
  }
});

test('códigos bem formados inexistentes ou revogados exibem não encontrado sem dados', async () => {
  const casos = [
    ['código inexistente', codigoInexistente],
    ['código revogado', codigoRevogado],
  ] as const;
  for (const [rotulo, codigo] of casos) {
    const resposta = await fetch(`${base}/consulta/${codigo}`);
    const html = await resposta.text();
    assert.equal(resposta.status, 200, `${rotulo}: status`);
    await verificarCabecalhosDeCache(resposta, rotulo);
    verificarMetadataOpenGraph(html, rotulo);
    assert.equal(html.includes('NEXT_HTTP_ERROR_FALLBACK;404'), true, `${rotulo}: sinal de não encontrado em streaming`);
    assert.equal(html.includes('<meta name="robots" content="noindex"/>'), true, `${rotulo}: noindex em streaming`);
    assert.equal(html.includes('Conteúdo não encontrado'), true, `${rotulo}: tela de não encontrado`);
    assert.equal(html.includes(item), false, `${rotulo}: não deve expor o item`);
    assert.equal(html.includes(devedor), false, `${rotulo}: não deve expor o devedor`);
  }
});

test('consulta exibe carregamento imediato antes do banco responder', async () => {
  const cliente = await banco.pool.connect();
  let emTransacao = false;
  try {
    await cliente.query('BEGIN');
    emTransacao = true;
    await cliente.query('LOCK TABLE contratos IN ACCESS EXCLUSIVE MODE');

    const malformada = await comLimite(
      fetch(`${base}/consulta/codigo-curto`),
      3000,
      'O 404 de código malformado não deve depender do banco.',
    );
    await malformada.body?.cancel();
    assert.equal(malformada.status, 404);

    const resposta = await comLimite(
      fetch(`${base}/consulta/${codigoAtivo}`),
      3000,
      'A resposta em streaming deve começar antes do banco responder.',
    );
    assert.equal(resposta.status, 200);
    await verificarCabecalhosDeCache(resposta, 'código ativo em streaming');
    const leitor = resposta.body?.getReader();
    assert.ok(leitor, 'a resposta deve ter corpo em streaming');
    const decodificador = new TextDecoder();
    const primeiro = await comLimite(
      leitor.read(),
      3000,
      'O HTML de carregamento deve chegar antes do banco responder.',
    );
    assert.equal(primeiro.done, false);
    const htmlInicial = decodificador.decode(primeiro.value, { stream: true });
    assert.equal(htmlInicial.includes('Carregando consulta de contrato'), true, 'deve exibir o texto de carregamento');
    assert.equal(htmlInicial.includes('role="status"'), true, 'deve anunciar o carregamento como status');
    assert.equal(htmlInicial.includes('aria-live="polite"'), true, 'deve usar região viva educada');
    assert.equal(htmlInicial.includes('aria-busy="true"'), false, 'o status não deve ficar ocupado sem transição');
    assert.equal(htmlInicial.includes('aria-hidden="true"'), true, 'blocos visuais do esqueleto não devem ser anunciados');
    assert.equal(htmlInicial.includes('<noscript>'), true, 'clientes sem JavaScript devem receber orientação');
    verificarMetadataOpenGraph(htmlInicial, 'código ativo em streaming');

    await cliente.query('ROLLBACK');
    emTransacao = false;

    let html = htmlInicial;
    while (true) {
      const proximo = await comLimite(leitor.read(), 3000, 'O restante do streaming demorou demais.');
      if (proximo.done) break;
      html += decodificador.decode(proximo.value, { stream: true });
    }
    html += decodificador.decode();
    assert.equal(html.includes(item), true, 'após liberar o banco deve exibir o item');
    assert.equal(html.includes(devedor), false, 'não deve expor o devedor');
  } finally {
    if (emTransacao) await cliente.query('ROLLBACK').catch(() => undefined);
    cliente.release();
  }
});

test('falha do banco em streaming exibe erro neutro sem dados nem código', async () => {
  await banco.pool.query('ALTER TABLE contratos RENAME TO contratos_indisponiveis');
  try {
    const resposta = await fetch(`${base}/consulta/${codigoAtivo}`);
    const html = await resposta.text();
    assert.equal(resposta.status, 200);
    await verificarCabecalhosDeCache(resposta, 'falha do banco em streaming');
    verificarMetadataOpenGraph(html, 'falha do banco em streaming');
    assert.equal(html.includes('Não foi possível carregar a consulta'), true, 'deve exibir mensagem neutra');
    assert.equal(html.includes(item), false, 'não deve expor o item');
    assert.equal(html.includes(devedor), false, 'não deve expor o devedor');
    assert.equal(saidaServidor.includes(codigoAtivo), false, 'o código não deve aparecer nos logs do servidor');
  } finally {
    await banco.pool.query('ALTER TABLE contratos_indisponiveis RENAME TO contratos');
  }
});
