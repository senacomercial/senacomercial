-- Correção aditiva da sincronização híbrida. Não apaga linha.
-- Não executar em produção a partir deste PR.
-- Aplicar depois da revisão, em banco de teste primeiro, e só quando for republicar o espelho.
-- A API não cria coluna sozinha.

ALTER TABLE sena_sync_estado
  ADD COLUMN IF NOT EXISTS trabalho JSONB;
