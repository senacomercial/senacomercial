# Ponte WhatsApp · Comercial › Pré-vendas

API autenticada em `/api/jarvis/pre-vendas/*` para a página Pré-vendas da Galisteu SENA (antigo Jarvis). Os painéis existentes (`/api/jarvis/paineis`, respostas, status) não mudam.

A integração nasce **desligada**. O modo padrão é **teste**: envio real só para números em `JARVIS_PREVENDAS_NUMEROS_TESTE`. Liberar envio geral exige `JARVIS_PREVENDAS_MODO=producao` **e** `JARVIS_PREVENDAS_ENVIOS_REAIS=1`.

A IA SDR Richard Mix está suspensa por ordem do SENA. A API lista o bot como suspenso e recusa QR, envio e reativação.

## Aviso importante sobre o SDR SENA V4

O **SDR SENA V4** (antes chamado Comunicação WhatsApp) **ainda opera pelo WhatsApp Web no navegador**. Este repositório **não altera o bot**.

Para a trava de “Assumir conversa” valer de verdade, o bot **precisa passar a**:

1. Consultar `GET /api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=...` **antes de cada envio**.
2. Se a consulta falhar, expirar ou voltar `pode_enviar: false`, **não enviar** (falha fechado).
3. `POST .../trava/autorizar` com a `versao` devolvida pela trava e uma `idempotency_key`.
4. **Enviar imediatamente** depois da autorização. A reserva vale 30 segundos. Se expirar, **não enviar** e consultar a trava de novo.
5. Depois de enviar, registrar com `POST .../mensagens`, a mesma `versao` e a **mesma** `idempotency_key` da autorização (ou `autorizacao_key`). Outra chave grava o histórico, mas **não** libera a reserva ativa.

Enquanto o bot não consultar a trava, ele pode continuar enviando pelo WhatsApp Web mesmo com o humano no controle.

## Autenticação

| Quem | Cabeçalho | Variável |
|---|---|---|
| Painel / desktop (leitura) | `Authorization: Bearer …` | `JARVIS_READ_KEY`, `JARVIS_WRITE_KEY` ou `JARVIS_PREVENDAS_KEY` |
| Painel (assumir, enviar, desligar, criar bot) | Bearer | `JARVIS_WRITE_KEY` ou `JARVIS_PREVENDAS_KEY` |
| Bot SDR (trava e registro) | Bearer | chave **daquele** bot: `JARVIS_PREVENDAS_BOT_KEY_SDR_SENA_V4` (legado `JARVIS_PREVENDAS_BOT_KEY` só vale para `sdr-sena-v4`) |
| Webhook Evolution | Bearer, `apikey` ou `X-Prevendas-Webhook` | `JARVIS_PREVENDAS_WEBHOOK_KEY` |

`EVOLUTION_API_KEY` fica só no backend. O desktop fala com o backend local do app; o backend local chama esta API. A chave da Evolution nunca vai para o frontend.

## Rotas

Prefixo: `/api/jarvis/pre-vendas`

