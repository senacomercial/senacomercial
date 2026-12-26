-- Aditivo: corrige a ordem de visibilidade do seq.
-- Não apaga jarvis_eventos. Não executar em produção a partir deste PR.

CREATE TABLE IF NOT EXISTS jarvis_evento_seq (
  id SMALLINT PRIMARY KEY,
  valor BIGINT NOT NULL
);

INSERT INTO jarvis_evento_seq (id, valor)
VALUES (1, 0)
ON CONFLICT (id) DO NOTHING;

UPDATE jarvis_evento_seq
SET valor = GREATEST(valor, COALESCE((SELECT MAX(seq) FROM jarvis_eventos), 0))
WHERE id = 1;

-- Se a tabela nasceu com BIGSERIAL, o INSERT novo passa a informar seq.
ALTER TABLE jarvis_eventos ALTER COLUMN seq DROP DEFAULT;
