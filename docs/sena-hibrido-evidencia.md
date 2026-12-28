# Evidência dos testes — arquitetura híbrida

Comando:

```bash
npm test
```

Resultado em 2026-12-28, só com Drive simulado, store em memória e dados fictícios:

- Node: 112 testes, 110 ok, 2 pulados (Postgres local indisponível), 0 falha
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
- Raíssa: data efetiva na sexta, chave no vencimento original, complemento `topup@AAAA-MM`
- formatos anterior e Caixa Sena juntos: aviso, sem misturar totais
- conferência acusa alteração só no Neon e não apaga o registro
- MRR usa o mês do vencimento original quando o ajuste de data muda o mês; a receber segue a data efetiva
- JSON bruto do Caixa Sena lê o caixa completo, PF e PJ
- JSON completo coexiste com Markdown mensal sem duplicar cadastro nem perder o caixa
- formato financeiro inválido preserva os dados anteriores e gera aviso
- tarefa de pasta em hash, cópia aninhada e rótulo não fica ativa; `POST /corrigir` inativa duplicata já gravada
- carga e conferência retomam depois de lote parcial e não varrem `_backup`
- mesmo título em duas marcas permanece ativo; tarefa inativada por engano volta ao reler o arquivo
- índice Pendencias-por-Responsavel só inativa repetição desse arquivo
- carga não baixa nem guarda conteúdo fora do escopo
- correção retoma em lote; conferência diária continua sozinha com CRON_SECRET
- cron com carga incompleta retoma a carga e não entra em cadeia sem fim
- continuação do cron ignora Host e não segue redirecionamento
- contador do cron zera a cada dia; a chamada atual termina antes da próxima concluir o trabalho
- conferência na indexação mede pastas, fila e arquivos; a cadeia parada retoma; falta real de progresso ainda grava `continuacao-sem-progresso`
- financeiro fictício com 242 cadastros, 220 ajustes e 806 ocorrências grava em lote, só o que mudou, e a leitura não vê rascunho parcial
- webhook de financeiro grande não perde a mudança e conclui em mais de uma chamada
- publicação financeira no Postgres emulado preserva ids originais (`cx-grande-000`, `ajuste:...`) e a atualização seguinte altera as mesmas linhas

Nenhuma migração foi executada no Neon real. Nenhum webhook da conta real foi ativado. A automação permanece desligada. Este trabalho não exige migração nova: o rascunho usa a tabela financeira já existente e os mesmos GRANTs.
