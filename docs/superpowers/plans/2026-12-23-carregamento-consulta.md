# Carregamento Imediato da Consulta Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Exibir um esqueleto de carregamento imediato em `/consulta/[codigo]` antes de acessar o banco, mantendo `404` HTTP para códigos malformados e exibindo a tela de não encontrado em streaming para códigos inexistentes/revogados.

**Architecture:** A página valida o formato do código localmente e chama `notFound()` antes de iniciar o streaming; códigos bem formados renderizam o cabeçalho e um `<Suspense fallback={<EsqueletoConsulta />}>` envolvendo um server component assíncrono que consulta o banco e mantém o markup atual. A resposta em streaming preserva os cabeçalhos de não-cache/segurança e recebe `X-Accel-Buffering: no` para o proxy não segurar o esqueleto.

**Tech Stack:** Next.js 16 (App Router, React 19 server components e streaming), TypeScript, PostgreSQL via `pg`, `node --test` e CSS puro.

**Spec:** `docs/superpowers/specs/2026-12-23-carregamento-consulta-design.md`

## Global Constraints

- Código de consulta opaco com formato exato `^[A-Za-z0-9_-]{43}$`; resolver o contrato exclusivamente pelo código no servidor.
- A consulta pública retorna somente item, resumo, totais, cronograma e histórico de pagamentos; nunca devedor, contatos, anotações internas ou outros contratos.
- Não usar cache para `/consulta/`: `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, `Expires: 0`; `dynamic = 'force-dynamic'`.
- Não registrar códigos de consulta em logs.
- Sem API de negócio separada e sem JavaScript de aplicação adicional; o streaming do Next.js usa scripts inline para substituir o esqueleto (clientes sem JavaScript permanecem no esqueleto com orientação para ativar o JavaScript). Sem alterar o módulo de cálculo nem as regras financeiras.
- Node `>= 26.0.0`, Next `^16.5.2`, `pg` `^8.23.1` conforme `package.json`.

## Review Focus

- Proxy reverso/Nginx bufferizando o streaming e escondendo o esqueleto: a resposta deve trazer `X-Accel-Buffering: no` e o `deploy.md` deve configurar `proxy_buffering off` em `/consulta/`.
- Código malformado não pode tocar o banco: deve retornar `404` mesmo com a tabela `contratos` bloqueada.
- Código bem formado inexistente/revogado nunca pode vazar dados do contrato: deve exibir "Conteúdo não encontrado" com `200`, `noindex` e sem item/devedor.
- Cabeçalhos de não-cache e segurança precisam sobreviver ao streaming e ao `404`.
- Leitor de tela deve ouvir o estado de carregamento sem que os blocos visuais do esqueleto sejam anunciados como conteúdo.

---

### Task 1: Consulta em streaming com esqueleto imediato e 404 local

**Files:**
- Modify: `src/server/contratos/consulta.ts:28-58`
- Create: `src/app/consulta/[codigo]/esqueleto.tsx`
- Create: `src/app/consulta/[codigo]/conteudo.tsx`
- Modify: `src/app/consulta/[codigo]/page.tsx`
- Modify: `src/styles/globals.css`
- Modify: `next.config.mjs`
- Test: `src/server/contratos/consulta.producao.integration.ts:170-190`

**Interfaces:**
- Consumes: `consultarContratoPorCodigo(pool: Pool, codigo: string, dataReferencia: string): Promise<ConsultaPublicaContrato>`; `ErroNaoEncontrado`; `formatarDataCivil`, `formatarMoeda`, `classeEstado` de `@/utils/formato.ts`; `dataCivilSaoPaulo`, `obterPool` de `src/server/runtime.ts`.
- Produces: `codigoDeConsultaBemFormado(codigo: string): boolean` exportado por `src/server/contratos/consulta.ts`; `EsqueletoConsulta()` em `esqueleto.tsx`; `ConteudoConsulta({ codigo }: { codigo: string })` em `conteudo.tsx`.

- [ ] **Step 1: Atualizar o teste de produção para o novo contrato**

Substituir o teste atual de `consulta.producao.integration.ts` (linhas 170-190) por um helper de limite e quatro testes. Adicionar perto dos helpers:

```ts
function comLimite<T>(promessa: Promise<T>, ms: number, mensagem: string): Promise<T> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rejeitar) => {
    temporizador = setTimeout(() => rejeitar(new Error(mensagem)), ms);
  });
  return Promise.race([promessa, limite]).finally(() => {
    if (temporizador) clearTimeout(temporizador);
  });
}
```

E os testes:

```ts
test('código ativo retorna 200 com conteúdo, sem devedor e com cabeçalhos de não-cache', async () => {
  const ativa = await fetch(`${base}/consulta/${codigoAtivo}`);
  const html = await ativa.text();
  assert.equal(ativa.status, 200);
  await verificarCabecalhosDeCache(ativa, 'código ativo');
  assert.equal(ativa.headers.get('x-accel-buffering'), 'no');
  assert.equal(html.includes(item), true, 'a página deve exibir o item do contrato');
  assert.equal(html.includes(devedor), false, 'a página não deve expor o devedor');
});

