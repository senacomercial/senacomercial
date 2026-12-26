-- Migração aditiva da arquitetura híbrida SENA.
-- Não altera Client, ClientMessage, User, jarvis_* nem neon_auth.
-- Não executar em produção a partir deste PR.
-- Aplicar só depois da revisão, em banco de teste primeiro, e só quando for ligar SENA_HIBRIDO_ATIVO.
-- Nada aqui apaga linha. Cancelamento e remoção no Drive viram status/inativo.

CREATE TABLE IF NOT EXISTS sena_cofre_arquivos (
  file_id TEXT PRIMARY KEY,
  caminho TEXT NOT NULL,
  tipo TEXT NOT NULL,
  nome TEXT NOT NULL,
  md5 TEXT,
  modified_time TEXT,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  inativo_motivo TEXT,
  conteudo_hash TEXT,
  visto_em BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS sena_cofre_arquivos_caminho_idx ON sena_cofre_arquivos (caminho);

CREATE TABLE IF NOT EXISTS sena_cofre_tarefas (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  dados JSONB NOT NULL,
  inativo BOOLEAN NOT NULL DEFAULT FALSE,
  inativo_motivo TEXT,
  atualizado_em BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sena_cofre_clientes (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  marca TEXT NOT NULL,
  status TEXT NOT NULL,
  dados JSONB NOT NULL,
  inativo BOOLEAN NOT NULL DEFAULT FALSE,
  inativo_motivo TEXT,
  atualizado_em BIGINT NOT NULL
);

-- Financeiro em tabela própria, para receber GRANT mais restrito.
CREATE TABLE IF NOT EXISTS sena_cofre_financeiro (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  dados JSONB NOT NULL,
  inativo BOOLEAN NOT NULL DEFAULT FALSE,
  inativo_motivo TEXT,
  atualizado_em BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sena_ia_mensagens (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  conversa_id TEXT,
  dados JSONB NOT NULL,
  ts BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS sena_ia_mensagens_ts_idx ON sena_ia_mensagens (ts ASC);

CREATE TABLE IF NOT EXISTS sena_ia_disparos (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  dados JSONB NOT NULL,
  ts BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sena_ia_respostas (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  dados JSONB NOT NULL,
  ts BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sena_drive_webhook (
  chave TEXT PRIMARY KEY,
  dados JSONB NOT NULL,
  recebido_em BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sena_drive_canal (
  id TEXT PRIMARY KEY,
  resource_id TEXT,
  expiration BIGINT,
  page_token TEXT,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sena_sync_estado (
  id SMALLINT PRIMARY KEY,
  page_token TEXT,
  pending BOOLEAN NOT NULL DEFAULT FALSE,
  ultima_carga_em BIGINT,
  ultima_sync_em BIGINT
);

INSERT INTO sena_sync_estado (id, page_token, pending, ultima_carga_em, ultima_sync_em)
VALUES (1, '', FALSE, 0, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS sena_sync_lock (
  id SMALLINT PRIMARY KEY,
  dono TEXT NOT NULL,
  ate BIGINT NOT NULL
);

INSERT INTO sena_sync_lock (id, dono, ate)
VALUES (1, '', 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS sena_conferencia_avisos (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  registro_id TEXT NOT NULL,
  caminho TEXT,
  motivo TEXT NOT NULL,
  detalhe TEXT,
  desde BIGINT NOT NULL,
  visto_em BIGINT NOT NULL,
  resolvido_em BIGINT
);

CREATE TABLE IF NOT EXISTS sena_drive_pastas (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  parent_id TEXT,
  caminho TEXT
);
