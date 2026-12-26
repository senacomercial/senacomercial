# Evidência dos testes — arquitetura híbrida

Comando:

```bash
npm test
```

Resultado em 2026-12-26, só com Drive simulado, store em memória e dados fictícios:

- Node: 60 testes, 58 ok, 2 pulados (Postgres local indisponível), 0 falha
- Python: 5 testes, ok

Regressões da revisão do PR #29:

- webhook durante lock não perde mudança; conferência acusa até sincronizar
- tarefa e lançamento retirados do arquivo ficam inativos
- MRR de janeiro e fevereiro não se soma
- valor `1.500,00`, tipo inválido e atraso em America/Fortaleza
- chave de conferência não faz carga; chave Jarvis Financeiro não grava IA
- cron inerte sem `SENA_HIBRIDO_AUTOMACAO_ATIVA=1`
- conexão não cai para `JARVIS_DATABASE_URL` nem `DATABASE_URL`
- aviso durante a conferência aplica a mudança
- aviso durante a carga inicial aplica a mudança
- conferência diária recupera mudança que ficou sem aplicar
- Caixa Sena: null versus ausente, pipe escapado, ocorrência com ajuste em outro mês, MRR sem PF/offbook, totais por conta

Nenhuma migração foi executada no Neon real. Nenhum webhook da conta real foi ativado. A automação permanece desligada.
