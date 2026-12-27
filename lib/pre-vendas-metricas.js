// Métricas só com dados reais gravados. Sem fonte, devolve indisponível.

function inicioDoDia(ts, fusoHoras) {
  const d = new Date(ts + (fusoHoras || -3) * 3600 * 1000);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - (fusoHoras || -3) * 3600 * 1000;
}

function horaLocal(ts) {
  const d = new Date(ts - 3 * 3600 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return hh + ':' + mm;
}

function diaSemanaIndex(ts) {
  const d = new Date(ts - 3 * 3600 * 1000);
  const js = d.getUTCDay();
  return js === 0 ? 6 : js - 1;
}

function kpi(valor, fonte, disponivel) {
  return {
    v: disponivel ? valor : null,
    disponivel: Boolean(disponivel),
    src: fonte,
    sp: disponivel ? null : []
  };
}

function sparkPorDia(valores) {
  return valores;
}

async function montarMetricas(store, botId, agora) {
  agora = agora || Date.now();
  const conversas = await store.listarConversas(botId);
  const mensagens = await store.listarMensagensBot(botId);
  const alertas = await store.listarAlertas(botId, 20);
  const inicioHoje = inicioDoDia(agora, -3);
  const inicioSemana = inicioHoje - diaSemanaIndex(agora) * 24 * 3600 * 1000;

  const coletadosHoje = conversas.filter(function (c) { return c.criado_em >= inicioHoje; }).length;
  const disparados = conversas.filter(function (c) {
    return mensagens.some(function (m) { return m.conversa_id === c.id && (m.de === 'ia' || m.de === 'hu'); });
  }).length;
  const agendadosHoje = conversas.filter(function (c) { return c.agendado && c.atualizado_em >= inicioHoje; }).length;

  const contactados = disparados;
  const respondidos = conversas.filter(function (c) {
    const msgs = mensagens.filter(function (m) { return m.conversa_id === c.id; });
    const teveSaida = msgs.some(function (m) { return m.de === 'ia' || m.de === 'hu'; });
    const teveEntrada = msgs.some(function (m) { return m.de === 'lead'; });
    return teveSaida && teveEntrada;
  }).length;
  const interessados = conversas.filter(function (c) { return c.interessado; }).length;
  const agendados = conversas.filter(function (c) { return c.agendado; }).length;

  const temConversas = conversas.length > 0;
  const taxa = contactados > 0 ? Math.round((respondidos / contactados) * 100) : null;

  const coletadosSemana = [0, 0, 0, 0, 0, 0, 0];
  const disparadosSemana = [0, 0, 0, 0, 0, 0, 0];
  conversas.forEach(function (c) {
    if (c.criado_em >= inicioSemana) coletadosSemana[diaSemanaIndex(c.criado_em)] += 1;
  });
  mensagens.forEach(function (m) {
    if ((m.de === 'ia' || m.de === 'hu') && m.ts >= inicioSemana) {
      disparadosSemana[diaSemanaIndex(m.ts)] += 1;
    }
  });

  const sparkColetados = coletadosSemana.slice();

  return {
    cards: [
      kpi(coletadosHoje, 'Conversas novas gravadas hoje pela ponte', temConversas || coletadosHoje > 0),
      kpi(null, 'Fila de disparo: sem fonte ligada à ponte', false),
      kpi(disparados, 'Conversas com pelo menos uma mensagem enviada', temConversas),
      kpi(agendadosHoje, 'Conversas marcadas como agendadas hoje', agendadosHoje > 0 || conversas.some(function (c) { return c.agendado; }))
    ].map(function (c, i) {
      if (i === 0 && c.disponivel) c.sp = sparkColetados;
      return c;
    }),
    desempenho: {
      taxa: taxa,
      disponivel: taxa != null,
      meta: null,
      meta_disponivel: false,
      setores: null,
      setores_disponivel: false,
      fonte: taxa != null ? 'Respondidos / contactados nas conversas gravadas' : 'Sem conversas contactadas ainda'
    },
    funil: {
      valores: temConversas ? [contactados, respondidos, interessados, agendados] : null,
      disponivel: temConversas,
      fonte: temConversas ? 'Conversas e mensagens gravadas (7 dias corridos no recorte atual da base)' : 'Sem conversas gravadas'
    },
    semana: {
      coletados: temConversas ? coletadosSemana : null,
      disparados: temConversas ? disparadosSemana : null,
      disponivel: temConversas
    },
    alinhamentos: conversas.filter(function (c) { return c.agendado; }).map(function (c) {
      return {
        hora: c.ultima_hora || horaLocal(c.atualizado_em),
        lead: c.nome,
        tipo: 'Agendamento registrado',
        status: 'agen'
      };
    }),
    alinhamentos_disponivel: conversas.some(function (c) { return c.agendado; }),
    tarefas: null,
    tarefas_disponivel: false,
    alertas: alertas.map(function (a) {
      return [a.tipo, a.titulo, a.detalhe, horaLocal(a.ts)];
    }),
    totais: {
      conversas: conversas.length,
      mensagens: mensagens.length
    }
  };
}

module.exports = { montarMetricas, horaLocal, inicioDoDia };
