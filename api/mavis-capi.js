// Receives MaVIS VSL page events and forwards them to the Meta Conversions API.
// Pixel: "MaVIS - VSL". The access token stays in META_CAPI_TOKEN_MAVIS. If that
// env var is unset this responds 204 and calls nothing. Nothing is logged.

const crypto = require('crypto');

const PIXEL_ID = '2541367806390138';
const GRAPH_URL = 'https://graph.facebook.com/v21.0/' + PIXEL_ID + '/events';
const ALLOWED = { PageView: 1, ViewContent: 1, VSL_Pitch: 1, Lead: 1 };

function header(req, name) {
  const value = req.headers && req.headers[name];
  if (Array.isArray(value)) return value[0] || '';
  return value || '';
}

function hostOf(value) {
  try { return new URL(value).host.toLowerCase(); } catch (e) { return ''; }
}

function hostList(req) {
  const found = [];
  [header(req, 'x-forwarded-host'), header(req, 'host')].forEach(function (raw) {
    String(raw).split(',').forEach(function (part) {
      const host = part.trim().toLowerCase();
      if (host && found.indexOf(host) === -1) found.push(host);
    });
  });
  return found;
}

function sameOrigin(req) {
  const origin = header(req, 'origin');
  const from = origin && origin !== 'null' ? hostOf(origin) : hostOf(header(req, 'referer'));
  return Boolean(from) && hostList(req).indexOf(from) !== -1;
}

function readJson(req) {
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { return null; }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  return body;
}

function cookies(req) {
  const out = {};
  String(header(req, 'cookie')).split(';').forEach(function (part) {
    const i = part.indexOf('=');
    if (i === -1) return;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (!key) return;
    try { out[key] = decodeURIComponent(value); } catch (e) { out[key] = value; }
  });
  return out;
}

function metaId(value) {
  if (typeof value !== 'string') return '';
  const t = value.trim();
  if (!t || t.length > 250 || t.indexOf('fb.') !== 0 || /[\s;,]/.test(t)) return '';
  return t;
}

function fbclidOf(url) {
  try {
    const id = new URL(url).searchParams.get('fbclid') || '';
    return /^[A-Za-z0-9._~-]{1,256}$/.test(id) ? id : '';
  } catch (e) { return ''; }
}

function clientIp(req) {
  const raw = String(header(req, 'x-forwarded-for')).split(',')[0].trim();
  return raw && raw.length <= 64 && /^[0-9a-fA-F:.]+$/.test(raw) ? raw : '';
}

function send(res, status) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).end();
}

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function normPhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.indexOf('55') === 0) return d;
  if (d.length === 10 || d.length === 11) return '55' + d;
  return '';
}

function normFirstName(raw) {
  const first = String(raw || '').trim().toLowerCase().split(/\s+/)[0] || '';
  return first.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '').slice(0, 60);
}

async function handler(req, res) {
  const token = typeof process.env.META_CAPI_TOKEN_MAVIS === 'string' ? process.env.META_CAPI_TOKEN_MAVIS.trim() : '';
  if (!token) { send(res, 204); return; }
  if (req.method !== 'POST') { send(res, 405); return; }
  if (!sameOrigin(req)) { send(res, 403); return; }

  const body = readJson(req);
  if (!body || !ALLOWED[body.event_name]) { send(res, 400); return; }
  if (typeof body.event_id !== 'string' || !/^[A-Za-z0-9_:.-]{8,100}$/.test(body.event_id)) { send(res, 400); return; }

  let sourceUrl;
  try { sourceUrl = new URL(typeof body.event_source_url === 'string' ? body.event_source_url : ''); } catch (e) { send(res, 400); return; }
  if (sourceUrl.protocol !== 'https:' || hostList(req).indexOf(sourceUrl.host.toLowerCase()) === -1) { send(res, 400); return; }

  const jar = cookies(req);
  const user = {};
  const fbp = metaId(jar._fbp);
  const fbclid = fbclidOf(sourceUrl.toString());
  const fbc = metaId(jar._fbc) || (fbclid ? 'fb.1.' + Date.now() + '.' + fbclid : '');
  const ip = clientIp(req);
  const ua = String(header(req, 'user-agent') || '').trim().slice(0, 512);
  if (fbp) user.fbp = fbp;
  if (fbc) user.fbc = fbc;
  if (ip) user.client_ip_address = ip;
  if (ua) user.client_user_agent = ua;
  if (body.event_name === 'Lead' && body.user_fields && typeof body.user_fields === 'object' && !Array.isArray(body.user_fields)) {
    const ph = normPhone(body.user_fields.ph);
    const fn = normFirstName(body.user_fields.fn);
    if (ph) user.ph = sha256(ph);
    if (fn) user.fn = sha256(fn);
  }

  const event = {
    event_name: body.event_name,
    event_time: Math.floor(Date.now() / 1000),
    event_id: body.event_id,
    event_source_url: sourceUrl.toString(),
    action_source: 'website',
    user_data: user
  };
  if (body.custom_data && typeof body.custom_data.content_name === 'string') {
    const name = body.custom_data.content_name.trim();
    if (name && name.length <= 120) event.custom_data = { content_name: name };
  }

  const payload = { data: [event], access_token: token };
  const testCode = typeof process.env.META_TEST_EVENT_CODE_MAVIS === 'string' ? process.env.META_TEST_EVENT_CODE_MAVIS.trim() : '';
  if (/^[A-Za-z0-9_-]{1,32}$/.test(testCode)) payload.test_event_code = testCode;

  try {
    const graph = await fetch(GRAPH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    await graph.arrayBuffer().catch(function () {});
    send(res, graph.ok ? 204 : 502);
  } catch (e) {
    send(res, 502);
  }
}

module.exports = handler;
