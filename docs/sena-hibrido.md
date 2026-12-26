# Arquitetura híbrida de dados da SENA

O repositório **não contém** `CLAUDE.md`. O contrato do Cofre foi lido em `Agency-Machine/CLAUDE.md` no Google Drive da conta `airton@senacomercial.com`. As rotas `/api/jarvis/*` (PR #26 Neon e PR #28 tempo real) permanecem iguais.

Este recurso nasce **desligado**. Merge deste código **não** ativa webhook, **não** cria cron, **não** publica o site e **não** roda migração no Neon de produção.

## Decisão

- O **Cofre** (pasta `Agency-Machine`, id configurável, padrão `1KW7IYOt79SvBP9laUWVeLrwoiSGwBNAj`) é a fonte de verdade dos bots, em Markdown: tarefas, clientes e financeiro.
- O **Neon** `sena-dashboard-db` guarda os dados quentes das IAs (mensagens, disparos, respostas) e uma **cópia somente leitura** do Cofre.
- O espelho é de **mão única**: Drive → Neon. Divergência gera aviso. Nada é escrito de volta no Drive.
- Tabelas novas com prefixo `sena_`. As tabelas do dashboard de clientes (`Client`, `ClientMessage`, `User`…) e as do Jarvis **não são alteradas**.

## O que entra no espelho

| Tipo | Caminho padrão | Observação |
| --- | --- | --- |
| Cliente | `02-Projetos/<marca>/CLAUDE.md` | Ignora `_Modelo-*`, `Exemplo-Talk-Machine` e pastas com nome em hash |
| Tarefa | `00-Direcao/*.md` de tarefas/pendências e `02-Projetos/<marca>/<projeto>/00-Direcao/Tarefas-Pendentes.md` | Formato atual do Cofre: item `- **título**` |
| Financeiro | `00-Direcao/Financeiro/AAAA-MM.md` | Um arquivo por mês; caminho configurável |

Não espelha `.claude/`, skills, `.git`, credenciais, `.env` nem arquivo fora desses tipos.

Arquivo removido, na lixeira ou movido para `_backup/` fica **inativo** na cópia. A linha continua no Neon.

## Formato do financeiro

Arquivo mensal, Markdown, com tabela. Campos: `id`, `data`, `descricao`, `cliente_fornecedor`, `categoria`, `tipo` (`entrada`/`saida`), `valor`, `vencimento`, `data_pagamento`, `status`, `recorrencia`.

Também aceita blocos `### id` com linhas `- campo: valor`.

Status `cancelado` permanece no arquivo. O espelho não apaga o lançamento.

Cálculo a partir dos lançamentos ativos e não cancelados:

- **MRR**: soma mensalizada das entradas recorrentes (`mensal`, `anual/12`, `trimestral/3`, `semanal*52/12`)
- **A receber**: entradas sem `data_pagamento` e sem status `pago`
- **A pagar**: saídas nas mesmas condições
- **Atrasadas**: vencimento anterior a hoje (UTC) e ainda não pagas

Exemplo fictício: `exemplos/cofre-ficticio/00-Direcao/Financeiro/2026-01.md`.

Clientes: o `CLAUDE.md` da marca pode trazer `cliente_status: ativo|inativo`. Se faltar, o espelho lê a coluna Status da tabela de projetos. Hoje vários arquivos usam `status: aprovado` no cabeçalho (status do documento, não do cliente).

## Rotas (só com `SENA_HIBRIDO_ATIVO=1`)

| Rota | Auth | Função |
| --- | --- | --- |
| `GET /api/sena/saude` | nenhuma | diz se o recurso está ligado |
| `POST/GET /api/sena/mensagens` | escrita / leitura | dados quentes das IAs |
| `POST/GET /api/sena/disparos` | escrita / leitura | idem |
| `POST/GET /api/sena/respostas` | escrita / leitura | idem; não substitui `/api/jarvis/respostas` |
| `GET /api/sena/tarefas` | leitura | cópia das tarefas |
| `GET /api/sena/clientes` | leitura | cópia dos clientes |
| `GET /api/sena/financeiro` | chave financeira | lançamentos, inclusive cancelados |
| `GET /api/sena/resumo-financeiro` | chave financeira | MRR, a receber, a pagar, atrasadas |
| `GET /api/sena/dessincronias` | leitura | avisos de tarefas e clientes para a Galisteu |
| `GET /api/sena/dessincronias-financeiro` | chave financeira | avisos do financeiro |
| `POST /api/sena/drive-webhook` | token do canal (`X-Goog-Channel-Token`) | recebe o push da Drive API |
| `POST /api/sena/carga` | admin | carga inicial |
| `POST /api/sena/canal` | admin | cria ou renova o `changes.watch` |
| `POST /api/sena/puxar` | admin | busca mudanças agora |
| `POST /api/sena/conferencia` | admin | compara Drive e Neon |

A chave de leitura geral **não** lê financeiro. `JARVIS_READ_KEY` pode ler tarefas, clientes e avisos não financeiros, para a Galisteu reaproveitar a chave que já usa. A escrita aceita `SENA_HIBRIDO_WRITE_KEY` ou as chaves de bot já usadas no Jarvis.

POST de mensagem/disparo/resposta é idempotente pelo `id`.

## Variáveis de ambiente

Obrigatórias só na ativação:

- `SENA_HIBRIDO_ATIVO=1`
- `SENA_HIBRIDO_DATABASE_URL` ou `JARVIS_DATABASE_URL` ou `DATABASE_URL`
- `SENA_HIBRIDO_READ_KEY`
- `SENA_HIBRIDO_WRITE_KEY`
- `SENA_FINANCEIRO_READ_KEY`
- `SENA_HIBRIDO_ADMIN_KEY`
- `SENA_DRIVE_WEBHOOK_TOKEN`
- `SENA_DRIVE_WEBHOOK_URL` (HTTPS público, ex. `https://senacomercial.vercel.app/api/sena/drive-webhook`)
- `GOOGLE_SERVICE_ACCOUNT_EMAIL` e `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, ou `GOOGLE_DRIVE_ACCESS_TOKEN`

A service account precisa de leitura na pasta do Cofre. Escopo usado: `drive.readonly`.

Opcionais:

- `SENA_FINANCEIRO_DATABASE_URL` — URL de um papel que só lê/escreve `sena_cofre_financeiro`
- `SENA_CONFERENCIA_KEY` — se vazia, a conferência usa a chave admin
- `SENA_COFRE_RAIZ_ID`
- `SENA_COFRE_FINANCEIRO_PREFIXO` (padrão `00-Direcao/Financeiro`)
- `SENA_COFRE_FINANCEIRO_ARQUIVO` (regex do nome, padrão `^\d{4}-\d{2}\.md$`)
- `SENA_COFRE_CLIENTES_PREFIXO`
- `SENA_COFRE_TAREFAS_PREFIXOS`
- `SENA_COFRE_TAREFAS_NOMES`
- `SENA_DRIVE_CANAL_TTL_MS` (padrão 24 h)
- `SENA_HIBRIDO_LOCK_MS`

Chaves, tokens e senhas **somente** por variável de ambiente.

## Como testar

Somente dados fictícios. Não aponte para o Drive real nem para o Neon de produção.

```bash
npm install
npm test
```

Os testes sobem Drive em memória, store em memória e o Cofre fictício em `exemplos/cofre-ficticio/`.

## Como desligar

- Deixe `SENA_HIBRIDO_ATIVO` vazio ou diferente de `1`. As rotas `/api/sena/*` respondem `404`.
- `/api/jarvis/*` não muda.
- Depois de ter ligado: remova a flag, peça para expirar o canal do Drive e faça redeploy. As tabelas `sena_` ficam; nada é apagado.

## Passos de ativação (não executar neste PR)

1. Revisar o PR.
2. Aplicar `migrations/20261226_sena_hibrido.sql` primeiro num branch/banco de teste do Neon. Não aplicar em produção a partir daqui.
3. Opcional: revisar `migrations/20261226_sena_hibrido_papeis.sql` e criar papéis com senha fora do git.
4. Configurar as variáveis na Vercel **depois** da revisão. Este trabalho não configura a Vercel.
5. Ligar `SENA_HIBRIDO_ATIVO=1` só no ambiente autorizado.
6. `POST /api/sena/carga` com a chave admin.
7. `POST /api/sena/canal` para o `changes.watch`. O canal expira (padrão 24 h). Renovar com o mesmo POST. **Não** há cron em `vercel.json`.
8. Agendar a conferência por um meio externo autorizado, chamando `POST /api/sena/conferencia`. Sem isso, a conferência só roda quando alguém chama o endpoint.
9. Conferir `GET /api/sena/dessincronias` na Galisteu.

## Limitações

- O `CLAUDE.md` atual das marcas nem sempre traz `cliente_status`. O fallback usa a tabela de projetos.
- O financeiro em Markdown no caminho padrão ainda precisa ser gravado pelo Financeiro; o espelho só lê o que existir.
- `changes.watch` exige URL HTTPS pública e renovação antes de expirar.
- A conferência não corrige o Drive.
- Store em memória só vale com `SENA_HIBRIDO_PERMITIR_MEMORIA=1` (testes).
- Sem Postgres local nesta máquina, o SQL de produção foi exercitado pelo store em memória; a migração não foi aplicada no Neon real.
- Este PR não faz deploy, merge, webhook real nem cron.

## Arquivos

- `api/sena/[acao].js`
- `lib/sena-hibrido-*.js`
- `migrations/20261226_sena_hibrido.sql`
- `migrations/20261226_sena_hibrido_papeis.sql`
- `exemplos/cofre-ficticio/`
- `tests-fase3/hibrido.test.js`
- `tests-fase3/drive-mock.js`
- `_backup/sena-hibrido-2026-12-26/` — cópia de `README.md`, `package.json` e `vercel.json` antes da alteração
