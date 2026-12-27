/* Adaptador da ponte Pré-vendas para window.PreVendas.setFonte(...).
 * Converte o JSON de GET /api/jarvis/pre-vendas/painel para o formato da página.
 * Não mistura dados de exemplo com dados reais: modo sempre "real".
 * A chave da Evolution não entra aqui. O desktop deve chamar o backend local,
 * que por sua vez usa JARVIS_READ_KEY / JARVIS_WRITE_KEY.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PreVendasAdaptador = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function horaOuVazio(v) {
    return v == null ? '' : String(v);
  }

  function kpiDaApi(card, indice) {
    const indisponivel = !card || card.disponivel === false || card.v == null;
    return {
      v: indisponivel ? '—' : card.v,
      src: (card && card.src) ? String(card.src) : 'Indisponível — sem fonte real',
      sp: (card && Array.isArray(card.sp) && card.sp.length) ? card.sp : [0, 0, 0, 0, 0, 0, 0]
    };
  }

  function perfDaApi(d) {
    if (!d || d.disponivel === false || d.taxa == null) {
      return { taxa: 0, meta: 0, setores: [0, 0, 0], disponivel: false };
    }
    return {
      taxa: Number(d.taxa) || 0,
      meta: d.meta_disponivel && d.meta != null ? Number(d.meta) : 0,
      setores: Array.isArray(d.setores) ? d.setores : [0, 0, 0],
      disponivel: true
    };
  }

  function alinDaApi(metricas) {
    const lista = metricas && Array.isArray(metricas.alinhamentos) ? metricas.alinhamentos : [];
    return lista.map(function (a) {
      return [a.hora || '', a.lead || '', a.tipo || '', a.status || 'agen'];
    });
  }

  function alertsDaApi(metricas) {
    return metricas && Array.isArray(metricas.alertas) ? metricas.alertas : [];
  }

  function funnelDaApi(metricas) {
    if (!metricas || !metricas.funil || metricas.funil.disponivel === false || !metricas.funil.valores) {
      return [0, 0, 0, 0];
    }
    return metricas.funil.valores;
  }

  function weekDaApi(metricas) {
    if (!metricas || !metricas.semana || metricas.semana.disponivel === false) {
      return [[0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0]];
    }
    return [
      metricas.semana.coleados || metricas.semana.coletados || [0, 0, 0, 0, 0, 0, 0],
      metricas.semana.disparados || [0, 0, 0, 0, 0, 0, 0]
    ];
  }

  function leadDaApi(l) {
    return {
      id: l.id,
      name: l.name || l.nome || l.id,
      co: l.co || l.empresa || l.telefone || '',
      mode: l.mode === 'hu' || l.controle === 'humano' ? 'hu' : 'ia',
      ag: Boolean(l.ag || l.agendado),
      unread: Number(l.unread || l.nao_lidas || 0),
      time: horaOuVazio(l.time || l.ultima_hora),
      taken: l.taken,
      msgs: Array.isArray(l.msgs) ? l.msgs.map(function (m) {
        return {
          from: m.from || m.de || 'lead',
          text: m.text || m.texto || '',
          time: horaOuVazio(m.time),
          ia: (m.from || m.de) === 'sys' && /devolveu|reativada/i.test(m.text || m.texto || '')
        };
      }) : []
    };
  }

  function botDaApi(b) {
    const metricas = b.metricas || {};
    const cards = Array.isArray(metricas.cards) ? metricas.cards : [null, null, null, null];
    return {
      id: b.id,
      name: b.name || b.nome,
      short: b.short || b.curto || b.name || b.nome,
      ini: b.ini || b.iniciais || 'SD',
      color: b.color || b.cor || '#FFD400',
      status: b.status || (b.suspenso ? 'pause' : 'onl'),
      statusTx: b.statusTx || (b.suspenso ? 'Suspensa' : 'Online'),
      kpi: [0, 1, 2, 3].map(function (i) { return kpiDaApi(cards[i], i); }),
      perf: perfDaApi(metricas.desempenho),
      alin: alinDaApi(metricas),
      alerts: alertsDaApi(metricas),
      funnel: funnelDaApi(metricas),
      week: weekDaApi(metricas),
      tasks: [],
      leads: Array.isArray(b.leads) ? b.leads.map(leadDaApi) : []
    };
  }

  function botVazioReal() {
    return botDaApi({
      id: 'sem-dados',
      name: 'Sem dados reais',
      short: 'Sem dados',
      ini: '—',
      color: '#8D969F',
      status: 'pause',
      statusTx: 'Indisponível',
      metricas: { cards: [] },
      leads: []
    });
  }

  function converterParaFonte(pacote, callbacks) {
    const botsApi = pacote && Array.isArray(pacote.bots) ? pacote.bots : [];
    let bots = botsApi.map(botDaApi);
    // A página só troca a fonte se bots.length > 0. Um bot vazio evita
    // cair de volta nos dados de exemplo quando a API ainda não tem conversas.
    if (!bots.length) bots = [botVazioReal()];
    const fonte = {
      modo: 'real',
      bots: bots,
      onEnviarMensagem: callbacks && callbacks.onEnviarMensagem,
      onAlterarControle: callbacks && callbacks.onAlterarControle,
      onAbrirWhatsApp: callbacks && callbacks.onAbrirWhatsApp
    };
    return fonte;
  }

  async function carregarPainel(opcoes) {
    const base = String((opcoes && opcoes.baseUrl) || '').replace(/\/$/, '');
    const chave = (opcoes && opcoes.chave) || '';
    const fetchImpl = (opcoes && opcoes.fetch) || (typeof fetch === 'function' ? fetch : null);
    if (!base || !chave || !fetchImpl) {
      const err = new Error('adaptador sem baseUrl, chave ou fetch');
      err.code = 'ADAPTADOR_CONFIG';
      throw err;
    }
    const res = await fetchImpl(base + '/api/jarvis/pre-vendas/painel', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + chave, Accept: 'application/json' }
    });
    const json = await res.json();
    if (!res.ok || !json || json.ok === false) {
      const err = new Error((json && json.erro) || 'falha ao ler painel');
      err.code = 'ADAPTADOR_HTTP';
      err.status = res.status;
      throw err;
    }
    return json;
  }

  async function aplicarNoDesktop(opcoes) {
    const pacote = await carregarPainel(opcoes);
    const fonte = converterParaFonte(pacote, opcoes);
    if (typeof window !== 'undefined' && window.PreVendas && typeof window.PreVendas.setFonte === 'function') {
      window.PreVendas.setFonte(fonte);
    }
    return fonte;
  }

  // A página atual troca o modo localmente e só depois chama o callback.
  // Em modo real, recarregue o painel depois da API: se a chamada falhar,
  // o estado volta ao que o servidor gravou.
  const chavesEnvio = {};

  function chaveEnvioEstavel(botId, leadId, texto) {
    const k = String(botId || '') + '::' + String(leadId || '') + '::' + String(texto || '');
    if (!chavesEnvio[k]) {
      chavesEnvio[k] = 'pv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }
    return chavesEnvio[k];
  }

  function liberarChaveEnvio(botId, leadId, texto) {
    delete chavesEnvio[String(botId || '') + '::' + String(leadId || '') + '::' + String(texto || '')];
  }

  function fonteComConfirmacao(pacote, opcoes) {
    opcoes = opcoes || {};
    return converterParaFonte(pacote, {
      onAbrirWhatsApp: opcoes.onAbrirWhatsApp,
      onAlterarControle: async function (ev) {
        try {
          if (typeof opcoes.confirmarControle === 'function') {
            await opcoes.confirmarControle(ev);
          }
        } finally {
          if (typeof opcoes.recarregar === 'function') {
            const novoPacote = await opcoes.recarregar();
            const novaFonte = fonteComConfirmacao(novoPacote, opcoes);
            if (typeof window !== 'undefined' && window.PreVendas && window.PreVendas.setFonte) {
              window.PreVendas.setFonte(novaFonte);
            }
            return novaFonte;
          }
        }
      },
      onEnviarMensagem: async function (ev) {
        const botId = ev && ev.bot && ev.bot.id;
        const leadId = ev && ev.lead && ev.lead.id;
        const texto = ev && ev.texto;
        const chave = chaveEnvioEstavel(botId, leadId, texto);
        try {
          if (typeof opcoes.confirmarEnvio === 'function') {
            await opcoes.confirmarEnvio(Object.assign({}, ev, { idempotency_key: chave }));
            liberarChaveEnvio(botId, leadId, texto);
          }
        } catch (e) {
          if (e && e.resultado_incerto) {
            // Mantém a mesma chave: um novo clique não pode gerar outro envio.
          }
          throw e;
        } finally {
          if (typeof opcoes.recarregar === 'function') {
            const novoPacote = await opcoes.recarregar();
            const novaFonte = fonteComConfirmacao(novoPacote, opcoes);
            if (typeof window !== 'undefined' && window.PreVendas && window.PreVendas.setFonte) {
              window.PreVendas.setFonte(novaFonte);
            }
            return novaFonte;
          }
        }
      }
    });
  }

  return {
    converterParaFonte: converterParaFonte,
    fonteComConfirmacao: fonteComConfirmacao,
    chaveEnvioEstavel: chaveEnvioEstavel,
    liberarChaveEnvio: liberarChaveEnvio,
    carregarPainel: carregarPainel,
    aplicarNoDesktop: aplicarNoDesktop,
    botDaApi: botDaApi
  };
});
