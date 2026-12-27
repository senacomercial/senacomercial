# senacomercial.com

site institucional da sena comercial. estático, sem build: html + css + js.

## estrutura

- `index.html` — página genérica (todos os nichos)
- `assets/site.css` — tokens e componentes (segue o DESIGN.md)
- `assets/site.js` — motions (gsap + scrolltrigger + lenis), cronômetro e contatos
- `assets/img` — logo vetorizada (lobo, wordmark, logo completa)
- `assets/fonts`, `assets/vendor` — fontes e libs hospedadas no próprio site
- `vercel.json` — urls limpas e cache

## contatos

tudo em um lugar só: bloco `CONFIG` no topo de `assets/site.js` (whatsapp, mensagem, e-mail).

## páginas nichadas

crie uma pasta por nicho com um `index.html` dentro (ex: `imobiliario/index.html`) reaproveitando
`/assets/site.css` e `/assets/site.js`. a url fica `senacomercial.com/imobiliario`.

## rodar local

```
npx serve .
```

## deploy

projeto vercel conectado a este repositório, framework preset "other", sem build command. cada push na `main` publica.

## jarvis

as rotas `/api/jarvis/*` gravam no neon postgres. configure `JARVIS_DATABASE_URL` (ou `DATABASE_URL`) e as chaves `JARVIS_WRITE_KEY`, `JARVIS_READ_KEY`, `JARVIS_PAINEL_KEY_MAVIS`, `JARVIS_PAINEL_KEY_ORQUESTRADOR`, `JARVIS_PAINEL_KEY_FINANCEIRO`. `JARVIS_PAINEIS_ATIVO=0` desliga só os painéis.

a ponte da página Pré-vendas fica em `/api/jarvis/pre-vendas/*` e nasce desligada (`JARVIS_PREVENDAS_ATIVO` diferente de `1`). contrato, testes e instalação da Evolution: `docs/pre-vendas-api.md` e `infra/evolution/README.md`.

o canal em tempo real (lote dos bots + SSE para a Galisteu) fica em `docs/jarvis-tempo-real.md`. nasce desligado: só responde com `JARVIS_TEMPO_REAL_ATIVO=1`.

a arquitetura híbrida (Cofre no Drive → cópia no Neon, dados quentes das IAs) fica em `docs/sena-hibrido.md`. nasce desligada: só responde com `SENA_HIBRIDO_ATIVO=1`. A automação de canal e conferência também nasce desligada (`SENA_HIBRIDO_AUTOMACAO_ATIVA`).
