CREATE TABLE devedores (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    nome text NOT NULL CHECK (nome ~ '[^[:space:]]'),
    criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contratos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    devedor_id uuid NOT NULL REFERENCES devedores (id),
    item text NOT NULL CHECK (item ~ '[^[:space:]]'),
    total_centavos bigint NOT NULL CHECK (total_centavos BETWEEN 1 AND 9007199254740991),
    quantidade_parcelas bigint NOT NULL CHECK (quantidade_parcelas BETWEEN 1 AND total_centavos),
    primeiro_vencimento date NOT NULL CHECK (primeiro_vencimento BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE revisoes_contrato (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    contrato_id uuid NOT NULL REFERENCES contratos (id),
    devedor_id_anterior uuid NOT NULL REFERENCES devedores (id),
    item_anterior text NOT NULL CHECK (item_anterior ~ '[^[:space:]]'),
    total_centavos_anterior bigint NOT NULL CHECK (total_centavos_anterior BETWEEN 1 AND 9007199254740991),
    quantidade_parcelas_anterior bigint NOT NULL CHECK (quantidade_parcelas_anterior BETWEEN 1 AND total_centavos_anterior),
    primeiro_vencimento_anterior date NOT NULL CHECK (primeiro_vencimento_anterior BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    revisado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX revisoes_por_contrato ON revisoes_contrato (contrato_id, id);

CREATE TABLE pagamentos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    contrato_id uuid NOT NULL REFERENCES contratos (id),
    valor_centavos bigint NOT NULL CHECK (valor_centavos BETWEEN 1 AND 9007199254740991),
    data_pagamento date NOT NULL CHECK (data_pagamento BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    chave_idempotencia text NOT NULL CHECK (chave_idempotencia ~ '[^[:space:]]'),
    registrado_em timestamptz NOT NULL DEFAULT now(),
    UNIQUE (contrato_id, chave_idempotencia)
);

CREATE TABLE estornos (
    pagamento_id uuid PRIMARY KEY REFERENCES pagamentos (id),
    estornado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE codigos_acesso (
    codigo text PRIMARY KEY CHECK (codigo ~ '^[A-Za-z0-9_-]{43}$'),
    contrato_id uuid NOT NULL REFERENCES contratos (id),
    criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    revogado_em timestamptz
);

CREATE UNIQUE INDEX codigo_ativo_por_contrato ON codigos_acesso (contrato_id) WHERE revogado_em IS NULL;
