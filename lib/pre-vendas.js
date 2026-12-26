// Ponte WhatsApp da página Comercial › Pré-vendas (Galisteu SENA).
// Rotas autenticadas em /api/jarvis/pre-vendas/*.
// Integração desligada por padrão. A chave da Evolution nunca sai daqui.

const cfg = require('./pre-vendas-config');
const auth = require('./pre-vendas-auth');
const { store, armazenamentoConfigurado } = require('./pre-vendas-store');
const evo = require('./pre-vendas-evolution');
const { processarWebhook } = require('./pre-vendas-webhook');
const { montarMetricas, horaLocal } = require('./pre-vendas-metricas');
const { telefoneResolvido } = require('./pre-vendas-identidade');
const { logFalhaJarvis } = require('./jarvis-log');

const MAX_TEXTO = 4000;
const ENVIO_IA_TTL_MS = 30000;
const ENVIO_HU_TTL_MS = 30000;

function falhaAmbiguo(e) {
  if (!e) return true;
  if (e.ambiguo) return true;
  const code = String(e.code || '');
  if (code === 'EVOLUTION_OFF' || code === 'EVOLUTION_MOCK') return false;
  if (code === 'EVOLUTION_HTTP') {
    const st = Number(e.status) || 0;
    return st >= 500 || st === 0;
  }
  return true;
}

function chaveIdempotencia(prefixo, botId, conversaId, chave) {
  return [prefixo, botId, conversaId || '-', chave].join(':');
}

function esperar(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  let body = req.body;
  if (body === undefined) {
    body = await new Promise(function (resolve) {
      let data = '';
      req.on('data', function (c) { data += c; if (data.length > 1e6) req.destroy(); });
      req.on('end', function () { resolve(data); });
      req.on('error', function () { resolve(''); });
    });
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try { return JSON.parse(body || '{}'); } catch (e) { return null; }
  }
  return body && typeof body === 'object' ? body : null;
}

function partesDaUrl(req) {
  const u = new URL(req.url || '/', 'http://x');
  let path = u.pathname.replace(/\/+$/, '') || '/';
  const prefix = '/api/jarvis/pre-vendas';
  if (path.indexOf(prefix) === 0) path = path.slice(prefix.length) || '/';
  const q = req.query || {};
  if (q.rota) {
    const rota = Array.isArray(q.rota) ? q.rota.join('/') : String(q.rota);
    if (rota) path = '/' + rota.replace(/^\/+/, '');
  }
  const segs = path.split('/').filter(Boolean).map(function (s) {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  });
  return { segs: segs, search: u.searchParams };
}

async function integracaoLigada() {
  if (!cfg.ativoPorAmbiente()) return false;
  const st = store();
  const conf = await st.lerConfig();
  return !conf.desligada;
}

function snapshotBot(bot, conversas, metricas) {
  const ativas = conversas.length;
  let status = 'pause';
  let statusTx = 'Em espera';
  if (bot.suspenso) {
    status = 'pause';
    statusTx = 'Suspensa';
  } else if (bot.estado_conexao === 'open' || bot.estado_conexao === 'conectado') {
    status = 'onl';
    statusTx = 'Online';
  } else if (bot.canal === 'whatsapp-web') {
    status = 'run';
    statusTx = 'WhatsApp Web';
  }
  return {
    id: bot.id,
    name: bot.nome,
    short: bot.curto,
    ini: bot.iniciais,
    color: bot.cor,
    status: status,
    statusTx: statusTx,
    suspenso: Boolean(bot.suspenso),
    instancia: bot.instancia,
    canal: bot.canal,
    estado_conexao: bot.estado_conexao,
    conversas_ativas: ativas,
    metricas: metricas
  };
}

function leadDe(conversa, mensagens) {
  return {
    id: conversa.id,
    name: conversa.nome,
    co: conversa.empresa || conversa.telefone || '',
    mode: conversa.controle === 'humano' ? 'hu' : 'ia',
    ag: Boolean(conversa.agendado),
    unread: conversa.nao_lidas || 0,
    time: conversa.ultima_hora || '',
    taken: conversa.assumido_em ? horaLocal(conversa.assumido_em) : undefined,
    telefone: conversa.telefone,
    versao: conversa.versao,
    msgs: (mensagens || []).map(function (m) {
      return { from: m.de, text: m.texto, time: horaLocal(m.ts), status: m.status, id: m.id_externo };
    })
  };
}

async function exigirBot(st, botId, res) {
  const bot = await st.obterBot(botId);
  if (!bot) {
    send(res, 404, { ok: false, erro: 'bot inexistente' });
    return null;
  }
  return bot;
}

async function recusarSeDesligada(res) {
  if (!(await integracaoLigada())) {
    send(res, 404, { ok: false, erro: 'integracao desligada' });
    return true;
  }
  return false;
}