test('códigos malformados retornam 404 com cabeçalhos de não-cache', async () => {
  const casos = [
    ['código malformado (tamanho)', `${codigoAtivo}x`],
    ['código malformado (caracteres)', 'codigo-curto'],
  ] as const;
  for (const [rotulo, codigo] of casos) {
    const resposta = await fetch(`${base}/consulta/${codigo}`);
    await resposta.body?.cancel();
    assert.equal(resposta.status, 404, `${rotulo}: status`);
    await verificarCabecalhosDeCache(resposta, rotulo);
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
    assert.equal(htmlInicial.includes('aria-busy="true"'), true, 'deve marcar o esqueleto como ocupado');

    await cliente.query('ROLLBACK');
    emTransacao = false;

    let html = htmlInicial;
    while (true) {
      const proximo = await leitor.read();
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
```

- [ ] **Step 2: Rodar o teste para confirmar que falha pelos motivos esperados**

Run: `npm run build && npm run test:prod`
Expected: o build passa com o código antigo e o `test:prod` falha — `x-accel-buffering` ausente no código ativo, inexistente/revogado retornando `404` em vez de `200`, e o teste de streaming estourando o limite de 3s antes do banco responder.

- [ ] **Step 3: Exportar a validação de formato em `src/server/contratos/consulta.ts`**

Criar `export function codigoDeConsultaBemFormado(codigo: string): boolean` que retorna `typeof codigo === 'string' && CODIGO_VALIDO.test(codigo)` e usá-la no lugar da checagem inline em `consultarContratoPorCodigo`.

- [ ] **Step 4: Criar `src/app/consulta/[codigo]/esqueleto.tsx`**

Server component `EsqueletoConsulta()` retornando um contêiner `role="status" aria-live="polite" aria-busy="true"`, com `<p className="sr-only">Carregando consulta de contrato…</p>`, seguido de blocos `aria-hidden="true"` que imitam o layout final: um `section.cartao` com cabeçalho (título, texto e etiqueta) e quatro `div.indicador` dentro de `div.indicadores`, mais dois `section.cartao` com título e linhas de tabela. Usar spans com classes `esqueleto` e variantes (`esqueleto-titulo`, `esqueleto-texto`, `esqueleto-valor`, `esqueleto-etiqueta`, `esqueleto-linha`), sem valores financeiros ou nomes.

- [ ] **Step 5: Criar `src/app/consulta/[codigo]/conteudo.tsx`**

Mover para o server component assíncrono `ConteudoConsulta({ codigo }: { codigo: string })` a busca (`const hoje = dataCivilSaoPaulo(); try { ... consultarContratoPorCodigo(obterPool(), codigo, hoje) } catch (erro) { if (erro instanceof ErroNaoEncontrado) notFound(); throw erro; }`) e o markup atual das três seções (cartão de resumo, cronograma e histórico de pagamentos), preservando exatamente os textos e colunas existentes. O retorno deve ser um fragmento com as três `section.cartao`.

- [ ] **Step 6: Reescrever `src/app/consulta/[codigo]/page.tsx`**

Manter `dynamic = 'force-dynamic'` e `metadata`. A página valida `codigoDeConsultaBemFormado(codigo)` e chama `notFound()` antes de qualquer acesso ao banco; caso contrário renderiza `<main>` com o cabeçalho atual (`Consulta de contrato` e `Consulta pública somente leitura.`) e `<Suspense fallback={<EsqueletoConsulta />}><ConteudoConsulta codigo={codigo} /></Suspense>`.

- [ ] **Step 7: Adicionar os estilos do esqueleto em `src/styles/globals.css`**

Definir `.esqueleto` (bloco com gradiente suave e animação), as variantes de largura/altura, `.esqueleto-cabecalho` e `.esqueleto-linhas` para espaçamento vertical, `@keyframes esqueleto-brilho` e `@media (prefers-reduced-motion: reduce) { .esqueleto { animation: none; } }`. As cores devem usar a paleta existente (`#e7ecf3`, `#f3f6fa`).

- [ ] **Step 8: Adicionar `X-Accel-Buffering: no` em `next.config.mjs`**

Na regra de headers de `source: '/consulta/:path*'`, acrescentar `{ key: 'X-Accel-Buffering', value: 'no' }`.

- [ ] **Step 9: Verificar tipos, build e testes de produção**

Run:
```sh
npx tsc --noEmit
npm test
npm run build
npm run test:prod
```
Expected: todos passam; `test:prod` com 4 testes passando (incluindo o streaming com tabela bloqueada).

- [ ] **Step 10: Commit**

```bash
git add src/server/contratos/consulta.ts src/server/contratos/consulta.producao.integration.ts src/app/consulta/[codigo]/page.tsx src/app/consulta/[codigo]/conteudo.tsx src/app/consulta/[codigo]/esqueleto.tsx src/styles/globals.css next.config.mjs
git commit -m "feat: exibe carregamento imediato na consulta de contrato"
```

---

### Task 2: Documentação e proxy para a nova semântica

**Files:**
- Modify: `AGENTS.md` (arquivo não rastreado; alterar localmente sem adicionar ao git)
- Modify: `README.md:66,104`
- Modify: `deploy.md` (arquivo não rastreado; alterar localmente sem adicionar ao git)
- Add/commit: `docs/superpowers/specs/2026-12-23-carregamento-consulta-design.md`, `docs/superpowers/plans/2026-12-23-carregamento-consulta.md`

**Interfaces:**
- Consumes: comportamento entregue na Task 1 (`404` local para malformado, esqueleto em streaming, `200` + não encontrado para inexistente/revogado, `X-Accel-Buffering: no`).
- Produces: documentação operacional coerente com o comportamento real.

- [ ] **Step 1: Atualizar `AGENTS.md`**

Na seção de arquitetura, trocar a frase sobre o link antigo retornar `404` por: exibir carregamento imediato antes de acessar o banco; código malformado retorna `404` sem consultar o banco; código bem formado inexistente ou revogado renderiza a tela de não encontrado em streaming, com `noindex` e sem dados do contrato (HTTP `200`); regenerar o código invalida o anterior imediatamente. Ajustar também a etapa 5 para citar essa cobertura no teste de produção.

- [ ] **Step 2: Atualizar `README.md`**

Na descrição dos testes de produção, mencionar que a suíte cobre o streaming do carregamento, `200` ativo/inexistente/revogado e `404` malformado. Na descrição de `/consulta/[codigo]`, substituir "Código inexistente ou revogado retorna `404`" pela nova semântica (malformado `404` sem banco; inexistente/revogado com tela de não encontrado, `200` e `noindex`, sem dados; esqueleto imediato antes do banco).

- [ ] **Step 3: Atualizar `deploy.md`**

- No bloco `location /consulta/` do Nginx, adicionar `proxy_buffering off;` junto de `proxy_cache off;` e comentar que o streaming do esqueleto não deve ser bufferizado.
- Na seção 9, separar o check com `curl` de código malformado (espera `404` + cabeçalhos de não-cache) do check de código bem formado inexistente (espera `200`, `noindex` e tela "Conteúdo não encontrado" + cabeçalhos de não-cache).
- Na seção 12 (solução de problemas), atualizar a linha sobre link 404 para a nova semântica; na seção 13, ajustar o item de verificação de status/cabeçalhos.

- [ ] **Step 4: Verificar que não restaram afirmações antigas e que o diff está limpo**

Run:
```sh
grep -rn "inexistente ou revogado retorna\|retorna 404\|retornam 404" AGENTS.md README.md deploy.md
git diff --check
```
Expected: nenhuma ocorrência de código bem formado inexistente/revogado retornando `404`; `git diff --check` sem saída.

- [ ] **Step 5: Commit dos arquivos rastreados**

```bash
git add README.md docs/superpowers/specs/2026-12-23-carregamento-consulta-design.md docs/superpowers/plans/2026-12-23-carregamento-consulta.md
git commit -m "docs: documenta carregamento imediato da consulta"
```

---

### Task 3: Revisão independente final

**Files:** nenhum arquivo novo; corrigir conforme achados.

- [ ] **Step 1: Rodar a suíte completa**

Run:
```sh
npx tsc --noEmit
npm test
npm run test:db
npm run build
npm run test:prod
```
Expected: todos passam sem regressão nos testes unitários, de integração e de produção.

- [ ] **Step 2: Solicitar revisão independente do conjunto**

Disparar um subagente revisor (outro agente, não o implementador) com o diff da branch e os textos de `AGENTS.md` e do spec, pedindo inspeção de: streaming real antes do banco, `404` malformado sem banco, não vazamento de dados em inexistente/revogado, cabeçalhos de não-cache/segurança (`X-Accel-Buffering` incluído), acessibilidade do esqueleto e docs/proxy. Corrigir achados bloqueantes/importantes e revalidar os comandos do Step 1.
