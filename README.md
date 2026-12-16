# Controle de empréstimos

O repositório contém o cálculo de parcelas e o serviço de cadastro e revisão de contratos. Ainda não há aplicação web, autenticação, consulta pública nem comandos para registrar pagamentos ou estornos.

## Desenvolvimento local

Pré-requisitos: Node.js 26.0.0 ou superior (os scripts executam TypeScript nativamente), npm e Docker com Compose v2.

Na raiz do projeto:

```sh
npm ci
cp .env.example .env
docker compose up -d --wait db
npm run db:migrate
```

O serviço `db` executa PostgreSQL 17 e escuta em `127.0.0.1:55432`. A variável `DATABASE_URL` é usada pelo comando de migração, que aplica as versões pendentes de `db/migrations/` em ordem e não reaplica versões já registradas. Mantenha as migrações aplicadas intactas; crie um novo arquivo `NNN_descricao.sql` para cada alteração. O volume nomeado `postgres-data` preserva os dados entre execuções. As credenciais em `.env.example` e `compose.yaml` são apenas para uso local; não reutilize fora desse ambiente nem versione o `.env`.

## Testes

```sh
npm test
docker compose --profile test up -d --wait db-test
npm run test:db
```

`npm test` executa somente os testes unitários, sem banco. `db-test` usa PostgreSQL 17 separado, com outro banco, usuário e porta (`127.0.0.1:55433`); os dados do serviço de testes são descartados ao parar o contêiner. `npm run test:db` exige `TEST_DATABASE_URL` e nunca usa `DATABASE_URL` como alternativa. A suíte cria e remove apenas schemas temporários com nomes únicos. O usuário de teste precisa de permissão para criar schemas em um banco dedicado a testes; não aponte a variável para um banco de desenvolvimento compartilhado nem para produção.

Para parar somente o banco de testes ou encerrar os dois serviços:

```sh
docker compose --profile test stop db-test
docker compose --profile test down
```

`down` mantém o volume de desenvolvimento. Não acrescente `--volumes` se quiser preservar os dados. Se usou `docker compose -p <projeto>` ao iniciar, use o mesmo nome ao parar os serviços.
