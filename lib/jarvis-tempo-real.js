// Jarvis SENA — passagem de dados em tempo real dos bots para a Galisteu.
// Recurso desligado por padrão: só responde se JARVIS_TEMPO_REAL_ATIVO=1.
//   POST /api/jarvis/eventos   Bearer = chave de escrita DO BOT
//        body {bot, lote_id?, eventos:[{evento_id, tipo, dados, ts?}]}
//   GET  /api/jarvis/eventos?desde=<seq>   Bearer = JARVIS_READ_KEY
//   GET  /api/jarvis/bots                  Bearer = JARVIS_READ_KEY
//   GET  /api/jarvis/fluxo                 Bearer = JARVIS_READ_KEY  (SSE)
//        Last-Event-ID ou ?desde=<seq> recupera eventos perdidos.
// A chave de leitura não escreve. A chave de escrita do bot não lê.
// JARVIS_WRITE_KEY do canal antigo não publica nem lê este recurso.
// Neon é a fonte da verdade entre instâncias da Vercel (sem memória compartilhada).
// Chaves só em variáveis de ambiente e no header Authorization. Nada do corpo vai para log.

const crypto = require('crypto');
const db = require('./jarvis-db');
const { logFalhaJarvis } = require('./jarvis-log');

const BOTS = {
  'sdr-sena-v4': 'JARVIS_BOT_KEY_SDR_SENA_V4',
  mavis: 'JARVIS_BOT_KEY_MAVIS',
  orquestrador: 'JARVIS_BOT_KEY_ORQUESTRADOR',
  financeiro: 'JARVIS_BOT_KEY_FINANCEIRO'
};

const TIPOS = ['snapshot', 'metrica', 'status', 'funil'];
const MAX_LOTE = 50;
const MAX_EVENTO = 20000;
const MAX_PROFUNDIDADE = 6;
const RETENCAO_MS = 48 * 3600 * 1000;
const LIMITE_LISTA = 50;

const CHAVE_PROIBIDA = /(senha|password|secret|token|api[_-]?key|chave|authorization|bearer)/i;
const CHAVE_PESSOAL = /^(nome|name|telefone|phone|celular|whatsapp|email|e-mail|cpf|rg|endereco|contato|lead_nome|mensagem|conversa|texto_lead)$/i;
const CHAVE_BANCARIA = /^(conta|agencia|iban|pix|chave_pix|cartao|cvv|banco|agencia_bancaria|conta_corrente|conta_poupanca)$/i;

function ativo() {
  return String(process.env.JARVIS_TEMPO_REAL_ATIVO || '') === '1';
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

function bearer(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  return m ? m[1].trim() : '';
}

function keyOk(given, expected) {
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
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
    try { return JSON.parse(body || 'null'); } catch (e) { return null; }
  }
  return body && typeof body === 'object' ? body : null;
}

function profundidade(v, d) {
  d = d || 0;
  if (d > MAX_PROFUNDIDADE) return d;
  if (Array.isArray(v)) return v.reduce(function (m, x) { return Math.max(m, profundidade(x, d + 1)); }, d);
  if (v && typeof v === 'object') {
    return Object.keys(v).reduce(function (m, k) { return Math.max(m, profundidade(v[k], d + 1)); }, d);
  }
  return d;
}

function chaveProibida(k) {
  return CHAVE_PROIBIDA.test(k) || CHAVE_PESSOAL.test(k) || CHAVE_BANCARIA.test(k);
}

function temCampoProibido(v) {
  if (Array.isArray(v)) return v.some(temCampoProibido);
  if (v && typeof v === 'object') {
    return Object.keys(v).some(function (k) { return chaveProibida(k) || temCampoProibido(v[k]); });
  }
  return false;
}

function botPorToken(token) {
  if (!token) return '';
  const achados = [];
  for (const bot of Object.keys(BOTS)) {
    const chave = process.env[BOTS[bot]] || '';
    if (chave && keyOk(token, chave)) achados.push(bot);
  }
  if (achados.length !== 1) return '';
  return achados[0];
}

