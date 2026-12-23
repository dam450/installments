# Carregamento imediato na consulta de contrato

## Intenção e por quê

Hoje `/consulta/[codigo]` só envia HTML depois de consultar o PostgreSQL. Quando o banco está com cold start (ou a conexão demora), o visitante encara uma tela vazia até a resposta chegar. Queremos mostrar um estado de carregamento imediatamente, sem expor dados de nenhum contrato.

## Objetivos

- Exibir um esqueleto de carregamento assim que o navegador recebe a resposta, antes de qualquer acesso ao banco.
- Manter `404` HTTP real para códigos malformados, validados localmente sem banco.
- Exibir a tela de "Conteúdo não encontrado" para código bem formado porém inexistente ou revogado, sem conteúdo do contrato e com `noindex`.
- Preservar os cabeçalhos de não-cache e a segurança da resposta em streaming.
- Não adicionar JavaScript de aplicação, API separada nem cache. O streaming do Next.js usa seus scripts inline para substituir o esqueleto; clientes sem JavaScript permanecem no esqueleto com uma orientação para ativar o JavaScript.

## Não-objetivos

- Manter status HTTP `404` para código bem formado inexistente ou revogado (passará a `200` com a tela de não encontrado, `noindex`, como efeito do streaming — decisão explícita).
- Aquecer o banco ou mudar o provedor/estratégia de conexão.
- Alterar cálculo, pagamentos, revisões ou regras de negócio.

## Restrições

- Assim que o fallback de `<Suspense>` é enviado, o status HTTP vira `200` e não pode mais mudar; `notFound()` posterior vira tela de não encontrado em streaming com `<meta name="robots" content="noindex">`.
- O código de consulta continua sendo resolvido exclusivamente pelo servidor e nunca aparece em logs.
- A consulta pública continua retornando somente item, resumo, totais, cronograma e histórico de pagamentos.

## Abordagens consideradas

1. **`loading.tsx` na rota** — simples, mas inicia o streaming antes de qualquer validação; até código malformado deixaria de retornar `404`. Rejeitada.
2. **Checagem rápida de existência no banco antes do `<Suspense>`** — preserva `404`, mas cai no mesmo cold start e o esqueleto só apareceria depois. Rejeitada após constatar que a lentidão é a conexão.
3. **Validação local de formato + `<Suspense>` dentro da página** — escolhida: formato inválido retorna `404` sem banco; formato válido mostra o esqueleto na hora e consulta o banco em um componente assíncrono filho.

## Desenho escolhido

- `src/app/consulta/[codigo]/page.tsx`: mantém `dynamic = 'force-dynamic'` e metadata; valida o formato do código (`/^[A-Za-z0-9_-]{43}$/`) antes de qualquer banco e chama `notFound()` se malformado. Renderiza o cabeçalho e um `<Suspense fallback={<EsqueletoConsulta />}>` envolvendo o componente assíncrono de conteúdo.
- Componente de conteúdo (server component assíncrono): obtém pool e data de referência no request, chama `consultarContratoPorCodigo` e converte `ErroNaoEncontrado` em `notFound()`; renderiza o mesmo markup atual (resumo, cronograma, histórico).
- `EsqueletoConsulta`: server component acessível (`role="status"`, `aria-live="polite"`, `aria-busy="true"`, texto visualmente oculto "Carregando consulta de contrato…") com blocos `aria-hidden="true"` imitando o cartão de resumo e as tabelas.
- `src/styles/globals.css`: classes de placeholder com animação suave e respeito a `prefers-reduced-motion`.
- Documentação e testes: atualizar `AGENTS.md`, `README.md` e `deploy.md` para a nova semântica; atualizar `consulta.producao.integration.ts` para cobrir código ativo (200 + conteúdo), malformados (404 + cabeçalhos), inexistente/revogado (200 + cabeçalhos + `noindex` + tela de não encontrado + ausência de dados do contrato) e a presença do estado de carregamento no HTML. Verificação inclui `tsc`, testes unitários, `test:db`, build e `test:prod`.

## Decisões do implementador

- Usar o próprio `<Suspense>` na página em vez de `loading.tsx`, para validar formato antes de iniciar o streaming.
- Manter o esqueleto sem valores financeiros ou nomes; apenas blocos visuais e texto de status para leitor de tela.
- Extrair o conteúdo assíncrono para arquivo próprio na rota, reutilizando `consultarContratoPorCodigo` sem alterar o módulo de consulta.