function politicaEnvio(telefone) {
  if (cfg.enviosReaisLiberados()) return { ok: true, modo: 'producao' };
  if (cfg.numeroPermitido(telefone)) return { ok: true, modo: 'teste' };
  return { ok: false, modo: cfg.modo(), erro: 'envio real bloqueado no modo de teste' };
}

async function handleSaude(req, res) {
  const ligada = cfg.ativoPorAmbiente() ? await integracaoLigada() : false;
  return send(res, 200, {
    ok: true,
    ativo: ligada,
    ambiente_ativo: cfg.ativoPorAmbiente(),
    modo: cfg.modo(),
    envios_reais: cfg.enviosReaisLiberados(),
    armazenamento: armazenamentoConfigurado(),
    evolution: cfg.evolutionConfigurado() || cfg.evolutionMock()
  });
}

async function handlePainel(req, res) {
  if (!auth.autenticarLeitura(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  await st.ensureSchema();
  const bots = await st.listarBots();
  const saida = [];
  for (const bot of bots) {
    const conversas = await st.listarConversas(bot.id);
    const leads = [];
    for (const c of conversas) {
      const msgs = await st.listarMensagens(bot.id, c.id);
      leads.push(leadDe(c, msgs));
    }
    const metricas = await montarMetricas(st, bot.id);
    const snap = snapshotBot(bot, conversas, metricas);
    snap.leads = leads;
    saida.push(snap);
  }
  return send(res, 200, {
    ok: true,
    agora: Date.now(),
    modo: cfg.modo(),
    envios_reais: cfg.enviosReaisLiberados(),
    bots: saida
  });
}

async function handleListarBots(req, res) {
  if (!auth.autenticarLeitura(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bots = await st.listarBots();
  return send(res, 200, { ok: true, bots: bots.map(function (b) { return snapshotBot(b, [], null); }) });
}

async function handleCriarBot(req, res) {
  if (!auth.autenticarEscrita(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const body = await readBody(req);
  if (!body || !body.id || !body.nome || !body.instancia) {
    return send(res, 400, { ok: false, erro: 'envie {id, nome, instancia}' });
  }
  if (String(body.id) === 'richard-mix' || body.reativar_richard) {
    return send(res, 403, { ok: false, erro: 'IA SDR Richard Mix permanece suspensa por ordem do SENA' });
  }
  const id = String(body.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  const st = store();
  const bot = await st.criarBot({
    id: id,
    nome: String(body.nome).slice(0, 80),
    curto: String(body.curto || body.nome).slice(0, 40),
    iniciais: String(body.iniciais || 'SD').slice(0, 3),
    cor: String(body.cor || '#FFD400').slice(0, 16),
    instancia: String(body.instancia).slice(0, 80),
    suspenso: false,
    canal: 'evolution',
    nota: String(body.nota || '')
  });
  return send(res, 200, { ok: true, bot: bot });
}

async function handleConversas(req, res, botId) {
  if (!auth.autenticarLeitura(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  const conversas = await st.listarConversas(bot.id);
  return send(res, 200, { ok: true, bot: bot.id, conversas: conversas });
}

async function handleHistorico(req, res, botId, conversaId) {
  if (!auth.autenticarLeitura(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  const conversa = await st.obterConversa(bot.id, conversaId) || await st.obterConversaPorJid(bot.id, conversaId);
  if (!conversa) return send(res, 404, { ok: false, erro: 'conversa inexistente' });
  const mensagens = await st.listarMensagens(bot.id, conversa.id);
  await st.marcarNaoLidas(bot.id, conversa.id, 0);
  return send(res, 200, { ok: true, bot: bot.id, conversa: leadDe(conversa, mensagens) });
}

async function handleMetricas(req, res, botId) {
  if (!auth.autenticarLeitura(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  const metricas = await montarMetricas(st, bot.id);
  return send(res, 200, { ok: true, bot: bot.id, metricas: metricas });
}

async function handleAssumir(req, res, botId, conversaId) {
  if (!auth.autenticarEscrita(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  if (bot.suspenso) return send(res, 403, { ok: false, erro: 'bot suspenso' });
  const conversa = await st.obterConversa(bot.id, conversaId) || await st.obterConversaPorJid(bot.id, conversaId);
  if (!conversa) return send(res, 404, { ok: false, erro: 'conversa inexistente' });
  let r = null;
  for (let i = 0; i < 25; i++) {
    const agora = Date.now();
    r = await st.assumirConversa(bot.id, conversa.id, agora);
    if (r.ok) break;
    if (r.motivo !== 'envio_em_andamento') break;
    await esperar(80);
  }
  if (!r || !r.ok) {
    if (r && r.motivo === 'envio_em_andamento') {
      return send(res, 409, { ok: false, erro: 'envio da IA em andamento; tente de novo' });
    }
    return send(res, 404, { ok: false, erro: 'conversa inexistente' });
  }
  const agora = Date.now();
  if (!r.ja) {
    await st.inserirMensagem({
      bot_id: bot.id,
      conversa_id: conversa.id,
      id_externo: 'sys-assumir-' + conversa.id + '-' + r.conversa.versao,
      de: 'sys',
      texto: 'Você assumiu · IA pausada neste lead',
      ts: agora,
      status: 'sistema',
      origem: 'painel'
    });
  }
  return send(res, 200, { ok: true, conversa: r.conversa, ia_pausada: true });
}

async function handleDevolver(req, res, botId, conversaId) {
  if (!auth.autenticarEscrita(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  if (bot.suspenso) return send(res, 403, { ok: false, erro: 'bot suspenso' });
  const conversa = await st.obterConversa(bot.id, conversaId) || await st.obterConversaPorJid(bot.id, conversaId);
  if (!conversa) return send(res, 404, { ok: false, erro: 'conversa inexistente' });
  const agora = Date.now();
  const r = await st.devolverConversa(bot.id, conversa.id, agora);
  if (!r.ja) {
    await st.inserirMensagem({
      bot_id: bot.id,
      conversa_id: conversa.id,
      id_externo: 'sys-devolver-' + conversa.id + '-' + r.conversa.versao,
      de: 'sys',
      texto: 'Você devolveu a conversa · IA reativada neste lead',
      ts: agora,
      status: 'sistema',
      origem: 'painel'
    });
  }
  return send(res, 200, { ok: true, conversa: r.conversa, ia_pausada: false });
}

async function handleEnviarHumano(req, res, botId, conversaId) {
  if (!auth.autenticarEscrita(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const body = await readBody(req);
  if (!body || typeof body.texto !== 'string' || !body.texto.trim()) {
    return send(res, 400, { ok: false, erro: 'envie JSON {texto, idempotency_key}' });
  }
  const chave = String(body.idempotency_key || body.idempotencyKey || '').trim();
  if (!chave) return send(res, 400, { ok: false, erro: 'idempotency_key obrigatorio' });
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  if (bot.suspenso) return send(res, 403, { ok: false, erro: 'bot suspenso' });
  const conversa = await st.obterConversa(bot.id, conversaId) || await st.obterConversaPorJid(bot.id, conversaId);
  if (!conversa) return send(res, 404, { ok: false, erro: 'conversa inexistente' });
  if (conversa.controle !== 'humano') {
    return send(res, 409, { ok: false, erro: 'assuma a conversa antes de enviar' });
  }
  const telefone = telefoneResolvido(conversa);
  if (!telefone) {
    return send(res, 409, { ok: false, erro: 'telefone nao resolvido; envio bloqueado' });
  }
  const pol = politicaEnvio(telefone);
  if (!pol.ok) return send(res, 403, { ok: false, erro: pol.erro, modo: pol.modo });

  const chaveEscopo = chaveIdempotencia('hu', bot.id, conversa.id, chave);
  const reserva = {
    bot_id: bot.id,
    conversa_id: conversa.id,
    estado: 'reservado',
    ts: Date.now()
  };
  const claim = await st.gravarIdempotencia(chaveEscopo, reserva);
  if (!claim.gravou) {
    const atual = claim.registro || {};
    if (atual.estado === 'enviado') {
      return send(res, 200, Object.assign({ ok: true, duplicado: true }, atual));
    }
    if (atual.estado === 'incerto') {
      return send(res, 409, {
        ok: false,
        erro: 'resultado incerto; nao reenviar automaticamente',
        resultado_incerto: true,
        duplicado: true
      });
    }
    if (atual.estado === 'reservado') {
      const idade = Date.now() - Number(atual.ts || 0);
      if (idade < ENVIO_HU_TTL_MS) {
        return send(res, 409, { ok: false, erro: 'envio ja em andamento', duplicado: true });
      }
      const marcado = await st.reivindicarIdempotencia(chaveEscopo, 'reservado', Object.assign({}, atual, {
        estado: 'incerto',
        ts: Date.now()
      }));
      return send(res, 409, {
        ok: false,
        erro: 'reserva expirada; resultado incerto; nao reenviar automaticamente',
        resultado_incerto: true,
        duplicado: true,
        reivindicou: Boolean(marcado.ok)
      });
    }
    if (atual.estado === 'falhou') {
      const retomada = await st.reivindicarIdempotencia(chaveEscopo, 'falhou', reserva);
      if (!retomada.ok) {
        return send(res, 409, { ok: false, erro: 'envio ja em andamento', duplicado: true });
      }
    } else {
      return send(res, 200, Object.assign({ ok: true, duplicado: true }, atual));
    }
  }

  const texto = body.texto.trim().slice(0, MAX_TEXTO);
  let evoResp = null;
  try {
    evoResp = await evo.enviarTexto(bot.instancia, telefone, texto);
  } catch (e) {
    logFalhaJarvis('pre-vendas envio humano', e);
    if (falhaAmbiguo(e)) {
      await st.atualizarIdempotencia(chaveEscopo, Object.assign({}, reserva, { estado: 'incerto' }));
      return send(res, 502, {
        ok: false,
        erro: 'falha ambigua ao enviar; resultado incerto; nao reenviar automaticamente',
        resultado_incerto: true
      });
    }
    await st.atualizarIdempotencia(chaveEscopo, Object.assign({}, reserva, { estado: 'falhou' }));
    return send(res, 502, { ok: false, erro: 'falha ao enviar pela Evolution' });
  }
  const agora = Date.now();
  const idExt = (evoResp && evoResp.key && evoResp.key.id) || ('local-' + chave);
  await st.inserirMensagem({
    bot_id: bot.id,
    conversa_id: conversa.id,
    id_externo: idExt,
    de: 'hu',
    texto: texto,
    ts: agora,
    status: 'enviada',
    origem: 'painel'
  });
  await st.upsertConversa({
    bot_id: bot.id,
    jid: conversa.jid,
    lid: conversa.lid,
    telefone: telefone,
    ultima_msg: texto,
    ultima_hora: horaLocal(agora),
    atualizado_em: agora
  });
  const registro = {
    bot_id: bot.id,
    conversa_id: conversa.id,
    id_externo: idExt,
    texto: texto,
    ts: agora,
    estado: 'enviado'
  };
  await st.atualizarIdempotencia(chaveEscopo, registro);
  return send(res, 200, { ok: true, duplicado: false, mensagem: registro });
}

async function conversaDaTrava(st, bot, search, body) {
  const conversaId = (body && (body.conversa_id || body.conversa)) || search.get('conversa_id') || search.get('conversa') || '';
  const telefone = (body && body.telefone) || search.get('telefone') || '';
  const jid = (body && body.jid) || search.get('jid') || '';
  if (conversaId) {
    return (await st.obterConversa(bot.id, conversaId)) || (await st.obterConversaPorJid(bot.id, conversaId));
  }
  if (jid) return st.obterConversaPorJid(bot.id, jid);
  if (telefone) {
    const d = cfg.soDigitos(telefone);
    return (await st.obterConversaPorJid(bot.id, d)) || (await st.obterConversaPorJid(bot.id, d + '@s.whatsapp.net'));
  }
  return null;
}

async function handleTrava(req, res, botId, search) {
  if (!auth.autenticarBot(req, botId)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (!(await integracaoLigada())) {
    return send(res, 503, { ok: false, pode_enviar: false, erro: 'integracao desligada', falha_fechado: true });
  }
  const st = store();
  const bot = await st.obterBot(botId);
  if (!bot) return send(res, 404, { ok: false, pode_enviar: false, erro: 'bot inexistente', falha_fechado: true });
  if (bot.suspenso) return send(res, 403, { ok: false, pode_enviar: false, erro: 'bot suspenso', falha_fechado: true });
  const body = req.method === 'POST' ? await readBody(req) : null;
  const conversa = await conversaDaTrava(st, bot, search, body);
  if (conversa && conversa.controle === 'ia') {
    const tel = telefoneResolvido(conversa);
    if (tel && !conversa.lid && await st.existeLidHumanoNaoResolvido(bot.id)) {
      return send(res, 200, {
        ok: true,
        pode_enviar: false,
        controle: 'humano',
        versao: conversa.versao,
        conversa_id: conversa.id,
        motivo: 'lid humano sem telefone; identidade ainda nao vinculada',
        falha_fechado: true
      });
    }
    if (!tel && conversa.lid && await st.existeTelefoneHumanoSemLid(bot.id)) {
      return send(res, 200, {
        ok: true,
        pode_enviar: false,
        controle: 'humano',
        versao: conversa.versao,
        conversa_id: conversa.id,
        motivo: 'telefone humano sem LID; identidade ainda nao vinculada',
        falha_fechado: true
      });
    }
  }
  if (!conversa) {
    const telefonePedido = (body && body.telefone) || search.get('telefone') || '';
    if (telefonePedido && await st.existeLidHumanoNaoResolvido(bot.id)) {
      return send(res, 200, {
        ok: true,
        pode_enviar: false,
        controle: 'desconhecido',
        versao: 0,
        conversa_id: null,
        motivo: 'lid humano sem telefone; nao iniciar conversa nova',
        falha_fechado: true
      });
    }
    // Conversa ainda não existe: a IA pode iniciar, mas o bot deve registrar depois.
    return send(res, 200, {
      ok: true,
      pode_enviar: true,
      controle: 'ia',
      versao: 0,
      conversa_id: null,
      motivo: 'conversa nova'
    });
  }
  const pode = conversa.controle === 'ia';
  return send(res, 200, {
    ok: true,
    pode_enviar: pode,
    controle: conversa.controle,
    versao: conversa.versao,
    conversa_id: conversa.id,
    motivo: pode ? 'ia no controle' : 'humano assumiu esta conversa'
  });
}

async function handleAutorizar(req, res, botId) {
  if (!auth.autenticarBot(req, botId)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (!(await integracaoLigada())) {
    return send(res, 503, { ok: false, autorizado: false, erro: 'integracao desligada', falha_fechado: true });
  }
  const body = await readBody(req);
  if (!body) return send(res, 400, { ok: false, autorizado: false, erro: 'JSON invalido' });
  const chave = String(body.idempotency_key || '').trim();
  if (!chave) return send(res, 400, { ok: false, autorizado: false, erro: 'idempotency_key obrigatorio' });
  const st = store();
  const bot = await st.obterBot(botId);
  if (!bot || bot.suspenso) {
    return send(res, 403, { ok: false, autorizado: false, erro: bot ? 'bot suspenso' : 'bot inexistente', falha_fechado: true });
  }
  const conversa = await conversaDaTrava(st, bot, new URLSearchParams(), body);
  if (!conversa && body.telefone && await st.existeLidHumanoNaoResolvido(bot.id)) {
    return send(res, 409, { ok: false, autorizado: false, erro: 'lid humano sem telefone; nao iniciar conversa nova', falha_fechado: true });
  }
  if (conversa && conversa.controle === 'ia') {
    const tel = telefoneResolvido(conversa);
    if (tel && !conversa.lid && await st.existeLidHumanoNaoResolvido(bot.id)) {
      return send(res, 409, { ok: false, autorizado: false, erro: 'lid humano sem telefone; identidade ainda nao vinculada', falha_fechado: true });
    }
    if (!tel && conversa.lid && await st.existeTelefoneHumanoSemLid(bot.id)) {
      return send(res, 409, { ok: false, autorizado: false, erro: 'telefone humano sem LID; identidade ainda nao vinculada', falha_fechado: true });
    }
  }
  if (conversa && conversa.controle !== 'ia') {
    return send(res, 409, { ok: false, autorizado: false, erro: 'humano no controle', versao: conversa.versao });
  }
  if (conversa && body.versao != null && Number(body.versao) !== Number(conversa.versao)) {
    return send(res, 409, { ok: false, autorizado: false, erro: 'versao desatualizada', versao: conversa.versao });
  }
  const telefone = telefoneResolvido(conversa) || cfg.soDigitos(body.telefone || '');
  const pol = politicaEnvio(telefone);
  if (telefone && !pol.ok) {
    return send(res, 403, { ok: false, autorizado: false, erro: pol.erro, modo: pol.modo });
  }
  if (conversa && !telefoneResolvido(conversa) && !cfg.soDigitos(body.telefone || '')) {
    return send(res, 409, { ok: false, autorizado: false, erro: 'telefone nao resolvido', falha_fechado: true });
  }

  const chaveEscopo = chaveIdempotencia('ia-aut', bot.id, conversa ? conversa.id : (body.telefone || '-'), chave);
  const ja = await st.buscarIdempotencia(chaveEscopo);
  if (ja) {
    const atual = conversa ? await st.obterConversa(bot.id, conversa.id) : null;
    if (atual && atual.controle !== 'ia') {
      return send(res, 409, { ok: false, autorizado: false, erro: 'humano no controle', versao: atual.versao });
    }
    if (atual && atual.envio_ia_ate && Number(atual.envio_ia_ate) > Date.now() && atual.envio_ia_chave === chaveEscopo) {
      return send(res, 200, Object.assign({ ok: true, autorizado: true, duplicado: true }, ja));
    }
    return send(res, 409, { ok: false, autorizado: false, erro: 'reserva expirada ou conversa mudou; consulte a trava de novo' });
  }

  if (conversa) {
    const reserva = await st.reservarEnvioIa(bot.id, conversa.id, chaveEscopo, Date.now() + ENVIO_IA_TTL_MS);
    if (!reserva.ok) {
      return send(res, 409, { ok: false, autorizado: false, erro: reserva.motivo === 'humano' ? 'humano no controle' : 'envio da IA em andamento', versao: reserva.conversa && reserva.conversa.versao });
    }
  }
  const registro = {
    bot_id: bot.id,
    conversa_id: conversa ? conversa.id : null,
    versao: conversa ? conversa.versao : 0,
    autorizado: true,
    estado: 'reservado'
  };
  const claim = await st.gravarIdempotencia(chaveEscopo, registro);
  if (!claim.gravou) {
    return send(res, 200, Object.assign({ ok: true, autorizado: true, duplicado: true }, claim.registro));
  }
  return send(res, 200, {
    ok: true,
    autorizado: true,
    duplicado: false,
    versao: registro.versao,
    conversa_id: registro.conversa_id,
    enviar_imediatamente: true,
    reserva_ttl_ms: ENVIO_IA_TTL_MS,
    aviso: 'Envie imediatamente. Se a reserva de 30s expirar, nao envie e consulte a trava de novo.'
  });
}

async function handleRegistrarBot(req, res, botId) {
  if (!auth.autenticarBot(req, botId)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (!(await integracaoLigada())) {
    return send(res, 503, { ok: false, erro: 'integracao desligada', falha_fechado: true });
  }
  const body = await readBody(req);
  if (!body || typeof body.texto !== 'string' || !body.texto.trim()) {
    return send(res, 400, { ok: false, erro: 'envie {texto, telefone, idempotency_key}' });
  }
  const chave = String(body.idempotency_key || '').trim();
  if (!chave) return send(res, 400, { ok: false, erro: 'idempotency_key obrigatorio' });
  const st = store();
  const bot = await st.obterBot(botId);
  if (!bot) return send(res, 404, { ok: false, erro: 'bot inexistente' });
  if (bot.suspenso) return send(res, 403, { ok: false, erro: 'bot suspenso' });
  const conversaPre = await conversaDaTrava(st, bot, new URLSearchParams(), body);
  const chaveEscopo = chaveIdempotencia('ia-msg', botId, conversaPre ? conversaPre.id : (body.telefone || '-'), chave);
  const existente = await st.buscarIdempotencia(chaveEscopo);
  if (existente) return send(res, 200, Object.assign({ ok: true, duplicado: true }, existente));

  let conversa = await conversaDaTrava(st, bot, new URLSearchParams(), body);
  const telefone = cfg.soDigitos(body.telefone || (conversa && conversa.telefone) || '');
  if (!conversa) {
    if (!telefone) return send(res, 400, { ok: false, erro: 'telefone obrigatorio' });
    conversa = await st.upsertConversa({
      bot_id: bot.id,
      jid: telefone + '@s.whatsapp.net',
      telefone: telefone,
      nome: body.nome || telefone
    });
  }
  if (conversa.controle !== 'ia') {
    return send(res, 409, { ok: false, erro: 'humano no controle; registro recusado', versao: conversa.versao });
  }
  if (body.versao != null && Number(body.versao) !== Number(conversa.versao)) {
    return send(res, 409, { ok: false, erro: 'versao desatualizada; consulte a trava de novo', versao: conversa.versao });
  }
  const agora = Date.now();
  const texto = body.texto.trim().slice(0, MAX_TEXTO);
  const idExt = String(body.id_externo || ('bot-' + chave));
  const grav = await st.inserirMensagem({
    bot_id: bot.id,
    conversa_id: conversa.id,
    id_externo: idExt,
    de: 'ia',
    texto: texto,
    ts: agora,
    status: 'enviada',
    origem: 'bot-whatsapp-web'
  });
  await st.upsertConversa({
    bot_id: bot.id,
    jid: conversa.jid,
    ultima_msg: texto,
    ultima_hora: horaLocal(agora),
    atualizado_em: agora
  });
  const registro = {
    bot_id: bot.id,
    conversa_id: conversa.id,
    id_externo: idExt,
    duplicada_mensagem: grav.duplicada,
    ts: agora
  };
  await st.gravarIdempotencia(chaveEscopo, registro);
  const chaveReserva = chaveIdempotencia('ia-aut', bot.id, conversa.id, String(body.autorizacao_key || chave));
  await st.concluirEnvioIa(bot.id, conversa.id, chaveReserva);
  return send(res, 200, { ok: true, duplicado: Boolean(grav.duplicada), registro: registro });
}

async function handleMarcarFunil(req, res, botId) {
  if (!auth.autenticarBot(req, botId) && !auth.autenticarEscrita(req)) {
    return send(res, 401, { ok: false, erro: 'nao autorizado' });
  }
  if (await recusarSeDesligada(res)) return;
  const body = await readBody(req);
  if (!body) return send(res, 400, { ok: false, erro: 'JSON invalido' });
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  const conversa = await conversaDaTrava(st, bot, new URLSearchParams(), body);
  if (!conversa) return send(res, 404, { ok: false, erro: 'conversa inexistente' });
  const atual = await st.upsertConversa({
    bot_id: bot.id,
    jid: conversa.jid,
    agendado: body.agendado,
    interessado: body.interessado,
    empresa: body.empresa
  });
  if (body.agendado) {
    await st.inserirAlerta({
      bot_id: bot.id,
      tipo: 'new',
      titulo: 'Novo agendamento',
      detalhe: (atual.nome || atual.telefone) + (body.quando ? ' · ' + body.quando : ''),
      ts: Date.now()
    });
  }
  return send(res, 200, { ok: true, conversa: atual });
}

async function handleConexao(req, res, botId) {
  if (!auth.autenticarLeitura(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  if (bot.suspenso) {
    return send(res, 200, { ok: true, bot: bot.id, estado: 'suspenso', evolution: null });
  }
  let remoto = null;
  try {
    remoto = await evo.estadoConexao(bot.instancia);
    const estado = remoto && remoto.instance && remoto.instance.state;
    if (estado) await st.salvarConexao(bot.id, { estado: estado });
  } catch (e) {
    logFalhaJarvis('pre-vendas conexao', e);
  }
  const local = await st.lerConexao(bot.id);
  return send(res, 200, {
    ok: true,
    bot: bot.id,
    estado: (remoto && remoto.instance && remoto.instance.state) || (local && local.estado) || bot.estado_conexao,
    atualizado_em: local && local.atualizado_em
  });
}

async function handleQr(req, res, botId) {
  if (!auth.autenticarEscrita(req)) {
    return send(res, 401, { ok: false, erro: 'nao autorizado' });
  }
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  if (bot.suspenso) return send(res, 403, { ok: false, erro: 'bot suspenso; QR recusado' });
  try {
    const qr = await evo.obterQr(bot.instancia);
    await st.salvarConexao(bot.id, {
      estado: 'qr',
      qr_base64: qr && qr.base64,
      qr_code: qr && qr.code
    });
    return send(res, 200, {
      ok: true,
      bot: bot.id,
      pairingCode: qr && qr.pairingCode,
      base64: qr && qr.base64,
      code: qr && qr.code,
      count: qr && qr.count
    });
  } catch (e) {
    logFalhaJarvis('pre-vendas qrcode', e);
    const local = await st.lerConexao(bot.id);
    if (local && local.qr_base64) {
      return send(res, 200, { ok: true, bot: bot.id, base64: local.qr_base64, code: local.qr_code, origem: 'cache' });
    }
    return send(res, 502, { ok: false, erro: 'nao foi possivel obter o QR Code' });
  }
}

async function handleWebhook(req, res) {
  const body = await readBody(req);
  if (!body) return send(res, 400, { ok: false, erro: 'JSON invalido' });
  if (!auth.autenticarWebhook(req, body)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (!(await integracaoLigada())) return send(res, 404, { ok: false, erro: 'integracao desligada' });
  const st = store();
  await st.ensureSchema();
  const r = await processarWebhook(st, body);
  return send(res, 200, r);
}

async function handleDesligar(req, res) {
  if (!auth.autenticarEscrita(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (!armazenamentoConfigurado()) return send(res, 503, { ok: false, erro: 'canal nao configurado' });
  const st = store();
  await st.ensureSchema();
  await st.salvarConfig({ desligada: true });
  return send(res, 200, { ok: true, ativo: false, desligada: true });
}

async function handleLigar(req, res) {
  if (!auth.autenticarEscrita(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (!cfg.ativoPorAmbiente()) {
    return send(res, 409, { ok: false, erro: 'defina JARVIS_PREVENDAS_ATIVO=1 antes de religar' });
  }
  const st = store();
  await st.ensureSchema();
  await st.salvarConfig({ desligada: false });
  return send(res, 200, { ok: true, ativo: true, desligada: false });
}

async function handlePendenciasIdentidade(req, res, botId) {
  if (!auth.autenticarEscrita(req) && !auth.autenticarLeitura(req)) {
    return send(res, 401, { ok: false, erro: 'nao autorizado' });
  }
  if (await recusarSeDesligada(res)) return;
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  const pendencias = await st.listarPendenciasIdentidade(bot.id);
  return send(res, 200, { ok: true, bot: bot.id, pendencias: pendencias });
}

async function handleVincularIdentidade(req, res, botId) {
  if (!auth.autenticarEscrita(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  if (await recusarSeDesligada(res)) return;
  const body = await readBody(req);
  const lid = String((body && body.lid) || '').trim();
  const telefone = cfg.soDigitos((body && body.telefone) || '');
  if (!lid || !telefone) return send(res, 400, { ok: false, erro: 'envie {lid, telefone}' });
  const lidJid = lid.indexOf('@') >= 0 ? lid : (lid + '@lid');
  const st = store();
  const bot = await exigirBot(st, botId, res);
  if (!bot) return;
  await st.salvarMapeamento(bot.id, lidJid, telefone);
  const convLid = await st.obterConversaPorJid(bot.id, lidJid);
  const convTel = await st.obterConversaPorJid(bot.id, telefone);
  const humano = (convLid && convLid.controle === 'humano') || (convTel && convTel.controle === 'humano');
  if (convLid) {
    await st.upsertConversa({
      bot_id: bot.id,
      jid: telefone + '@s.whatsapp.net',
      lid: lidJid,
      telefone: telefone
    });
    if (humano) await st.definirControle(bot.id, convLid.id, 'humano', Date.now());
  }
  if (convTel) {
    await st.upsertConversa({
      bot_id: bot.id,
      jid: convTel.jid,
      lid: lidJid,
      telefone: telefone
    });
    if (humano) await st.definirControle(bot.id, convTel.id, 'humano', Date.now());
  }
  const atual = (await st.obterConversaPorJid(bot.id, telefone)) || (await st.obterConversaPorJid(bot.id, lidJid));
  return send(res, 200, { ok: true, bot: bot.id, lid: lidJid, telefone: telefone, conversa: atual });
}

async function handleConfig(req, res) {
  if (!auth.autenticarLeitura(req)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  const ligada = await integracaoLigada();
  return send(res, 200, {
    ok: true,
    ativo: ligada,
    modo: cfg.modo(),
    envios_reais: cfg.enviosReaisLiberados(),
    numeros_teste: cfg.numerosTeste().length,
    aviso: 'O SDR SENA V4 ainda precisa passar a consultar a trava antes de cada envio. Este repositório não altera o bot.'
  });
}

async function despachar(req, res) {
  const method = req.method || 'GET';
  if (method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const { segs, search } = partesDaUrl(req);

  if (segs.length === 0 && method === 'GET') return handlePainel(req, res);
  if (segs[0] === 'saude' && method === 'GET') return handleSaude(req, res);
  if (segs[0] === 'config' && method === 'GET') return handleConfig(req, res);
  if (segs[0] === 'painel' && method === 'GET') return handlePainel(req, res);
  if (segs[0] === 'webhook' && method === 'POST') return handleWebhook(req, res);
  if (segs[0] === 'desligar' && method === 'POST') return handleDesligar(req, res);
  if (segs[0] === 'ligar' && method === 'POST') return handleLigar(req, res);

  if (!armazenamentoConfigurado() && segs[0] !== 'saude') {
    if (segs[0] === 'webhook') {
      // webhook ainda precisa de auth primeiro
    } else if (!auth.autenticarLeitura(req) && !auth.autenticarEscrita(req) && !auth.autenticarAlgumBot(req)) {
      return send(res, 401, { ok: false, erro: 'nao autorizado' });
    } else {
      return send(res, 503, { ok: false, erro: 'canal nao configurado' });
    }
  }

  if (segs[0] === 'bots' && segs.length === 1 && method === 'GET') return handleListarBots(req, res);
  if (segs[0] === 'bots' && segs.length === 1 && method === 'POST') return handleCriarBot(req, res);

  if (segs[0] === 'bots' && segs[1]) {
    const botId = segs[1];
    if (segs.length === 3 && segs[2] === 'conversas' && method === 'GET') return handleConversas(req, res, botId);
    if (segs.length === 3 && segs[2] === 'metricas' && method === 'GET') return handleMetricas(req, res, botId);
    if (segs.length === 3 && segs[2] === 'conexao' && method === 'GET') return handleConexao(req, res, botId);
    if (segs.length === 3 && segs[2] === 'qrcode' && method === 'GET') return handleQr(req, res, botId);
    if (segs.length === 3 && segs[2] === 'trava' && (method === 'GET' || method === 'POST')) return handleTrava(req, res, botId, search);
    if (segs.length === 4 && segs[2] === 'trava' && segs[3] === 'autorizar' && method === 'POST') return handleAutorizar(req, res, botId);
    if (segs.length === 3 && segs[2] === 'mensagens' && method === 'POST') return handleRegistrarBot(req, res, botId);
    if (segs.length === 3 && segs[2] === 'funil' && method === 'POST') return handleMarcarFunil(req, res, botId);
    if (segs.length === 4 && segs[2] === 'identidade' && segs[3] === 'pendencias' && method === 'GET') return handlePendenciasIdentidade(req, res, botId);
    if (segs.length === 4 && segs[2] === 'identidade' && segs[3] === 'vincular' && method === 'POST') return handleVincularIdentidade(req, res, botId);
    if (segs.length === 4 && segs[2] === 'conversas' && method === 'GET') return handleHistorico(req, res, botId, segs[3]);
    if (segs.length === 5 && segs[2] === 'conversas' && segs[4] === 'assumir' && method === 'POST') return handleAssumir(req, res, botId, segs[3]);
    if (segs.length === 5 && segs[2] === 'conversas' && segs[4] === 'devolver' && method === 'POST') return handleDevolver(req, res, botId, segs[3]);
    if (segs.length === 5 && segs[2] === 'conversas' && segs[4] === 'enviar' && method === 'POST') return handleEnviarHumano(req, res, botId, segs[3]);
  }

  return send(res, 404, { ok: false, erro: 'rota inexistente' });
}

async function handler(req, res) {
  try {
    return await despachar(req, res);
  } catch (e) {
    logFalhaJarvis('pre-vendas', e);
    return send(res, 500, { ok: false, erro: 'falha interna' });
  }
}

module.exports = handler;
module.exports.despachar = despachar;
module.exports.integracaoLigada = integracaoLigada;
module.exports.politicaEnvio = politicaEnvio;