function leituraOk(token) {
  const readKey = process.env.JARVIS_READ_KEY || '';
  return Boolean(readKey) && keyOk(token, readKey);
}

function numeroFinito(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function validarSnapshotSdr(dados) {
  const obrigatorios = ['leads_coletados', 'fila_disparo', 'disparados', 'agendados_dia', 'status'];
  for (const campo of obrigatorios) {
    if (!(campo in dados)) return 'snapshot do SDR exige ' + campo;
  }
  for (const campo of ['leads_coletados', 'fila_disparo', 'disparados', 'agendados_dia']) {
    if (!numeroFinito(dados[campo]) || dados[campo] < 0) return campo + ' deve ser numero >= 0';
  }
  if (typeof dados.status !== 'string' || !dados.status.trim()) return 'status invalido';
  if (!dados.funil || typeof dados.funil !== 'object' || Array.isArray(dados.funil)) {
    return 'funil deve ser objeto de contagens';
  }
  for (const k of Object.keys(dados.funil)) {
    if (!numeroFinito(dados.funil[k]) || dados.funil[k] < 0) return 'funil.' + k + ' deve ser numero >= 0';
  }
  return '';
}

function validarEvento(bot, bruto) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return { erro: 'evento invalido' };
  const eventoId = String(bruto.evento_id || '').trim();
  if (!/^[A-Za-z0-9_.:-]{8,80}$/.test(eventoId)) return { erro: 'evento_id invalido' };
  const tipo = String(bruto.tipo || '').toLowerCase();
  if (TIPOS.indexOf(tipo) < 0) return { erro: 'tipo invalido' };
  const dados = bruto.dados;
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return { erro: 'dados deve ser objeto' };
  if (profundidade(dados) > MAX_PROFUNDIDADE) return { erro: 'JSON aninhado demais' };
  if (temCampoProibido(dados)) return { erro: 'evento nao pode conter chave, dado pessoal de lead ou dado bancario' };
  const text = JSON.stringify(dados);
  if (text.length > MAX_EVENTO) return { erro: 'evento grande demais', code: 413 };
  if (bot === 'sdr-sena-v4' && tipo === 'snapshot') {
    const falha = validarSnapshotSdr(dados);
    if (falha) return { erro: falha };
  }
  if (bot === 'financeiro') {
    const blob = JSON.stringify(dados).toLowerCase();
    if (/(agencia|iban|pix|cartao|conta corrente|conta poupanca)/i.test(blob)) {
      return { erro: 'financeiro aceita so dados da empresa, sem dados bancarios' };
    }
  }
  let ts = Number(bruto.ts);
  if (!Number.isFinite(ts) || ts <= 0) ts = Date.now();
  return {
    evento: {
      evento_id: eventoId,
      bot_id: bot,
      tipo: tipo,
      dados: dados,
      ts: ts
    }
  };
}

