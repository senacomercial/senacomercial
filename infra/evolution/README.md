# Evolution API v2 · VPS Hostinger / Docker Compose

Pacote para hospedar uma **nova** Evolution API. A VPS prevista é da Hostinger. O SENA ainda não confirmou se ela já tem Docker ou EasyPanel. O caminho principal é **Docker Compose simples**. EasyPanel é opcional.

Versão fixa: `evoapicloud/evolution-api:v2.3.8` (API v2). Postgres 15.10 e Redis 7.4.2. Sem tag `latest`.

Este pacote **não** conecta WhatsApp, **não** ativa webhook e **não** envia mensagem.

## O que sobe

| Serviço | Função | Porta pública |
|---|---|---|
| evolution-api | Evolution API v2 | não (só rede interna) |
| evolution-postgres | banco da Evolution | não |
| evolution-redis | cache | não |
| caddy (perfil `vps`) | HTTPS Let's Encrypt | 80 e 443 |

Volumes persistentes: instâncias WhatsApp, dados do Postgres, AOF do Redis, certificados do Caddy.

A chave `AUTHENTICATION_API_KEY` fica só no servidor da Evolution e nas variáveis da API do site (`EVOLUTION_API_KEY`). O desktop Galisteu **não** recebe essa chave.

## 1. Preparar o `.env`

```bash
cd infra/evolution
cp .env.example .env
```

Edite `.env`:

1. Troque `AUTHENTICATION_API_KEY`, `POSTGRES_PASSWORD` e `REDIS_PASSWORD`.
2. Ajuste `DATABASE_CONNECTION_URI` e `CACHE_REDIS_URI` com as mesmas senhas.
3. Coloque o domínio real em `SERVER_URL` e `EVOLUTION_DOMAIN`.

## 2. Hostinger: conferir ou instalar Docker

Entre por SSH na VPS e rode:

```bash
docker --version
docker compose version
```

Se os dois comandos responderem, pule para o passo 3.

Se não houver Docker, numa VPS Ubuntu da Hostinger:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
```

Saia e entre de novo no SSH. Confira outra vez `docker compose version`.

Não é necessário instalar EasyPanel.

## 3. VPS com Docker Compose + HTTPS

Requisitos: Docker Engine, plugin Compose, DNS do domínio apontando para a VPS, portas 80/443 abertas.

```bash
cd infra/evolution
docker compose --profile vps up -d
docker compose ps
```

O Caddy pede o certificado sozinho. Teste só a saúde HTTP da API, **sem** criar instância e **sem** QR:

```bash
curl -sS "https://SEU-DOMINIO/" 
```

A Evolution responde na raiz quando está no ar. Não chame `/instance/connect` neste passo.

## 4. EasyPanel (opcional)

1. Crie um projeto novo, por exemplo `galisteu-evolution`.
2. Adicione um serviço **Compose** e cole o conteúdo de `docker-compose.yml`.
3. No EasyPanel, **não** ative o perfil `vps` (o proxy do painel já faz HTTPS). Remova ou ignore o serviço `caddy`.
4. Cadastre as variáveis do `.env.example` no serviço da API, Postgres e Redis.
5. Publique só o serviço `evolution-api` na porta interna `8080`, com domínio e HTTPS do EasyPanel.
6. Não publique as portas 5432 e 6379.

## 5. Ligar na API do site (depois, com autorização)

No projeto Vercel do site, quando for a hora (não agora):

- `EVOLUTION_API_URL=https://SEU-DOMINIO`
- `EVOLUTION_API_KEY=` a mesma `AUTHENTICATION_API_KEY`

Crie uma instância por bot, por exemplo `sdr-sena-v4`. A IA SDR Richard Mix permanece suspensa: não crie nem conecte instância para ela.

O QR Code sai pelo painel autenticado (`GET /api/jarvis/pre-vendas/bots/sdr-sena-v4/qrcode` com chave de escrita), nunca pelo navegador direto na Evolution.

## 6. Webhook (só depois de autorização)

Não ative agora. Quando o SENA autorizar:

1. Defina `JARVIS_PREVENDAS_WEBHOOK_KEY` na Vercel.
2. Na Evolution, configure o webhook da instância para `https://senacomercial.com/api/jarvis/pre-vendas/webhook`.
3. Envie o header `Authorization: Bearer <JARVIS_PREVENDAS_WEBHOOK_KEY>` (campo `headers` do `/webhook/set/{instance}`).
4. Eventos: `MESSAGES_UPSERT`, `MESSAGES_UPDATE`, `SEND_MESSAGE`, `CONNECTION_UPDATE`, `QRCODE_UPDATED`.

## 7. Desligar

```bash
docker compose --profile vps down
```

`down` **não** apaga volumes. Não use `down -v` a menos que o SENA peça para apagar sessões e banco da Evolution.

Para desligar só a ponte no site, sem mexer na VPS: `POST /api/jarvis/pre-vendas/desligar` ou `JARVIS_PREVENDAS_ATIVO=0`.

## 8. Dispositivo vinculado

A conexão aprovada é por QR Code, como **dispositivo vinculado adicional**. O celular e o WhatsApp Web atuais continuam. No celular: WhatsApp → Aparelhos conectados → Conectar aparelho.

Não desconecte o WhatsApp Web do SDR SENA V4 neste passo.
