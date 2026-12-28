# Arquitetura híbrida de dados da SENA

O repositório **não contém** `CLAUDE.md`. O contrato do Cofre foi lido em `Agency-Machine/CLAUDE.md` no Google Drive da conta `airton@senacomercial.com`. As rotas `/api/jarvis/*` (PR #26 Neon e PR #28 tempo real) permanecem iguais.

Este recurso nasce **desligado**. Merge deste código **não** ativa webhook, **não** liga a automação, **não** publica o site e **não** roda migração no Neon de produção.

## Decisão

- O **Cofre** (pasta `Agency-Machine`, id configurável, padrão `1KW7IYOt79SvBP9laUWVeLrwoiSGwBNAj`) é a fonte de verdade dos bots, em Markdown: tarefas, clientes e financeiro.
- O **Neon** `sena-dashboard-db` guarda os dados quentes das IAs (mensagens, disparos, respostas) e uma **cópia somente leitura** do Cofre.
- O espelho é de **mão única**: Drive → Neon. Divergência gera aviso. Nada é escrito de volta no Drive.
- Tabelas novas com prefixo `sena_`. As tabelas do dashboard de clientes (`Client`, `ClientMessage`, `User`…) e as do Jarvis **não são alteradas**.
- A API **não** cria tabela sozinha. Aplique a migração revisada antes de ligar.
- Conexão do híbrido: só `SENA_HIBRIDO_DATABASE_URL`. Financeiro: só `SENA_FINANCEIRO_DATABASE_URL`. Sem fallback para `JARVIS_DATABASE_URL` nem `DATABASE_URL`.

## O que entra no espelho

| Tipo | Caminho padrão | Observação |
| --- | --- | --- |
| Cliente | `02-Projetos/<marca>/CLAUDE.md` | Ignora `_Modelo-*`, `Exemplo-Talk-Machine` e pastas com nome em hash |
| Tarefa | `00-Direcao/*.md` de tarefas/pendências e `02-Projetos/<marca>/00-Direcao/` ou `02-Projetos/<marca>/<projeto>/00-Direcao/` | Item `- **título**`. Ignora hash, `02-Projetos` aninhado, marca repetida no caminho, modelo e `_backup`. Título igual em marcas diferentes não é duplicata. No índice `Pendencias-por-Responsavel.md`, repetição da tarefa original fica inativa; tarefa exclusiva do índice permanece. Rótulo terminado em `:` não vira tarefa |
| Financeiro | `00-Direcao/Financeiro/AAAA-MM.md` | Markdown mensal ou JSON bruto do Caixa Sena; caminho configurável |

Não espelha `.claude/`, skills, `.git`, credenciais, `.env` nem arquivo fora desses tipos.

Arquivo removido, na lixeira ou movido para `_backup/` fica **inativo** na cópia. Tarefa ou lançamento que some do arquivo também fica inativo. A linha continua no Neon.

Se um aviso do Drive chega no meio de sincronização, conferência, carga inicial ou renovação de canal, a marca `pending` fica gravada. Ao terminar, e também depois de soltar o lock, a operação busca as mudanças. A conferência diária busca o Drive **antes** de comparar, no sentido Drive → Neon, e recupera mudança que tenha ficado sem aplicar.

## Formato do financeiro

O espelho lê três formas no mesmo caminho `00-Direcao/Financeiro/AAAA-MM.md`: Markdown anterior, Markdown do Caixa Sena e JSON bruto do Caixa Sena.

### JSON bruto do Caixa Sena

O Financeiro pode gravar o caixa inteiro, sem frontmatter e sem bloco de código, por exemplo em `2026-12.md`. O arquivo **não** é só o mês do nome: traz o caixa completo, PF e PJ.

```json
{ "v": 3, "base": {}, "settings": {}, "items": [], "ov": {}, "sim": {} }
```

`items` vira cadastro. `ov` vira ajuste, com chave `id@AAAA-MM-DD`. `settings`, `base`, `v` e `sim` ficam no estado geral. Campo ausente no objeto continua ausente; `null` continua nulo.

### Precedência quando os formatos coexistem

1. JSON completo válido prevalece para cadastros, ajustes, estado e ocorrências de todos os meses. O nome `AAAA-MM.md` não recorta o caixa.
2. Se houver mais de um JSON completo válido, vale o que tiver mais `items`. Empate: o `modifiedTime` mais recente.
3. Markdown mensal do Caixa Sena só entra se não houver JSON completo válido. Com JSON ativo, a fatia mensal não é mesclada, para não duplicar cadastro.
4. Markdown do formato anterior continua sendo lido e gravado. Com caixa ativo, esses lançamentos ficam na cópia e fora das somas. O resumo usa o caixa completo, PF e PJ.
5. Sem JSON e sem Markdown do Caixa Sena, o resumo usa só o formato anterior.

Arquivo financeiro com formato desconhecido ou JSON inválido **não** inativa os registros anteriores. A cópia permanece e a conferência grava `formato-financeiro-invalido`.

### Caixa Sena

Cabeçalho YAML: `tipo: financeiro`, `projeto`, `status`, `mes`, `moeda`, `fonte`, `gerado_em_brt`.

Seções:

- `## Cadastros` — cada cadastro uma vez, no mês do `from`. Células em JSON. `null` é vazio. `__ausente__` é campo que não existia no original. `|` dentro da célula vem como `\|`.
- `## Ajustes por ocorrência` — chave `id@data`. Podem estar em mês diferente do cadastro. Alteram valor, data ou status daquela ocorrência.
- `## Estado geral do Caixa Sena` — JSON gravado uma vez, no primeiro mês.

`tipo` é `in`/`out`. `rec=true` repete no dia `day`, de `from` até `to` (`to` ausente = sem fim). Item sem recorrência ocorre em `from`. `conta` fica exatamente `pf`, `pj` ou ausente. `active=false` inativa. `offbook=true` fica fora do caixa.

O espelho grava cadastros, ajustes, estado e ocorrências na tabela financeira restrita. A ocorrência usa id `id@data-original`, sem colisão entre meses.

Data efetiva da ocorrência: o `date` do ajuste tem prioridade; senão, se `raissa=true`, a sexta-feira em ou depois do vencimento; senão, o próprio vencimento. A chave continua `id@vencimento-original`. O mês do caixa segue a data efetiva, então um vencimento no sábado pode cair no mês seguinte.

Complemento do mínimo da Raíssa: do mês atual até `2027-12`, se `settings.minRaissa > 0`, soma os repasses `raissa` pela data efetiva. Em `2026-11` soma também `settings.raissaPagoNov`. Se faltar mais que `0,004`, nasce a ocorrência `topup@AAAA-MM` (`cadastro_id` `topup`, saída, categoria `equipe`) com o valor faltante, vencimento e data no primeiro dia do mês seguinte. O ajuste `ov` dessa chave, se existir, é aplicado.

Se o JSON completo e o formato anterior estiverem ativos juntos, o resumo usa o caixa e registra `coexistencia_legado`. A conferência grava `formatos-coexistentes`. Sem JSON, Markdown mensal do Caixa Sena junto com o formato anterior ainda gera `formatos-misturados`.

### Formato anterior

Arquivo mensal, Markdown, com tabela. Campos: `id`, `data`, `descricao`, `cliente_fornecedor`, `categoria`, `tipo` (`entrada`/`saida`), `valor`, `vencimento`, `data_pagamento`, `status`, `recorrencia`.

Aceita valor brasileiro (`1.500,00` ou `R$ 1.500,00`) e ponto decimal (`1500.00`). Tipo vazio ou valor inválido **não** vira entrada: o lançamento fica gravado, sai das somas e gera aviso `lancamento-invalido`.

Também aceita blocos `### id` com linhas `- campo: valor`.

Status `cancelado` permanece no arquivo. O espelho não apaga o lançamento.

Cálculo a partir dos lançamentos ativos, válidos e não cancelados:

- **MRR**: só o mês de referência (padrão: mês atual em `America/Fortaleza`). No formato anterior, entram entradas recorrentes daquele mês. No Caixa Sena, entram entradas recorrentes ativas de categoria `clientes` ou `mensalidade`, vigentes no mês do vencimento original (`data_original`), sem `conta=pf` e sem `offbook`. Ajuste de data que muda o mês não move o MRR. Conta ausente entra no MRR, como na Overview anterior, e a ausência é sinalizada. Recorrência com `from` depois do mês de referência fica em `recorrencias_futuras`.
- **A receber / a pagar / atrasadas**: no Caixa Sena consideram a data efetiva, o ajuste e o status `paid`. O resumo separa PF, PJ, sem conta e o total geral.
- No formato anterior, a receber continua sendo entrada sem pagamento, e atraso usa o fuso de Fortaleza.

`GET /api/sena/resumo-financeiro?mes=AAAA-MM` escolhe o mês. Sem `mes`, vale o mês corrente no fuso.

Exemplos fictícios: `exemplos/cofre-ficticio/00-Direcao/Financeiro/2026-01.md` (formato anterior) e `exemplos/cofre-ficticio/00-Direcao/Financeiro/caixa/` (Caixa Sena).

Clientes: o `CLAUDE.md` da marca pode trazer `cliente_status: ativo|inativo`. Se faltar, o espelho lê a coluna Status da tabela de projetos. Hoje vários arquivos usam `status: aprovado` no cabeçalho (status do documento, não do cliente).

## Rotas (só com `SENA_HIBRIDO_ATIVO=1`)

| Rota | Auth | Função |
| --- | --- | --- |
| `GET /api/sena/saude` | nenhuma | diz se o recurso está ligado |
| `POST/GET /api/sena/mensagens` | `SENA_HIBRIDO_WRITE_KEY` / leitura | dados quentes das IAs |
| `POST/GET /api/sena/disparos` | escrita / leitura | idem |
| `POST/GET /api/sena/respostas` | escrita / leitura | idem; não substitui `/api/jarvis/respostas` |
| `GET /api/sena/tarefas` | leitura | cópia das tarefas |
| `GET /api/sena/clientes` | leitura | cópia dos clientes |
| `GET /api/sena/financeiro` | `SENA_FINANCEIRO_READ_KEY` | lançamentos, cadastros, ajustes e estado geral |
| `GET /api/sena/resumo-financeiro` | chave financeira | MRR do mês, a receber, a pagar, atrasadas |
| `GET /api/sena/dessincronias` | leitura ou conferência | avisos de tarefas e clientes para a Galisteu |
| `GET /api/sena/dessincronias-financeiro` | chave financeira ou conferência | avisos do financeiro |
| `POST /api/sena/drive-webhook` | token do canal (`X-Goog-Channel-Token`) | recebe o push da Drive API |
| `POST /api/sena/carga` | admin | carga inicial retomável; `202` se ainda não terminou |
| `POST /api/sena/corrigir` | admin | inativa cópia, hash, duplicata e rótulo já gravados; relê tarefas e reconcilia o financeiro |
| `POST /api/sena/canal` | admin | cria ou renova o `changes.watch`; `202` se a carga ainda não terminou |
| `POST /api/sena/puxar` | admin | busca mudanças agora |
| `POST /api/sena/conferencia` | `SENA_CONFERENCIA_KEY` ou admin | compara Drive e Neon, também retomável |
| `GET /api/sena/cron-canal` | `CRON_SECRET` | renovação automática, só com automação ligada |
| `GET /api/sena/cron-conferencia` | `CRON_SECRET` | conferência automática, só com automação ligada |

A chave de leitura geral **não** lê financeiro. As chaves de bot do Jarvis, inclusive a do Financeiro, **não** gravam mensagens, disparos nem respostas deste recurso: elas autenticam outro canal. A chave de conferência **não** faz carga, canal nem puxar.

POST de mensagem/disparo/resposta é idempotente pelo `id`.

## Automação

`vercel.json` declara dois crons diários (limite do plano Hobby: no máximo uma vez por dia, precisão na hora UTC):

- `0 6 * * *` → `/api/sena/cron-canal`
- `0 7 * * *` → `/api/sena/cron-conferencia`

A Vercel só dispara cron em produção. Mesmo assim o handler **não executa** enquanto `SENA_HIBRIDO_ATIVO` ou `SENA_HIBRIDO_AUTOMACAO_ATIVA` não forem `1`, e exige `CRON_SECRET`. Sem o secret, responde 401.

O TTL padrão do canal passou a 6 dias, para a renovação diária caber no teto de 7 dias do Drive e na folga do cron diário.

Este PR **não** liga a automação e **não** configura `CRON_SECRET` na Vercel.

## Variáveis de ambiente

Obrigatórias só na ativação:

- `SENA_HIBRIDO_ATIVO=1`
- `SENA_HIBRIDO_DATABASE_URL` — papel restrito, só tabelas `sena_` gerais
- `SENA_FINANCEIRO_DATABASE_URL` — papel separado, só `sena_cofre_financeiro` (e o mínimo para o sync gravar essa tabela)
- `SENA_HIBRIDO_READ_KEY`
- `SENA_HIBRIDO_WRITE_KEY`
- `SENA_FINANCEIRO_READ_KEY`
- `SENA_HIBRIDO_ADMIN_KEY`
- `SENA_CONFERENCIA_KEY`
- `SENA_DRIVE_WEBHOOK_TOKEN`
- `SENA_DRIVE_WEBHOOK_URL` (HTTPS público, ex. `https://senacomercial.vercel.app/api/sena/drive-webhook`)
- `GOOGLE_SERVICE_ACCOUNT_EMAIL` e `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, ou `GOOGLE_DRIVE_ACCESS_TOKEN`

Para a automação, depois da revisão:

- `SENA_HIBRIDO_AUTOMACAO_ATIVA=1`
- `CRON_SECRET`

A service account precisa de leitura na pasta do Cofre. Escopo usado: `drive.readonly`.

Opcionais:

- `SENA_COFRE_RAIZ_ID`
- `SENA_COFRE_FINANCEIRO_PREFIXO` (padrão `00-Direcao/Financeiro`)
- `SENA_COFRE_FINANCEIRO_ARQUIVO` (regex do nome, padrão `^\d{4}-\d{2}\.md$`)
- `SENA_COFRE_CLIENTES_PREFIXO`
- `SENA_COFRE_TAREFAS_PREFIXOS`
- `SENA_COFRE_TAREFAS_NOMES`
- `SENA_DRIVE_CANAL_TTL_MS` (padrão 6 dias)
- `SENA_HIBRIDO_LOCK_MS`
- `SENA_HIBRIDO_ORCAMENTO_MS` (padrão 45 s, abaixo do teto de 60 s)
- `SENA_HIBRIDO_LOTE_ARQUIVOS`
- `SENA_HIBRIDO_LOTE_FINANCEIRO` (padrão 80)
- `SENA_HIBRIDO_PARALELO`
- `SENA_HIBRIDO_FUSO` (padrão `America/Fortaleza`)
- `SENA_HIBRIDO_MES_REF` (`AAAA-MM`, só para teste)
- `SENA_HIBRIDO_CRON_CONFERENCIA_URL` (URL HTTPS fixa da continuação; se faltar, usa o domínio da Vercel)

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
- Deixe `SENA_HIBRIDO_AUTOMACAO_ATIVA` diferente de `1` para os crons não renovarem canal nem conferirem.
- `/api/jarvis/*` não muda.
- Depois de ter ligado: remova as flags, peça para expirar o canal do Drive e faça redeploy. As tabelas `sena_` ficam; nada é apagado.

## Carga, sincronização e conferência na Vercel

A função `/api/sena/*` tem teto de 60 s. A carga, a correção, a conferência, o `puxar` e o webhook gravam o progresso em `sena_sync_estado.trabalho` e param perto de 45 s. A resposta `202` com `continuar: true` pede outra chamada; a seguinte retoma do cursor.

A varredura ignora `_backup`, pastas proibidas e pastas em hash. A listagem do Drive e o download usam paralelismo curto. Nada é apagado.

O financeiro não é gravado linha a linha. Cadastros, ajustes, estado e ocorrências entram em lote, e só o registro que mudou é reescrito. A publicação é atômica: o rascunho fica em ids `__rascunho:` na mesma tabela `sena_cofre_financeiro`, invisível para a leitura, e só então substitui o conjunto publicado. O prefixo tem 11 caracteres; o Postgres copia o id com `substring(id from 12)`. O filtro usa `starts_with`, para `_` não virar curinga. Os papéis `sena_hibrido_app` e `sena_financeiro_app` permanecem iguais. Não há migração nova.

A carga baixa só arquivo no escopo e não guarda o conteúdo no progresso. Se a conferência diária encontra carga incompleta, o cron retoma a carga e só depois confere. Se uma chamada não terminar, a próxima `GET /api/sena/cron-conferencia` é disparada com `CRON_SECRET`. O destino sai só de `SENA_HIBRIDO_CRON_CONFERENCIA_URL` ou do domínio confiável da Vercel (`VERCEL_PROJECT_PRODUCTION_URL` ou `VERCEL_URL`). O cabeçalho `Host` não decide esse destino. A chamada usa `redirect: 'manual'` e não segue redirecionamento com o segredo.

Toda continuação, de carga, conferência ou webhook incompleto, incrementa o contador global. O limite é 80. A medida de progresso inclui fase, índice, aplicados, pastas indexadas, fila de pastas, arquivos encontrados, cursores de fechamento, rascunho financeiro e puxada. Na indexação o índice de arquivos fica em 0; o avanço real está nas pastas, na fila e na lista de arquivos. Se esse avanço não mudar, a cadeia para e grava `continuacao-sem-progresso`. No limite, grava `continuacao-limite`.

A conferência parada com `continuacao-sem-progresso` permanece retomável: o ponto de indexação continua em `trabalho`. `POST /api/sena/conferencia` retoma dali. O cron do dia seguinte zera o contador e o registro de progresso e também retoma. Nada é apagado.

Se o webhook do Drive não couber numa chamada, a mudança fica pendente, a resposta é `202` e a continuação autenticada retoma até publicar o financeiro completo. A leitura continua vendo o conjunto anterior até essa publicação.

No início de cada execução diária do cron, o contador e o registro de progresso zeram. O ponto de retomada do trabalho permanece. O limite vale só dentro da mesma cadeia.

A continuação responde `202` assim que aceita o pedido e executa o trabalho em segundo plano com `waitUntil`. A chamada anterior só espera essa aceitação, não o fim da cadeia. O destino do `CRON_SECRET` aceita `senacomercial.com` e os domínios exatos de `VERCEL_URL` e `VERCEL_PROJECT_PRODUCTION_URL`. Outro `*.vercel.app` é recusado.

Para verificar: a continuação aparece nos logs com resposta `202` antes do trabalho seguinte terminar; `GET /api/sena/dessincronias` mostra aviso se a cadeia parou; e o contador de um dia novo começa em zero.

## Correção dos dados já gravados em produção

Não executar a partir deste PR. Depois da revisão, do merge autorizado e do deploy autorizado:

1. Aplicar `migrations/20261227_sena_hibrido_correcao.sql` no Neon. Sem essa coluna, a carga retomável não grava o cursor.
2. `POST /api/sena/carga` com a chave admin. Se vier `202`, repetir até `concluido: true`. A carga relê o JSON completo, recalcula ocorrências, ignora backup e inativa arquivo fora do escopo novo.
3. `POST /api/sena/corrigir` até `concluido: true`. Inativa só cópia comprovada pelo caminho (hash, `02-Projetos` aninhado, marca repetida ou backup). Título igual em marcas diferentes permanece ativo. Tarefa legítima inativada por engano volta a ficar ativa ao reler o arquivo. No índice `00-Direcao/Pendencias-por-Responsavel.md`, a repetição sai dos ativos e a tarefa original e as exclusivas do índice permanecem. Nada é apagado.
4. Com `SENA_FINANCEIRO_READ_KEY`, conferir `GET /api/sena/financeiro`: cadastros e ajustes do caixa completo, PF e PJ, e ocorrências recalculadas. `GET /api/sena/resumo-financeiro` deve usar o caixa, sem zerar o mês.
5. `GET /api/sena/tarefas` não deve listar cópia de pasta em hash nem título `retorno:`, `texto completo enviado:` ou `microtarefas registradas:`.
6. `GET /api/sena/dessincronias` e `GET /api/sena/dessincronias-financeiro`. Formato inválido preserva o dado anterior e aparece como aviso.

## Passos para ativar o canal do Drive e a reconciliação diária

Não executar a partir deste PR.

1. Revisar o PR.
2. Aplicar `migrations/20261226_sena_hibrido.sql` e `migrations/20261227_sena_hibrido_correcao.sql` primeiro num branch/banco de teste do Neon. A API não cria tabela nem coluna sozinha.
3. Aplicar os papéis de `migrations/20261226_sena_hibrido_papeis.sql` com senha fora do git. O papel geral **não** recebe GRANT em `sena_cofre_financeiro`. O financeiro continua só em `sena_financeiro_app`.
4. Configurar as variáveis dedicadas na Vercel **depois** da revisão. Este trabalho não configura a Vercel.
5. Entregar aos bots, só por variável de ambiente, as chaves novas `SENA_HIBRIDO_WRITE_KEY` (gravação de mensagens, disparos e respostas), `SENA_HIBRIDO_READ_KEY` (leitura) e `SENA_FINANCEIRO_READ_KEY` (financeiro). As chaves antigas do Jarvis **não** autenticam este canal.
6. Ligar `SENA_HIBRIDO_ATIVO=1` só no ambiente autorizado.
7. Corrigir os dados existentes com os passos da seção anterior, até a carga terminar.
8. `POST /api/sena/canal` para o `changes.watch`. Só chamar depois de `carga` com `concluido: true`. Não configure o canal com duração curta (por exemplo 1 hora ou o TTL antigo de 24 h) se a renovação for o cron diário: no Hobby o cron roda uma vez por dia, com folga na hora. O padrão é 6 dias (`SENA_DRIVE_CANAL_TTL_MS`), abaixo do teto de 7 dias do Drive.
9. Só então, se autorizado: `CRON_SECRET` e `SENA_HIBRIDO_AUTOMACAO_ATIVA=1`. Os crons diários renovam o canal e conferem. A conferência busca mudanças pendentes antes de comparar. Se não couber numa chamada, o próprio cron autentica e dispara a continuação até concluir.
10. Conferir `GET /api/sena/dessincronias` na Galisteu.

## Limitações

- O `CLAUDE.md` atual das marcas nem sempre traz `cliente_status`. O fallback usa a tabela de projetos.
- O financeiro em Markdown no caminho padrão ainda precisa ser gravado pelo Financeiro; o espelho só lê o que existir.
- `changes.watch` exige URL HTTPS pública.
- No Hobby, o cron roda uma vez por dia, em qualquer minuto da hora marcada (UTC).
- A conferência não corrige o Drive. Se a cópia no Neon foi alterada e o arquivo do Drive não mudou, a conferência registra `alterado-somente-no-neon` e não apaga o registro.
- Store em memória só vale com `SENA_HIBRIDO_PERMITIR_MEMORIA=1` (testes).
- Este PR não faz merge, deploy, webhook real, migração nem liga a automação.
- Sem Postgres local nesta máquina, o SQL de produção foi exercitado pelo store em memória; a migração não foi aplicada no Neon real.
- Este PR não faz deploy, merge, webhook real nem liga a automação.

## Arquivos

- `api/sena/[acao].js`
- `lib/sena-hibrido-*.js`
- `migrations/20261226_sena_hibrido.sql`
- `migrations/20261226_sena_hibrido_papeis.sql`
- `migrations/20261227_sena_hibrido_correcao.sql`
- `exemplos/cofre-ficticio/`
- `tests-fase3/hibrido.test.js`
- `tests-fase3/drive-mock.js`
- `_backup/sena-hibrido-2026-12-26/`
- `_backup/sena-hibrido-revisao-2026-12-26/`
