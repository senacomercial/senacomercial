-- Migração aditiva do canal em tempo real do Jarvis.
-- Não altera jarvis_paineis, jarvis_respostas nem jarvis_status.
-- Não executar em produção a partir deste PR. Aplicar só depois da revisão,
-- e só quando JARVIS_TEMPO_REAL_ATIVO for ligado.
-- seq é BIGINT atribuído por jarvis_evento_seq no commit, não BIGSERIAL.

CREATE TABLE IF NOT EXISTS jarvis_eventos (
  seq BIGINT PRIMARY KEY,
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

CREATE TABLE IF NOT EXISTS jarvis_evento_seq (
  id SMALLINT PRIMARY KEY,
  valor BIGINT NOT NULL
);

INSERT INTO jarvis_evento_seq (id, valor)
VALUES (1, 0)
ON CONFLICT (id) DO NOTHING;
