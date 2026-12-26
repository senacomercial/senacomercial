# Jarvis em tempo real — bots → Neon → Galisteu

Este documento descreve a passagem de dados em tempo real dos bots da Sena Comercial (incluindo o SDR SENA V4) para os painéis da Galisteu (app desktop Jarvis, Windows, Python + WebView).

O recurso nasce **desligado**. Fazer merge deste código **não** ativa o canal, **não** publica o site e **não** roda migração no Neon de produção.

O repositório **não contém** `CLAUDE.md`. O contrato atual foi lido em `api/jarvis/*`, `lib/jarvis-*.js` e nos testes da Fase 3 / PR #26.

## Contrato atual (antes deste recurso)

| Rota | Auth | Função |
| --- | --- | --- |
| `GET /api/jarvis/saude` | nenhuma | `{ok, armazenamento, chaves}` |
| `POST /api/jarvis/resposta` | `JARVIS_WRITE_KEY` | grava resposta da MaVIS |
| `GET /api/jarvis/respostas?desde=` | `JARVIS_READ_KEY` ou write | polling, teto 25 |
| `POST/GET /api/jarvis/status` | write / read | status único, substitui o JSON inteiro |
| `POST /api/jarvis/painel/<aba>` | chave do bot dono | um painel por aba |
| `GET /api/jarvis/paineis` | read ou write | lê todas as abas |

Persistência: Neon Postgres (`JARVIS_DATABASE_URL` ou `DATABASE_URL`), tabelas `jarvis_paineis`, `jarvis_respostas`, `jarvis_status`. A Galisteu hoje consulta em intervalo. Este recurso acrescenta um canal novo; as rotas acima **não mudam** enquanto `JARVIS_TEMPO_REAL_ATIVO` não for `1`.

## Decisão de implementação

A Vercel atende cada pedido numa instância serverless. Memória local **não** atravessa instâncias. Por isso:

1. O bot envia um **lote** autenticado.
2. A API grava o lote no Neon **na hora** e só então responde `200`. O agrupamento de alguns segundos acontece no **cliente do bot**, com fila em disco. Assim um isolate que congela não perde evento já aceito, e um crash antes do `flush` reenvia o mesmo `evento_id`.
3. O SSE **não** usa pub/sub em memória. Cada conexão consulta primeiro a marca de uma linha (`jarvis_evento_seq`) a cada 2 s e só lê `jarvis_eventos` quando a marca avançou.
4. `Last-Event-ID` (ou `?desde=<seq>`) recupera o que passou durante a queda.
5. A conexão SSE termina antes do teto da função (padrão 240 s; a Vercel hoje permite até 300 s no Hobby) e manda `event: reconectar`. O adaptador desktop reconecta sozinho.

Não há `LISTEN/NOTIFY`: o driver HTTP do Neon não segura sessão longa, a URL pooled em modo transação também não, e um serviço extra (Redis, fila paga) ficou de fora de propósito.

O `seq` **não** é `BIGSERIAL`. `BIGSERIAL` numera no `INSERT`; outra transação pode confirmar um `seq` maior antes, o SSE avança o cursor e o evento atrasado some. O `seq` sai de `UPDATE jarvis_evento_seq ... RETURNING` na mesma instrução do `INSERT`: o lock da linha vale até o commit, então a ordem de `seq` é a ordem de visibilidade.

## Rotas novas (só com `JARVIS_TEMPO_REAL_ATIVO=1`)

### `POST /api/jarvis/eventos`

- Header: `Authorization: Bearer <chave do bot>`
- Corpo:

```json
{
  "bot": "sdr-sena-v4",
  "lote_id": "opcional",
  "eventos": [
    {
      "evento_id": "id-estavel-do-bot",
      "tipo": "snapshot",
      "dados": {
        "leads_coletados": 12,
        "fila_disparo": 4,
        "disparados": 8,
        "agendados_dia": 2,
        "funil": {"coletado": 12, "fila": 4, "disparado": 8, "respondeu": 3, "agendado": 2},
        "status": "ativo"
      }
    }
  ]
}
```

- Tipos: `snapshot`, `metrica`, `status`, `funil`.
- `evento_id` é único. Reenvio devolve o mesmo `seq` e `duplicado: true`.
- Snapshot atualiza `jarvis_bot_estado` daquele bot.
- Lote com mais de 50 eventos: o servidor responde 413; o cliente parte a fila em fatias de 50.
- Evento inválido no meio do lote **não** derruba os válidos. A resposta traz `recusados: [{evento_id, erro}]` sem o corpo. O cliente tira o recusado da fila, grava em `JARVIS_SPOOL_RECUSADOS` e segue. Log só com `evento_id` e motivo, sem dado pessoal.
- Recusa campo de chave/senha/token, dado pessoal de lead (`nome`, `telefone`, `email`, `cpf`…) e dado bancário (`conta`, `agencia`, `pix`, `cartao`…).
- Financeiro: só números e rótulos da empresa.

