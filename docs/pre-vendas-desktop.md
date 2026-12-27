# Desktop Galisteu · como plugar a Pré-vendas

A página atual (`pre-vendas.js` no Windows do SENA) aceita:

```js
window.PreVendas.setFonte({
  bots,
  modo: "real",
  onEnviarMensagem,
  onAlterarControle,
  onAbrirWhatsApp
});
```

O arquivo `ponte-app.js` mostra o padrão: o HTML chama `window.pywebview.api.*` e o Python busca os dados. A chave da Evolution **não** entra no JavaScript.

## Backend local (Python), esboço

O app já tem chave de leitura do Jarvis. Acrescente um método, sem colocar `EVOLUTION_API_KEY` no desktop:

```python
import os, json, urllib.request

def pre_vendas_painel():
    base = os.environ.get("JARVIS_API_BASE", "https://senacomercial.com")
    chave = os.environ.get("JARVIS_READ_KEY", "")
    req = urllib.request.Request(
        base + "/api/jarvis/pre-vendas/painel",
        headers={"Authorization": "Bearer " + chave, "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))
```

No HTML, depois de `pywebviewready`:

```html
<script src="pre-vendas-adaptador.js"></script>
<script>
async function ligarPreVendasReal() {
  const api = window.pywebview && window.pywebview.api;
  if (!api || typeof api.pre_vendas_painel !== "function") return;
  const pacote = await api.pre_vendas_painel();
  const opcoes = {
    confirmarControle: async ({ bot, lead, modo }) => {
      const acao = modo === "hu" ? "assumir" : "devolver";
      const r = await api.pre_vendas_controle(bot.id, lead.id, acao);
      if (!r || r.ok === false) throw new Error((r && r.erro) || "controle recusado");
    },
    confirmarEnvio: async ({ bot, lead, texto, idempotency_key }) => {
      const r = await api.pre_vendas_enviar(bot.id, lead.id, texto, idempotency_key);
      if (r && r.resultado_incerto) {
        const err = new Error(r.erro || "resultado incerto");
        err.resultado_incerto = true;
        throw err;
      }
      if (!r || r.ok === false) throw new Error((r && r.erro) || "envio recusado");
    },
    recarregar: async () => api.pre_vendas_painel()
  };
  window.PreVendas.setFonte(window.PreVendasAdaptador.fonteComConfirmacao(pacote, opcoes));
}
</script>
```

`pre_vendas_enviar` e `pre_vendas_controle` no Python usam `JARVIS_WRITE_KEY`. A chave de envio vem do adaptador (`idempotency_key`) e deve ser reenviada igual em nova tentativa. Não gere UUID novo a cada clique: isso pode duplicar se a primeira reserva ficou incerta.

## Regras

- Sem pacote real, **não** chame `setFonte` com os bots de exemplo misturados.
- Se a API estiver desligada (404), mantenha a página em exemplo **ou** mostre indisponível — não invente métricas.
- QR Code: o Python chama `GET .../qrcode` com `JARVIS_WRITE_KEY` e mostra a imagem `base64` no painel. A chave de leitura não obtém QR.
- A página atual troca o modo **antes** de chamar `onAlterarControle`. Em modo real use `fonteComConfirmacao`: depois da API (sucesso ou falha) o painel é recarregado do servidor. Se assumir falhar, a tela volta para IA ativa. Não use só `converterParaFonte` com callback que ignora o erro.
- Se o envio voltar `resultado_incerto`, mostre ao operador que a mensagem pode ter saído. Não dispare outro envio automático. O operador confere o WhatsApp antes de reenviar.
- A chave estável do adaptador se perde ao recarregar a página ou se o texto mudar.
- Enquanto o SDR SENA V4 não consultar a trava, o botão Assumir pausa o registro na ponte, mas o WhatsApp Web do bot ainda pode enviar. Isso precisa ser ligado no bot, em outra tarefa.