| Método | Rota | Auth | Função |
|---|---|---|---|
| GET | `/saude` | não | Estado da integração, sem segredos |
| GET | `/` ou `/painel` | leitura | Bots, conversas, histórico e métricas |
| GET | `/config` | leitura | Modo, envios reais, aviso da trava |
| GET | `/bots` | leitura | Lista de bots |
| POST | `/bots` | escrita | Cria bot adicional (não reativa Richard Mix) |
| GET | `/bots/:id/conversas` | leitura | Conversas do bot |
| GET | `/bots/:id/conversas/:cid` | leitura | Histórico |
| GET | `/bots/:id/metricas` | leitura | Cards, funil, desempenho, alertas |
| POST | `/bots/:id/conversas/:cid/assumir` | escrita | Pausa a IA só nessa conversa |
| POST | `/bots/:id/conversas/:cid/devolver` | escrita | Devolve a conversa à IA |
| POST | `/bots/:id/conversas/:cid/enviar` | escrita | Envio humano; exige conversa assumida e `idempotency_key` |
| GET | `/bots/:id/conexao` | leitura | Estado da conexão Evolution |
| GET | `/bots/:id/qrcode` | escrita | QR Code de pareamento; `JARVIS_READ_KEY` não basta |
| GET/POST | `/bots/:id/trava` | bot | O bot consulta se pode enviar |
| POST | `/bots/:id/trava/autorizar` | bot | Reserva atômica com `versao` |
| POST | `/bots/:id/mensagens` | bot | Bot registra mensagem enviada no WhatsApp Web |
| POST | `/bots/:id/funil` | bot ou escrita | Marca interessado/agendado com dado real |
| GET | `/bots/:id/identidade/pendencias` | leitura | LIDs e telefones ainda sem par |
| POST | `/bots/:id/identidade/vincular` | escrita | Admin liga um LID a um telefone |
| POST | `/webhook` | webhook | Eventos da Evolution |
| POST | `/desligar` | escrita | Desliga a ponte (persistido) |
| POST | `/ligar` | escrita | Religa se `JARVIS_PREVENDAS_ATIVO=1` |

## Webhook

Eventos tratados: mensagens recebidas, mensagens enviadas (inclusive pelo celular, `fromMe`), atualização de status e conexão/QR.

Deduplicação: `(bot_id, id_externo)` da mensagem.

Ignorados: grupos (`@g.us`), status/broadcast (`status@broadcast`, `@broadcast`) e newsletters.

Cada bot só grava na própria instância Evolution.

Identificadores `@lid`: a Evolution v2.3.6+ pode mandar `remoteJid` como `@lid` e o telefone real em `remoteJidAlt`. A ponte unifica os dois na mesma conversa. Sem telefone resolvido, o envio humano dessa conversa é recusado.

Um LID sem telefone **com a IA no controle** não impede o SDR de iniciar conversa com outro lead. Se o humano assumiu um LID ainda sem telefone, a trava de um número novo falha fechado, porque esse número pode ser a mesma pessoa. A mesma regra vale se a conversa por telefone já tiver sido criada depois: a IA continua bloqueada até o vínculo.

A Evolution **v2.3.8** não oferece o endpoint `/chat/fetchLid` (ele aparece em versões posteriores). A ponte tenta, nesta ordem: `remoteJidAlt`, `senderPn`, `participantAlt`, mapeamento já gravado, `POST /chat/findContacts` pelo LID e, se existir, `/chat/fetchLid`. Eventos `CONTACTS_UPSERT` / `CONTACTS_UPDATE` também alimentam o mapa.

Se o mapeamento não vier, o administrador vincula com chave de escrita:

- `GET /api/jarvis/pre-vendas/bots/:id/identidade/pendencias`
- `POST /api/jarvis/pre-vendas/bots/:id/identidade/vincular` body `{ "lid": "...@lid", "telefone": "5511..." }`

Sem esse vínculo, o bot não fica bloqueado para sempre: o admin resolve o LID e a trava volta a valer por conversa.

## Assumir / devolver / corrida

- `POST .../trava/autorizar` reserva o envio da IA naquela conversa.
- Enquanto a reserva estiver ativa, `assumir` espera e, se o envio não concluir, responde 409. A transição para humano não confirma no meio do envio da IA.
- A reserva só cai quando o bot registra com a **mesma** chave da autorização. Registrar com outra chave não libera o envio em andamento.
- Depois que o bot registra a mensagem correspondente, a reserva cai e o humano pode assumir.
- Envio humano: falha clara (HTTP 4xx) pode ser retomada com a mesma chave, de forma atômica. Timeout ou 5xx marca `resultado_incerto` e **não** reenvia sozinho. Reserva `reservado` abandonada após 30s também vira incerta. O operador precisa conferir o WhatsApp antes de mandar de novo com chave nova.
- Repetir `autorizar` com a mesma chave **não** devolve `autorizado: true` se o humano já assumiu.
- Assumir incrementa `versao` e põe `controle=humano` só naquela conversa.
- A trava passa a devolver `pode_enviar: false`.
- Envio humano só ocorre com `controle=humano`.
- Registro do bot com `versao` antiga devolve 409.
- Idempotência: a chave é gravada **antes** do envio e vale por bot + conversa. A mesma chave em outra conversa envia de novo. Chamadas simultâneas com a mesma chave não disparam duas mensagens.
- A reserva da IA expira em **30 segundos**. Depois disso o bot não deve enviar; consulte a trava de novo.