Chaves de escrita por bot:

| Bot | Variável |
| --- | --- |
| `sdr-sena-v4` | `JARVIS_BOT_KEY_SDR_SENA_V4` |
| `mavis` | `JARVIS_BOT_KEY_MAVIS` |
| `orquestrador` | `JARVIS_BOT_KEY_ORQUESTRADOR` |
| `financeiro` | `JARVIS_BOT_KEY_FINANCEIRO` |

A chave de um bot não publica por outro. `JARVIS_READ_KEY` e `JARVIS_WRITE_KEY` **não** escrevem neste canal.

### `GET /api/jarvis/eventos?desde=<seq>`

Recuperação pontual. Auth: `Authorization: Bearer <JARVIS_READ_KEY>`. A chave de escrita do bot **não** lê.

### `GET /api/jarvis/bots`

Último snapshot de cada bot. `cursor_seq` é lido **antes** dos snapshots; `ultimo_seq` é a marca depois. Na primeira conexão o adaptador usa `cursor_seq` como ponto de partida do SSE, para não perder evento gravado entre as duas leituras.

### `GET /api/jarvis/fluxo`

SSE (`text/event-stream`). Auth: header `Authorization` com `JARVIS_READ_KEY`. Envie `Last-Event-ID: <seq>` na reconexão.

Eventos SSE: `ola`, `snapshot`, `status`, `metrica`, `funil`, `resync` (histórico já apagado; recarregue `/bots`), `reconectar`.

**Não** coloque chave na URL. O `EventSource` do navegador não serve, porque não envia `Authorization`. O app desktop deve usar o adaptador Python.

## Como usar

1. Aplique a migração aditiva **depois** da revisão, no banco de teste primeiro: `migrations/20261226_jarvis_tempo_real.sql`. Se a tabela antiga com `BIGSERIAL` já existir num ambiente de teste, aplique também `migrations/20261226_jarvis_tempo_real_seq.sql`. Este PR **não** executa SQL em produção.
2. Configure as variáveis abaixo no ambiente de teste.
3. Ligue `JARVIS_TEMPO_REAL_ATIVO=1` só nesse ambiente.
4. No bot, use `clientes/jarvis_publicar.py`.
5. Na Galisteu, use `clientes/jarvis_sse.py`.

Exemplo SDR (dados fictícios):

```bat
set JARVIS_BASE_URL=http://127.0.0.1:47991
set JARVIS_BOT_ID=sdr-sena-v4
set JARVIS_BOT_KEY=bot-sdr-ficticia-teste
python exemplos/sdr_sena_v4_publicar.py
```

O snapshot do SDR leva só contagens: leads coletados, fila de disparo, disparados, agendados do dia, funil e status.

## Como testar

Somente dados de teste e chaves fictícias. Não aponte para lead real nem para o Neon de produção.

```bash
npm install
npm test
```

Mock local (Postgres em memória):

```bash
set PORTA=47991
node tests-fase3/servidor-mock.js
```

O mock já liga o recurso e usa chaves fictícias (`leitura-ficticia-teste`, `bot-sdr-ficticia-teste`).

## Como desligar

- Deixe `JARVIS_TEMPO_REAL_ATIVO` vazio ou diferente de `1`. As rotas novas voltam a responder como rota inexistente (`404` se o canal antigo estiver configurado; `503` se faltar chave/banco, igual a qualquer ação desconhecida hoje).
- Painéis, respostas e status continuam iguais.
- Para desligar de vez depois de ter ligado: remova a variável e faça redeploy. Os dados novos ficam nas tabelas aditivas; nada é apagado por este recurso.

## Variáveis de ambiente

Já usadas pelo Jarvis:

- `JARVIS_DATABASE_URL` ou `DATABASE_URL`
- `JARVIS_READ_KEY`
- `JARVIS_WRITE_KEY` (canal antigo; **não** autentica o tempo real)
- `JARVIS_PAINEL_KEY_MAVIS`, `JARVIS_PAINEL_KEY_ORQUESTRADOR`, `JARVIS_PAINEL_KEY_FINANCEIRO`

Novas, só quando for ligar:

