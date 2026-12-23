# Controle de empréstimos

Aplicação Next.js (App Router) com TypeScript e PostgreSQL para controlar contratos de empréstimo parcelados. Um único administrador usa o painel autenticado em `/painel`; qualquer pessoa com o link opaco de um contrato pode fazer uma consulta somente leitura em `/consulta/[codigo]`.

Não há cadastro público de usuários nem recebimento de pagamentos pelo sistema. Juros, multas e notificações estão fora do escopo.

## Requisitos

- Node.js 26.0.0 ou superior (os scripts executam TypeScript nativamente)
- npm
- PostgreSQL 17 (o Compose fornece os serviços locais)

## Desenvolvimento local

Na raiz do projeto:

```sh
npm ci
cp .env.example .env
docker compose up -d --wait db
npm run db:migrate
```

O serviço `db` escuta em `127.0.0.1:55432` e o volume nomeado `postgres-data` preserva os dados entre execuções. As credenciais em `.env.example` e `compose.yaml` são apenas para uso local; não as reutilize fora desse ambiente nem versione o `.env`.

Para usar o pgAdmin local, suba também o serviço `pgadmin` (ele aguarda o `db` ficar saudável):

```sh
docker compose up -d --wait db pgadmin
```

Acesse `http://127.0.0.1:55434` com o login padrão `admin@example.com` / `admin_local`. Você pode sobrescrever esses valores com `PGADMIN_DEFAULT_EMAIL` e `PGADMIN_DEFAULT_PASSWORD` no ambiente do Compose; o pgAdmin rejeita e-mails em domínios reservados como `.test`, então use um endereço aceito pela validação dele. Ao cadastrar o servidor no pgAdmin, use host `db`, porta `5432`, banco `installments`, usuário `installments_dev` e senha `installments_dev_local`. O volume `pgadmin-data` preserva a configuração; `docker compose down --volumes` remove também esses dados. Use o pgAdmin apenas em desenvolvimento local e não o exponha fora de `127.0.0.1`.

Depois de preencher `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `ADMIN_NOME`, `ADMIN_EMAIL` e `ADMIN_SENHA` no `.env`, provisione o administrador único:

```sh
node --env-file-if-exists=.env scripts/provisionar-admin.ts
```

O provisionamento é único: se já existir um usuário, o script recusa criar outro. A conta é criada diretamente no banco, não pela interface pública; o cadastro público do Better Auth está desabilitado (`disableSignUp`). Para desenvolvimento, suba a aplicação com `npm run dev` e acesse `http://localhost:3000/login`.

### Variáveis de ambiente

| Variável | Finalidade |
| --- | --- |
| `DATABASE_URL` | Conexão PostgreSQL usada pela aplicação, migrações e provisionamento do administrador. |
| `TEST_DATABASE_URL` | Conexão exclusiva dos testes de integração. Nunca é substituída por `DATABASE_URL`. |
| `BETTER_AUTH_SECRET` | Segredo longo e aleatório do Better Auth (por exemplo, `openssl rand -base64 48`). |
| `BETTER_AUTH_URL` | URL pública da aplicação, usada como origem confiável, base dos cookies de sessão e origem absoluta da imagem Open Graph da consulta. Em produção deve ser a URL `https://`. |
| `ADMIN_NOME`, `ADMIN_EMAIL`, `ADMIN_SENHA` | Dados lidos apenas pelo script de provisionamento do administrador. A senha deve ter ao menos 8 caracteres. |

## Migrações

`npm run db:migrate` aplica em ordem os arquivos `db/migrations/NNN_descricao.sql` ainda não registrados em `schema_migrations`, cada conjunto em uma transação protegida por bloqueio de aviso no PostgreSQL. O comando pode ser repetido com segurança: migrações já aplicadas não são reexecutadas.

Mantenha as migrações aplicadas intactas; crie um novo arquivo `NNN_descricao.sql` para cada alteração. Em produção, rode as migrações antes de iniciar ou reiniciar a nova versão da aplicação.

## Testes

```sh
npm test
docker compose --profile test up -d --wait db-test
TEST_DATABASE_URL=postgresql://installments_test:installments_test_local@127.0.0.1:55433/installments_test npm run test:db
```

Para testar os cabeçalhos de cache, o streaming do carregamento e os status no build de produção (`200` para código ativo ou bem formado inexistente/revogado; `404` para código malformado) em `/consulta/[codigo]`, com o `db-test` ativo e o build concluído:

```sh
npm run build
TEST_DATABASE_URL=postgresql://installments_test:installments_test_local@127.0.0.1:55433/installments_test npm run test:prod
```

