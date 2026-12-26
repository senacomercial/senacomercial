-- Papéis de acesso restrito. NÃO executar a partir deste PR.
-- Rodar só depois da revisão, no Neon, com um administrador, e só na ativação.
-- Troque as senhas por valores gerados fora do git e grave-os só em variável de ambiente.
-- O dashboard de clientes continua com o papel atual; estes papéis só enxergam tabelas sena_.

-- CREATE ROLE sena_hibrido_app LOGIN PASSWORD 'defina-fora-do-git';
-- CREATE ROLE sena_hibrido_leitura LOGIN PASSWORD 'defina-fora-do-git';
-- CREATE ROLE sena_financeiro_leitura LOGIN PASSWORD 'defina-fora-do-git';

-- GRANT CONNECT ON DATABASE neondb TO sena_hibrido_app, sena_hibrido_leitura, sena_financeiro_leitura;
-- GRANT USAGE ON SCHEMA public TO sena_hibrido_app, sena_hibrido_leitura, sena_financeiro_leitura;

-- GRANT SELECT, INSERT, UPDATE ON
--   sena_cofre_arquivos, sena_cofre_tarefas, sena_cofre_clientes,
--   sena_ia_mensagens, sena_ia_disparos, sena_ia_respostas,
--   sena_drive_webhook, sena_drive_canal, sena_sync_estado, sena_sync_lock,
--   sena_conferencia_avisos, sena_drive_pastas
-- TO sena_hibrido_app;

-- GRANT SELECT, INSERT, UPDATE ON sena_cofre_financeiro TO sena_hibrido_app;

-- GRANT SELECT ON
--   sena_cofre_arquivos, sena_cofre_tarefas, sena_cofre_clientes,
--   sena_ia_mensagens, sena_ia_disparos, sena_ia_respostas,
--   sena_conferencia_avisos
-- TO sena_hibrido_leitura;

-- GRANT SELECT ON sena_cofre_financeiro, sena_conferencia_avisos TO sena_financeiro_leitura;

-- Sem GRANT DELETE. Sem acesso a "Client", "ClientMessage" nem jarvis_*.