## Limitações menores

- A chave de idempotência do adaptador fica só na memória da página: recarregar ou mudar o texto gera outra chave.
- Depois de `resultado_incerto`, o operador deve conferir o WhatsApp antes de reenviar.
- A reserva da IA vale 30 segundos.

## Métricas

Só dados reais da base `pv_*`. Sem fonte (fila de disparo, setores, tarefas, meta), o campo vem `disponivel: false` e valor `null`. O adaptador mostra `—` e não usa os números de exemplo da página.

## Adaptador do desktop

Arquivo: `desktop/pre-vendas-adaptador.js`.

```js
const fonte = PreVendasAdaptador.converterParaFonte(pacoteDaApi);
window.PreVendas.setFonte(fonte); // modo: "real"
```

O backend local (pywebview) deve expor um método que chama `/painel` com a chave de leitura e devolve o JSON. Ver `docs/pre-vendas-desktop.md`.

## Variáveis de ambiente

Obrigatórias para ligar a ponte:

- `JARVIS_DATABASE_URL` ou `DATABASE_URL`
- `JARVIS_READ_KEY` / `JARVIS_WRITE_KEY` (já usadas pelo Jarvis)
- `JARVIS_PREVENDAS_ATIVO=1` (sem isso a ponte responde 404)
- `JARVIS_PREVENDAS_WEBHOOK_KEY`
- `JARVIS_PREVENDAS_BOT_KEY_SDR_SENA_V4` (ou o legado `JARVIS_PREVENDAS_BOT_KEY`, só para esse bot)
- Para outro bot: `JARVIS_PREVENDAS_BOT_KEY_<ID>` ou `JARVIS_PREVENDAS_BOT_KEYS` em JSON

Para QR e envio humano pela Evolution:

- `EVOLUTION_API_URL`
- `EVOLUTION_API_KEY`

Opcionais:

- `JARVIS_PREVENDAS_KEY` — chave extra do painel
- `JARVIS_PREVENDAS_MODO=teste` (padrão) ou `producao`
- `JARVIS_PREVENDAS_ENVIOS_REAIS=1` — só vale junto com modo produção
- `JARVIS_PREVENDAS_NUMEROS_TESTE=5511...,5511...`

Nunca coloque essas chaves no HTML/JS do desktop.

## Tabelas novas (aditivas)

`pv_bots`, `pv_conversas`, `pv_mensagens`, `pv_alertas`, `pv_envios`, `pv_conexoes`, `pv_config`.

Criadas com `CREATE TABLE IF NOT EXISTS` na primeira chamada da ponte. As tabelas `jarvis_*` não são alteradas. Não há `DROP` nem limpeza de conversas.

## Testar localmente

```bash
npm test
```

Os testes usam store em memória e Evolution simulada (`JARVIS_PREVENDAS_STORE=memoria`, `JARVIS_PREVENDAS_EVOLUTION_MOCK=1`). Não acessam Neon de produção, não conectam WhatsApp e não enviam mensagem real.

## Desligar

1. `POST /api/jarvis/pre-vendas/desligar` com a chave de escrita, ou
2. `JARVIS_PREVENDAS_ATIVO=0` na Vercel.

As rotas antigas do Jarvis continuam. Os dados da ponte permanecem no banco.
