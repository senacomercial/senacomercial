# Evidência de testes — Jarvis tempo real

Data: 2026-12-26. Ambiente: mock local, Postgres em memória, chaves fictícias, dados de teste. Nenhum lead real. Nenhuma conexão com o Neon de produção. Nenhuma migração executada em produção.

Comando: `npm test`

Resultado:

- 29 testes Node: 29 ok, 0 falha
- 2 testes Python dos clientes: 2 ok, 0 falha

Cobertura principal:

- recurso desligado: rotas novas 404; status e painéis antigos seguem 200
- escrita só com chave do bot; leitura só com `JARVIS_READ_KEY`
- lote do SDR com agregados (leads, fila, disparados, agendados, funil, status)
- reenvio do mesmo `evento_id` não duplica
- recusa telefone de lead e campo bancário `conta`
- `GET /eventos?desde=` recupera seq
- SSE com `Last-Event-ID`, evento `reconectar`, sem chave no corpo
- escrita e leitura em “instâncias” diferentes via o mesmo store simulado
- clientes Python: lote + SSE no mock HTTP

Saída completa: artefato local da execução `jarvis-tempo-real-testes.txt` (29 Node + 2 Python, OK).
