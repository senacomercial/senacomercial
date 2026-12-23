// Jarvis SENA — Fase 3 (proposta, NÃO publicada): painéis por aba.
//   POST /api/jarvis/painel/<aba>?aba=...  (ou POST /api/jarvis/painel?aba=<aba>)
//        Bearer = chave de escrita DO BOT DONO da aba:
//          JARVIS_PAINEL_KEY_MAVIS         -> comando, comercial, relatorios
//          JARVIS_PAINEL_KEY_ORQUESTRADOR  -> cofre
//          JARVIS_PAINEL_KEY_FINANCEIRO    -> financeiro
//        body = bloco da aba (mesmo contrato de app/jarvis/paineis.py) ou {"<aba>": {...}}
//   GET  /api/jarvis/paineis               Bearer = JARVIS_READ_KEY (ou JARVIS_WRITE_KEY)
//        -> {ok, agora, paineis: {<aba>: {aba, publicado_por, atualizado_em, bloco}}}
// Armazenamento: mesmo Blob privado do canal, um arquivo por aba em paineis/<aba>.json.
// Cada bot só sobrescreve a própria aba: um bot não apaga o painel de outro (o POST /status
// atual substitui o status inteiro, por isso não serve para vários publicadores).
// JARVIS_PAINEIS_ATIVO=0 desliga as rotas novas (404) sem mexer em respostas/status.
// Chaves só em variáveis de ambiente. Nada do corpo vai para log.

const crypto = require('crypto');
const { put, get } = require('@vercel/blob');

const ABAS = ['comando', 'comercial', 'relatorios', 'cofre', 'financeiro'];
const DONO = {
  comando: 'mavis', comercial: 'mavis', relatorios: 'mavis',
  cofre: 'orquestrador', financeiro: 'financeiro'
};
const ENV_CHAVE = {
  mavis: 'JARVIS_PAINEL_KEY_MAVIS',
  orquestrador: 'JARVIS_PAINEL_KEY_ORQUESTRADOR',
  financeiro: 'JARVIS_PAINEL_KEY_FINANCEIRO'
};
const MAX_PAINEL = 200000;
const MAX_PROFUNDIDADE = 8;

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

// Campos com cara de segredo nunca são aceitos num painel.
const CHAVE_PROIBIDA = /(senha|password|secret|token|api[_-]?key|chave|authorization|bearer)/i;
function temSegredo(v) {
  if (Array.isArray(v)) return v.some(temSegredo);
  if (v && typeof v === 'object') {
    return Object.keys(v).some(function (k) { return CHAVE_PROIBIDA.test(k) || temSegredo(v[k]); });
  }
  return false;
}

function caminho(aba) { return 'paineis/' + aba + '.json'; }

async function lerPainel(aba) {
  try {
    const r = await get(caminho(aba), { access: 'private', useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) return null;
    const text = await new Response(r.stream).text();
    const obj = JSON.parse(text);
    return obj && typeof obj === 'object' ? obj : null;
  } catch (e) { return null; }
}

function ativo() { return String(process.env.JARVIS_PAINEIS_ATIVO || '1') !== '0'; }

function abaDoPedido(req) {
  const q = (req.query && req.query.aba) || '';
  let aba = Array.isArray(q) ? q[q.length - 1] : q;
  if (!aba) {
    const u = new URL(req.url, 'http://x');
    aba = u.searchParams.get('aba') || '';
    if (!aba) {
      const m = /\/api\/jarvis\/painel\/([a-z_-]+)\/?$/i.exec(u.pathname);
      aba = m ? m[1] : '';
    }
  }
  return String(aba || '').toLowerCase();
}

async function postPainel(req, res) {
  if (!ativo()) return send(res, 404, { ok: false, erro: 'paineis desligados' });
  if ((req.method || 'GET') !== 'POST') return send(res, 405, { ok: false, erro: 'use POST' });
  const aba = abaDoPedido(req);
  if (ABAS.indexOf(aba) < 0) return send(res, 404, { ok: false, erro: 'aba inexistente' });
  const dono = DONO[aba];
  const chaveDono = process.env[ENV_CHAVE[dono]] || '';
  if (!process.env.BLOB_READ_WRITE_TOKEN) return send(res, 503, { ok: false, erro: 'canal nao configurado' });
  if (!chaveDono) return send(res, 503, { ok: false, erro: 'publicacao desta aba nao configurada' });
  const token = bearer(req);
  if (!keyOk(token, chaveDono)) {
    // chave de outro bot, chave de leitura ou nenhuma: recusa sem dizer qual
    return send(res, 401, { ok: false, erro: 'nao autorizado' });
  }
  let body = await readBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return send(res, 400, { ok: false, erro: 'envie o bloco JSON da aba' });
  }
  if (body[aba] && typeof body[aba] === 'object' && !Array.isArray(body[aba]) && Object.keys(body).length === 1) {
    body = body[aba];
  }
  if (profundidade(body) > MAX_PROFUNDIDADE) return send(res, 400, { ok: false, erro: 'JSON aninhado demais' });
  if (temSegredo(body)) return send(res, 400, { ok: false, erro: 'painel nao pode conter campos de chave/senha/token' });
  const agora = Date.now();
  const registro = { aba: aba, publicado_por: dono, atualizado_em: agora, bloco: Object.assign({}, body, { atualizado_em: agora }) };
  const text = JSON.stringify(registro);
  if (text.length > MAX_PAINEL) return send(res, 413, { ok: false, erro: 'painel grande demais' });
  await put(caminho(aba), text, { access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true });
  return send(res, 200, { ok: true, aba: aba, atualizado_em: agora });
}

async function getPaineis(req, res) {
  if (!ativo()) return send(res, 404, { ok: false, erro: 'paineis desligados' });
  if ((req.method || 'GET') !== 'GET') return send(res, 405, { ok: false, erro: 'use GET' });
  const readKey = process.env.JARVIS_READ_KEY || '';
  const writeKey = process.env.JARVIS_WRITE_KEY || '';
  if (!readKey || !process.env.BLOB_READ_WRITE_TOKEN) return send(res, 503, { ok: false, erro: 'canal nao configurado' });
  const token = bearer(req);
  if (!keyOk(token, readKey) && !keyOk(token, writeKey)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
  const paineis = {};
  for (const aba of ABAS) {
    const p = await lerPainel(aba);
    if (p && p.bloco && typeof p.bloco === 'object') paineis[aba] = p;
  }
  return send(res, 200, { ok: true, agora: Date.now(), paineis: paineis });
}

module.exports = { ABAS, DONO, postPainel, getPaineis, send };
