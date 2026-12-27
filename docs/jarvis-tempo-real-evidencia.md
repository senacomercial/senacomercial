# Evidência de testes — Jarvis tempo real

Data: 2026-12-26. Revisão do PR #28. Ambiente: mock local + Postgres 16 local só com dados de teste. Chaves fictícias. Nenhum lead real. Nenhuma conexão com o Neon de produção. Nenhuma migração executada em produção.

Comando: `npm test`

Resultado desta revisão:

- 34 testes Node: 34 ok, 0 falha
- 5 testes Python dos clientes: 5 ok, 0 falha

Regressões cobertas:

1. Postgres local reproduz o furo do `BIGSERIAL` (seq 2 visível antes do seq 1). Com `UPDATE jarvis_evento_seq` o segundo insert espera o commit do primeiro; a ordem de `seq` coincide com a visibilidade.
2. Cliente parte fila com 51 eventos em fatias de 50; a fila esvazia.
3. Lote misto grava os válidos; o recusado (`telefone` fictício) fica em `recusados` e no spool local, sem o número no JSON de resposta nem no arquivo de recusados.
4. `GET /bots` lê `cursor_seq` antes dos snapshots; o adaptador usa `cursor_seq` na primeira conexão.
5. SSE ocioso consulta só `jarvis_evento_seq`, não a tabela de eventos.

A revisão citou Postgres 17; neste ambiente o motor local disponível foi o PostgreSQL 16.16. O comportamento de `BIGSERIAL` versus lock de linha é o mesmo.

Saída completa: artefato local `jarvis-tempo-real-revisao-testes.txt`.