`npm test` executa somente os testes unitários, sem banco. `db-test` usa PostgreSQL 17 separado, com outro banco, usuário e porta (`127.0.0.1:55433`); os dados do serviço de testes ficam em `tmpfs` e são descartados ao parar o contêiner. `npm run test:db` e `npm run test:prod` exigem `TEST_DATABASE_URL`. As suítes criam e removem apenas schemas temporários com nomes únicos. `test:prod` sobe o servidor Next.js de produção em uma porta livre, aponta-o para esse schema temporário e verifica os cabeçalhos de não-cache em código ativo, inexistente, revogado e malformado, a metadata Open Graph/Twitter genérica e a imagem `/og/consulta.png` 1200×630 sem dados do contrato, o envio imediato do esqueleto antes do banco responder (com a tabela bloqueada), a tela de não encontrado em streaming para inexistente/revogado e o `404` local para malformado, sem tocar no banco de desenvolvimento. O usuário de teste precisa de permissão para criar schemas em um banco dedicado a testes; não aponte a variável para um banco de desenvolvimento compartilhado nem para produção.

Para parar somente o banco de testes ou encerrar os dois serviços:

```sh
docker compose --profile test stop db-test
docker compose --profile test down
```

`down` mantém o volume de desenvolvimento. Não acrescente `--volumes` se quiser preservar os dados. Se usou `docker compose -p <projeto>` ao iniciar, use o mesmo nome ao parar os serviços.

## Produção

### Build e execução

```sh
npm ci
npm run build
npm run start
```

Defina `DATABASE_URL`, `BETTER_AUTH_SECRET` e `BETTER_AUTH_URL` no ambiente do processo. O segredo deve ser diferente do usado em desenvolvimento e nunca deve ir para o repositório. O pool e a configuração de autenticação são criados sob demanda, de modo que o build não exige as variáveis.

### HTTPS

Publique a aplicação atrás de um proxy reverso com TLS (por exemplo, Nginx, Caddy ou um balanceador gerenciado) e redirecione todo o tráfego HTTP para HTTPS. Configure `BETTER_AUTH_URL` com a URL pública `https://`; os cookies de sessão devem permanecer `Secure` e `HttpOnly`. Não exponha a porta do servidor Node diretamente à internet e não registre cabeçalhos `Cookie` em logs.

A aplicação já envia `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` e `Permissions-Policy` em todas as rotas. As respostas de `/consulta/...` recebem `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, `Expires: 0` e `X-Accel-Buffering: no`, além de serem renderizadas dinamicamente sem cache. Mantenha essa configuração no proxy (não habilite cache de borda para `/consulta/` nem bufferize o streaming).

### Consulta pública e logs

O endereço `/consulta/[codigo]` usa um código opaco e imprevisível por contrato, resolvido exclusivamente pelo código no servidor. A resposta contém apenas item, resumo, totais, cronograma e histórico de pagamentos daquele contrato, sem dados do devedor, revisões internas, chaves de idempotência ou outros contratos. A página exibe um esqueleto de carregamento imediato antes de acessar o banco. Código malformado retorna `404` sem consultar o banco; código bem formado inexistente ou revogado exibe a tela de não encontrado em streaming, com `noindex` e sem dados do contrato (HTTP `200`). O streaming do Next.js substitui o esqueleto pelo resultado com scripts inline; clientes sem JavaScript permanecem no esqueleto e recebem uma orientação para ativar o JavaScript. A página publica metadata Open Graph/Twitter genérica e estática, com imagem 1200×630 em `/og/consulta.png` e URL absoluta baseada em `BETTER_AUTH_URL`, sem item, valores, devedor ou código. Regenerar o link ou trocar o devedor antes do primeiro pagamento invalida o código anterior imediatamente.

**Não registre códigos de consulta em logs.** Configure o proxy reverso e qualquer coletor de logs ou erros para não gravar o caminho completo de `/consulta/` (por exemplo, use um caminho fixo como `/consulta/[redigido]` no log de acesso ou desative o log de acesso apenas nessa rota). Evite também registrar a URL completa em relatórios de erro, métricas ou ferramentas de terceiros.

### Backups

Faça backups regulares do banco com `pg_dump`, preferencialmente em formato custom, e armazene-os criptografados fora do servidor da aplicação:

```sh
pg_dump --format=custom --no-owner --file=backup.dump "$DATABASE_URL"
```

Não dependa apenas de snapshots do volume: mantenha cópias com retenção definida e teste periodicamente a restauração em um banco isolado:

```sh
createdb banco_restauracao
pg_restore --no-owner --dbname=banco_restauracao backup.dump
```

Depois de restaurar, aplique as migrações pendentes e valide contratos, pagamentos, estornos e códigos de acesso antes de apontar a aplicação para o banco restaurado. Proteja os backups porque eles contêm dados pessoais dos devedores e hashes de senha. O código de consulta ativo também é um segredo operacional: um backup restaurado mantém os links válidos.