- `JARVIS_TEMPO_REAL_ATIVO=1`
- `JARVIS_BOT_KEY_SDR_SENA_V4`
- `JARVIS_BOT_KEY_MAVIS`
- `JARVIS_BOT_KEY_ORQUESTRADOR`
- `JARVIS_BOT_KEY_FINANCEIRO`

Opcionais:

- `JARVIS_TEMPO_REAL_POLL_MS` (padrão 2000, mínimo 1000)
- `JARVIS_TEMPO_REAL_STREAM_MS` (padrão 240000, máximo 270000)

Clientes:

- Bot: `JARVIS_BASE_URL`, `JARVIS_BOT_ID`, `JARVIS_BOT_KEY`, `JARVIS_LOTE_SEGUNDOS`, `JARVIS_SPOOL`, `JARVIS_SPOOL_RECUSADOS`, `JARVIS_LOTE_MAX`
- Desktop: `JARVIS_BASE_URL`, `JARVIS_READ_KEY`, `JARVIS_SSE_ESTADO`

Chaves, tokens e senhas **somente** por variável de ambiente.

## Instalação no app desktop (Galisteu / Jarvis)

1. Copie `clientes/jarvis_sse.py` para a pasta do app Windows.
2. Defina no ambiente do processo (atalho, serviço ou `.env` local fora do git):
   - `JARVIS_BASE_URL=https://senacomercial.vercel.app` (só depois do deploy autorizado)
   - `JARVIS_READ_KEY=...`
3. No processo Python do WebView, suba uma thread:

```python
from jarvis_sse import ClienteFluxoJarvis

cliente = ClienteFluxoJarvis()

def ao_evento(quadro):
    # Encaminhe quadro["data"] para o JavaScript do WebView
    # (evaluate_js / postMessage). Não logue headers nem a chave.
    pass

import threading
threading.Thread(target=lambda: cliente.acompanhar(ao_evento), daemon=True).start()
```

4. Na primeira subida, `acompanhar` busca `/api/jarvis/bots` e depois abre o SSE.
5. Guarde o último `seq` (`JARVIS_SSE_ESTADO`). Na reconexão o adaptador envia `Last-Event-ID`.
6. Enquanto o recurso estiver desligado no servidor, o SSE responde 404: mantenha o polling antigo de `/api/jarvis/paineis` e `/api/jarvis/status`.

## Limitações reais

- Atraso típico de até ~2 s + o intervalo do lote do bot (padrão 3 s). Não é push instantâneo entre instâncias.
- Cada dashboard conectado ainda consulta o Neon a cada poll, mas no ocioso a consulta é só `SELECT valor FROM jarvis_evento_seq` (uma linha). A tabela de eventos só é lida quando a marca avançou. Sem Redis/fila paga. `LISTEN/NOTIFY` exigiria sessão longa e URL não pooled; não foi adotado.
- Dezenas de conexões SSE ainda somam leituras e tempo de função. Um único app desktop continua o caso previsto.
- A função SSE morre no `maxDuration` (configurado em 300 s) e em qualquer reciclagem da Vercel. Sem reconexão com `Last-Event-ID`, o painel perde o intervalo.
- Eventos somem após 48 h. Snapshots em `jarvis_bot_estado` permanecem. Se o desktop ficar offline mais que a retenção, o SSE manda `resync` e o adaptador recarrega `/bots`.
- O lote só fica durável no servidor depois do `200`. Antes disso, a durabilidade é o spool local do bot.
- Dois flushes simultâneos do mesmo `evento_id` não duplicam linha; o segundo conta como duplicado.
- Sem a migração, ligar a flag faz a API tentar `CREATE TABLE IF NOT EXISTS` na primeira chamada. Prefira aplicar o SQL revisado antes.
- Este PR não altera o SDR SENA V4 em produção, não mexe no PR #27 e não ativa webhook.
- `GET /api/jarvis/saude` não anuncia o recurso novo, para não mudar o contrato antigo.

## Arquivos

- `lib/jarvis-tempo-real.js` — rotas novas
- `lib/jarvis-db.js` — tabelas e queries aditivas
- `migrations/20261226_jarvis_tempo_real.sql` — migração aditiva, não executada aqui
- `migrations/20261226_jarvis_tempo_real_seq.sql` — aditivo para a marca de seq
- `_backup/jarvis-tempo-real-revisao-2026-12-26/` — cópia anterior à correção da revisão
- `clientes/jarvis_publicar.py` — lote + spool + idempotência
- `clientes/jarvis_sse.py` — SSE + reconexão + `Last-Event-ID`
- `exemplos/sdr_sena_v4_publicar.py` — exemplo com números fictícios
- `_backup/jarvis-tempo-real-2026-12-26/` — cópia dos arquivos alterados
