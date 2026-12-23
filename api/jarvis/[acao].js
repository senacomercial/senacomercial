// Jarvis SENA: canal de resposta entre a rotina MaVIS (Grok Bot) e o HUD no PC.
//   POST /api/jarvis/resposta            (Bearer JARVIS_WRITE_KEY) body {id, texto, card?}
//   GET  /api/jarvis/respostas?desde=ms  (Bearer JARVIS_READ_KEY)
//   POST /api/jarvis/status              (Bearer JARVIS_WRITE_KEY) body = status.json livre
//   GET  /api/jarvis/status              (Bearer JARVIS_READ_KEY)
//   GET  /api/jarvis/saude               (sem chave) -> {ok, armazenamento, chaves}
//   Fase 3 (proposta): GET /api/jarvis/paineis (leitura) e POST /api/jarvis/painel[/<aba>] (chave do bot dono) — ver lib/jarvis-paineis.js
// Armazenamento: Vercel Blob privado "jarvis-respostas" (BLOB_READ_WRITE_TOKEN).
// As chaves ficam somente em variaveis de ambiente. Nada do corpo e registrado em log.

const crypto = require('crypto');
const { put, list, get, del } = require('@vercel/blob');
const paineis = require('../../lib/jarvis-paineis'); // Fase 3 (proposta): painéis por aba

const PREFIX = 'respostas/';
const STATUS_PATH = 'status/status.json';
const MAX_TEXTO = 20000;
const MAX_STATUS = 200000;
const RETENCAO_MS = 7 * 24 * 3600 * 1000;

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
    try { return JSON.parse(body || '{}'); } catch (e) { return null; }
  }
  return body && typeof body === 'object' ? body : null;
}

function safeId(id) {
  return String(id || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80) || crypto.randomBytes(6).toString('hex');
}

function tsFromPath(pathname) {
  const m = /^respostas\/(\d{13})-/.exec(pathname);
  return m ? Number(m[1]) : 0;
}

async function readJsonBlob(pathname) {
  const r = await get(pathname, { access: 'private', useCache: false });
  if (!r || r.statusCode !== 200 || !r.stream) return null;
  const text = await new Response(r.stream).text();
  try { return JSON.parse(text); } catch (e) { return null; }
}

async function limparAntigas(agora) {
  try {
    const { blobs } = await list({ prefix: PREFIX, limit: 1000 });
    const velhas = blobs.filter(function (b) { const t = tsFromPath(b.pathname); return t && agora - t > RETENCAO_MS; });
    if (velhas.length) await del(velhas.map(function (b) { return b.url; }));
  } catch (e) { /* limpeza e opcional */ }
}

async function postResposta(req, res) {
  const body = await readBody(req);
  if (!body || typeof body.texto !== 'string' || !body.texto.trim()) {
    return send(res, 400, { ok: false, erro: 'envie JSON {id, texto, card?}' });
  }
  const agora = Date.now();
  const item = {
    id: safeId(body.id),
    texto: body.texto.slice(0, MAX_TEXTO),
    card: body.card && typeof body.card === 'object' ? body.card : null,
    ts: agora
  };
  const pathname = PREFIX + agora + '-' + item.id + '-' + crypto.randomBytes(3).toString('hex') + '.json';
  await put(pathname, JSON.stringify(item), {
    access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: false
  });
  await limparAntigas(agora);
  return send(res, 200, { ok: true, id: item.id, ts: agora });
}

async function getRespostas(req, res) {
  const url = new URL(req.url, 'http://x');
  const desde = Number(url.searchParams.get('desde') || 0) || 0;
  const { blobs } = await list({ prefix: PREFIX, limit: 1000 });
  const novas = blobs
    .map(function (b) { return { b: b, t: tsFromPath(b.pathname) }; })
    .filter(function (x) { return x.t > desde; })
    .sort(function (a, b) { return a.t - b.t; })
    .slice(0, 25);
  const respostas = [];
  for (const x of novas) {
    const item = await readJsonBlob(x.b.pathname);
    if (item) respostas.push(item);
  }
  return send(res, 200, { ok: true, agora: Date.now(), respostas: respostas });
}

async function postStatus(req, res) {
  const body = await readBody(req);
  if (!body) return send(res, 400, { ok: false, erro: 'JSON invalido' });
  const text = JSON.stringify(Object.assign({}, body, { atualizado_em: Date.now() }));
  if (text.length > MAX_STATUS) return send(res, 413, { ok: false, erro: 'status grande demais' });
  await put(STATUS_PATH, text, { access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true });
  return send(res, 200, { ok: true });
}

async function getStatus(req, res) {
  const item = await readJsonBlob(STATUS_PATH).catch(function () { return null; });
  return send(res, 200, { ok: true, status: item });
}

module.exports = async function handler(req, res) {
  const acao = String((req.query && req.query.acao) || '').toLowerCase();
  const method = req.method || 'GET';
  if (method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const writeKey = process.env.JARVIS_WRITE_KEY || '';
  const readKey = process.env.JARVIS_READ_KEY || '';
  const token = bearer(req);

  try {
    if (acao === 'saude' && method === 'GET') {
      return send(res, 200, { ok: true, armazenamento: Boolean(process.env.BLOB_READ_WRITE_TOKEN), chaves: Boolean(writeKey && readKey) });
    }
    // Fase 3 (proposta): painéis por aba. Não dependem de JARVIS_WRITE_KEY.
    if (acao === 'paineis') return await paineis.getPaineis(req, res);
    if (acao === 'painel') return await paineis.postPainel(req, res); // POST /api/jarvis/painel?aba=<aba>

    if (!writeKey || !readKey || !process.env.BLOB_READ_WRITE_TOKEN) {
      return send(res, 503, { ok: false, erro: 'canal nao configurado' });
    }
    if (acao === 'resposta' && method === 'POST') {
      if (!keyOk(token, writeKey)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await postResposta(req, res);
    }
    if (acao === 'respostas' && method === 'GET') {
      if (!keyOk(token, readKey) && !keyOk(token, writeKey)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await getRespostas(req, res);
    }
    if (acao === 'status' && method === 'POST') {
      if (!keyOk(token, writeKey)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await postStatus(req, res);
    }
    if (acao === 'status' && method === 'GET') {
      if (!keyOk(token, readKey) && !keyOk(token, writeKey)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await getStatus(req, res);
    }
    return send(res, 404, { ok: false, erro: 'rota inexistente' });
  } catch (e) {
    return send(res, 500, { ok: false, erro: 'falha interna' });
  }
};
