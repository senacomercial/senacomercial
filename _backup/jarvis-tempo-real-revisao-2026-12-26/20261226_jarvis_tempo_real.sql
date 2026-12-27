-- Migração aditiva do canal em tempo real do Jarvis.
-- Não altera jarvis_paineis, jarvis_respostas nem jarvis_status.
-- Não executar em produção a partir deste PR. Aplicar só depois da revisão,
-- e só quando JARVIS_TEMPO_REAL_ATIVO for ligado.

CREATE TABLE IF NOT EXISTS jarvis_eventos (
  seq BIGSERIAL PRIMARY KEY,
  evento_id TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL,
  tipo TEXT NOT NULL,
  dados JSONB NOT NULL,
  ts BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS jarvis_eventos_ts_idx ON jarvis_eventos (ts ASC);

CREATE TABLE IF NOT EXISTS jarvis_bot_estado (
  bot_id TEXT PRIMARY KEY,
  dados JSONB NOT NULL,
  atualizado_em BIGINT NOT NULL,
  seq BIGINT NOT NULL
);