function desdeDoPedido(req) {
  const headers = req.headers || {};
  const last = headers['last-event-id'] || headers['Last-Event-ID'] || '';
  if (last !== undefined && String(last).trim() !== '') {
    const n = Number(String(last).trim());
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const q = (req.query && req.query.desde) || '';
  if (q !== undefined && String(q) !== '') {
    const n = Number(Array.isArray(q) ? q[q.length - 1] : q);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  try {
    const u = new URL(req.url, 'http://x');
    const n = Number(u.searchParams.get('desde') || '');
    if (Number.isFinite(n) && n >= 0) return n;
  } catch (e) {}
  return 0;
}

function pollMs() {
  const n = Number(process.env.JARVIS_TEMPO_REAL_POLL_MS || 2000);
  if (!Number.isFinite(n)) return 2000;
  return Math.min(Math.max(n, 1000), 10000);
}

function streamMs() {
  const n = Number(process.env.JARVIS_TEMPO_REAL_STREAM_MS || 240000);
  if (!Number.isFinite(n)) return 240000;
  return Math.min(Math.max(n, 50), 270000);
}

function dormir(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function limparAntigos(agora) {
  try {
    await db.limparEventosAntigos(agora - RETENCAO_MS);
  } catch (e) {
    logFalhaJarvis('limpeza eventos', e);
  }
}

async function postEventos(req, res) {
  if ((req.method || 'GET') !== 'POST') return send(res, 405, { ok: false, erro: 'use POST' });
  if (!db.armazenamentoConfigurado()) return send(res, 503, { ok: false, erro: 'canal nao configurado' });
  const token = bearer(req);
  const bot = botPorToken(token);
  if (!bot) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  const body = await readBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return send(res, 400, { ok: false, erro: 'envie JSON {bot, eventos:[...]}' });
  }
  if (body.bot && String(body.bot) !== bot) {
    return send(res, 401, { ok: false, erro: 'nao autorizado' });
  }
  const lista = Array.isArray(body.eventos) ? body.eventos : (body.evento_id ? [body] : null);
  if (!lista || !lista.length) return send(res, 400, { ok: false, erro: 'envie eventos em lote' });
  if (lista.length > MAX_LOTE) return send(res, 413, { ok: false, erro: 'lote grande demais' });

  const preparados = [];
  const recusados = [];
  for (const bruto of lista) {
    const v = validarEvento(bot, bruto);
    if (v.erro) {
      const eventoId = bruto && typeof bruto === 'object' ? String(bruto.evento_id || '').slice(0, 80) : '';
      recusados.push({ evento_id: eventoId, erro: v.erro });
      continue;
    }
    preparados.push(v.evento);
  }
  if (!preparados.length) {
    return send(res, 400, { ok: false, erro: recusados[0] ? recusados[0].erro : 'nenhum evento valido', recusados: recusados });
  }

  await db.ensureSchemaTempoReal();
  const gravados = [];
  let duplicados = 0;
  let ultimoSnapshot = null;
  for (const item of preparados) {
    const r = await db.inserirEvento(item);
    if (!r.evento) return send(res, 500, { ok: false, erro: 'falha interna' });
    if (r.duplicado) duplicados += 1;
    gravados.push({
      evento_id: r.evento.evento_id,
      seq: r.evento.seq,
      duplicado: r.duplicado
    });
    if (item.tipo === 'snapshot') ultimoSnapshot = r.evento;
  }
  if (ultimoSnapshot) {
    await db.salvarEstadoBot(bot, ultimoSnapshot.dados, ultimoSnapshot.ts, ultimoSnapshot.seq);
  }
  if (recusados.length) {
    logFalhaJarvis('eventos recusados', { message: recusados.map(function (r) { return r.evento_id + ':' + r.erro; }).join(',') });
  }
  if (Math.random() < 0.05) await limparAntigos(Date.now());
  return send(res, 200, {
    ok: true,
    bot: bot,
    lote_id: body.lote_id ? String(body.lote_id).slice(0, 80) : null,
    gravados: gravados.length,
    duplicados: duplicados,
    recusados: recusados,
    eventos: gravados
  });
}

async function getEventos(req, res) {
  if ((req.method || 'GET') !== 'GET') return send(res, 405, { ok: false, erro: 'use GET' });
  if (!db.armazenamentoConfigurado() || !(process.env.JARVIS_READ_KEY || '')) {
    return send(res, 503, { ok: false, erro: 'canal nao configurado' });
  }
  if (!leituraOk(bearer(req))) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  const desde = desdeDoPedido(req);
  const eventos = await db.listarEventosDesde(desde, LIMITE_LISTA);
  const ultimo = await db.ultimoSeqEventos();
  const menor = await db.menorSeqEventos();
  return send(res, 200, {
    ok: true,
    agora: Date.now(),
    desde: desde,
    ultimo_seq: ultimo,
    menor_seq: menor,
    eventos: eventos
  });
}

async function getBots(req, res) {
  if ((req.method || 'GET') !== 'GET') return send(res, 405, { ok: false, erro: 'use GET' });
  if (!db.armazenamentoConfigurado() || !(process.env.JARVIS_READ_KEY || '')) {
    return send(res, 503, { ok: false, erro: 'canal nao configurado' });
  }
  if (!leituraOk(bearer(req))) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  // cursor_seq é lido ANTES dos snapshots. Evento gravado no meio entra no SSE.
  const cursor = await db.marcaEventos();
  const bots = await db.listarEstadosBots();
  const ultimo = await db.marcaEventos();
  return send(res, 200, {
    ok: true,
    agora: Date.now(),
    cursor_seq: cursor,
    ultimo_seq: ultimo,
    bots: bots
  });
}

function escreverSse(res, campos) {
  if (campos.id != null) res.write('id: ' + String(campos.id) + '\n');
  if (campos.event) res.write('event: ' + campos.event + '\n');
  if (campos.data != null) res.write('data: ' + (typeof campos.data === 'string' ? campos.data : JSON.stringify(campos.data)) + '\n');
  res.write('\n');
}

async function getFluxo(req, res) {
  if ((req.method || 'GET') !== 'GET') return send(res, 405, { ok: false, erro: 'use GET' });
  if (!db.armazenamentoConfigurado() || !(process.env.JARVIS_READ_KEY || '')) {
    return send(res, 503, { ok: false, erro: 'canal nao configurado' });
  }
  if (!leituraOk(bearer(req))) return send(res, 401, { ok: false, erro: 'nao autorizado' });

  let desde = desdeDoPedido(req);
  const menor = await db.menorSeqEventos();
  const ultimoInicio = await db.ultimoSeqEventos();
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  res.write('retry: 3000\n\n');
  escreverSse(res, {
    event: 'ola',
    data: { ok: true, desde: desde, ultimo_seq: ultimoInicio, menor_seq: menor, agora: Date.now() }
  });
  if (desde > 0 && menor > 0 && desde < menor - 1) {
    escreverSse(res, {
      event: 'resync',
      data: { motivo: 'eventos expirados', menor_seq: menor, ultimo_seq: ultimoInicio }
    });
  }

  const inicio = Date.now();
  const limite = streamMs();
  const intervalo = pollMs();
  let ultimoPing = Date.now();
  let fechado = false;
  function marcarFechado() { fechado = true; }
  if (typeof req.on === 'function') {
    req.on('close', marcarFechado);
    req.on('aborted', marcarFechado);
  }

  while (!fechado && Date.now() - inicio < limite) {
    const marca = await db.marcaEventos();
    let eventos = [];
    if (marca > desde) {
      eventos = await db.listarEventosDesde(desde, LIMITE_LISTA);
      if (!eventos.length) desde = marca;
    }
    for (const ev of eventos) {
      escreverSse(res, { id: ev.seq, event: ev.tipo, data: ev });
      desde = ev.seq;
    }
    if (Date.now() - ultimoPing >= 15000) {
      res.write(': ping\n\n');
      ultimoPing = Date.now();
    }
    if (eventos.length >= LIMITE_LISTA) continue;
    const restante = limite - (Date.now() - inicio);
    if (restante <= 0) break;
    await dormir(Math.min(intervalo, restante));
  }

  if (!fechado) {
    escreverSse(res, {
      event: 'reconectar',
      data: { motivo: 'duracao', ultimo_seq: desde, retry_ms: 3000 }
    });
    res.end();
  }
}

async function handle(req, res, acao) {
  if (!ativo()) return send(res, 404, { ok: false, erro: 'rota inexistente' });
  if (acao === 'eventos' && (req.method || 'GET') === 'POST') return postEventos(req, res);
  if (acao === 'eventos' && (req.method || 'GET') === 'GET') return getEventos(req, res);
  if (acao === 'bots') return getBots(req, res);
  if (acao === 'fluxo') return getFluxo(req, res);
  return send(res, 404, { ok: false, erro: 'rota inexistente' });
}

module.exports = {
  BOTS,
  ativo,
  handle,
  postEventos,
  getEventos,
  getBots,
  getFluxo
};
