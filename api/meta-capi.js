// Receives quiz events and forwards them to the Meta Conversions API.
// The access token stays in META_CAPI_TOKEN. If that env var is unset, this
// responds 204 and does not call Meta. Lead posts go to LEADS_WEBHOOK_URL
// when that env var is set. Nothing here is written to the logs.

const crypto = require('crypto');

const PIXEL_ID = '2339481670178682';
const GRAPH_URL = 'https://graph.facebook.com/v21.0/' + PIXEL_ID + '/events';
const ALLOWED = { PageView: 1, ViewContent: 1, Lead: 1, ClickCheckout: 1 };

function header(req, name) {
  const value = req.headers && req.headers[name];
  if (Array.isArray(value)) return value[0] || '';
  return value || '';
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

function hostOf(value) {
  try {
    return new URL(value).host.toLowerCase();
  } catch (e) {
    return '';
  }
}

function sameOrigin(req) {
  const allowed = hostList(req);
  const origin = header(req, 'origin');
  const from = origin && origin !== 'null' ? hostOf(origin) : hostOf(header(req, 'referer'));
  return Boolean(from) && allowed.indexOf(from) !== -1;
}

function readJson(req) {
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (e) {
      return null;
    }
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
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 250) return '';
  if (trimmed.indexOf('fb.') !== 0) return '';
  if (/[\s;,]/.test(trimmed)) return '';
  return trimmed;
}

function fbclidOf(eventSourceUrl) {
  try {
    const id = new URL(eventSourceUrl).searchParams.get('fbclid') || '';
    if (!/^[A-Za-z0-9._~-]{1,256}$/.test(id)) return '';
    return id;
  } catch (e) {
    return '';
  }
}

function clientIp(req) {
  const raw = String(header(req, 'x-forwarded-for')).split(',')[0].trim();
  if (!raw || raw.length > 64) return '';
  if (!/^[0-9a-fA-F:.]+$/.test(raw)) return '';
  return raw;
}

function customData(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  if (typeof input.value === 'number' && Number.isFinite(input.value)) {
    const cents = Math.round(input.value * 100) / 100;
    if (cents >= 0 && cents <= 100000) out.value = cents;
  }
  if (input.currency === 'BRL') out.currency = 'BRL';
  if (typeof input.content_name === 'string') {
    const name = input.content_name.trim();
    if (name && name.length <= 120) out.content_name = name;
  }
  return out;
}

function send(res, status) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).end();
}

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function normPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.indexOf('55') === 0) return digits;
  if (digits.length === 10 || digits.length === 11) return '55' + digits;
  return '';
}

function normLetters(raw) {
  return String(raw || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '').slice(0, 60);
}

function normFirstName(raw) {
  const first = String(raw || '').trim().toLowerCase().split(/\s+/)[0] || '';
  return normLetters(first);
}

function normEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 80) return '';
  return email;
}

function normState(raw) {
  const uf = String(raw || '').trim().toLowerCase();
  return /^(ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|rs|ro|rr|sc|sp|se|to)$/.test(uf) ? uf : '';
}

function validCpfDigits(d) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  let s = 0;
  for (let i = 0; i < 9; i++) s += Number(d.charAt(i)) * (10 - i);
  let r = (s * 10) % 11;
  if (r === 10) r = 0;
  if (r !== Number(d.charAt(9))) return false;
  s = 0;
  for (let i = 0; i < 10; i++) s += Number(d.charAt(i)) * (11 - i);
  r = (s * 10) % 11;
  if (r === 10) r = 0;
  return r === Number(d.charAt(10));
}

function hashedUser(body) {
  const out = {};
  if (!body || (body.event_name !== 'Lead' && body.event_name !== 'ClickCheckout')) return out;
  const fields = body.user_fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return out;
  const phone = normPhone(fields.ph);
  const name = normFirstName(fields.fn);
  const last = normLetters(fields.ln);
  const email = normEmail(fields.em);
  const state = normState(fields.st);
  if (phone) out.ph = sha256(phone);
  if (name) out.fn = sha256(name);
  if (last) out.ln = sha256(last);
  if (email) out.em = sha256(email);
  if (state) out.st = sha256(state);
  return out;
}

function shortText(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function cleanAnswers(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  ['barreira', 'idade', 'tempo', 'nivel', 'artic', 'local', 'objetivo'].forEach(function (key) {
    const value = shortText(input[key], 40);
    if (value) out[key] = value;
  });
  return out;
}

function cleanUtm(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  Object.keys(input).forEach(function (key) {
    if (!/^utm_[a-z0-9_]{1,24}$/.test(key) && key !== 'fbclid') return;
    const value = shortText(input[key], 120);
    if (value) out[key] = value;
  });
  return out;
}

function leadPayload(body) {
  if (!body || body.event_name !== 'Lead' || !body.lead || typeof body.lead !== 'object' || Array.isArray(body.lead)) return null;
  const phone = normPhone(body.lead.phone);
  if (!phone) return null;
  const lead = {
    name: shortText(body.lead.name, 80).replace(/[<>]/g, ''),
    phone: phone,
    answers: cleanAnswers(body.lead.answers),
    utm: cleanUtm(body.lead.utm),
    timestamp: new Date().toISOString()
  };
  const email = normEmail(body.lead.email);
  if (email) lead.email = email;
  const cpf = String(body.lead.cpf || '').replace(/\D/g, '');
  if (validCpfDigits(cpf)) lead.cpf = cpf;
  const uf = normState(body.lead.uf);
  if (uf) lead.uf = uf.toUpperCase();
  if (body.lead.quiz && typeof body.lead.quiz === 'object' && !Array.isArray(body.lead.quiz)) {
    const quiz = {};
    ['nivel', 'artic', 'local', 'tempo', 'barreira', 'objetivo'].forEach(function (key) {
      const value = shortText(body.lead.quiz[key], 40);
      if (value) quiz[key] = value;
    });
    if (Object.keys(quiz).length) lead.quiz = quiz;
  }
  return lead;
}

function testEventCode() {
  // Preview only. The same env var on production would mark live events as
  // tests, so the browser pixel and this API would not deduplicate.
  if (process.env.VERCEL_ENV !== 'preview') return '';
  const testCode = typeof process.env.META_TEST_EVENT_CODE === 'string' ? process.env.META_TEST_EVENT_CODE.trim() : '';
  return /^[A-Za-z0-9_-]{1,32}$/.test(testCode) ? testCode : '';
}

function webhookTarget() {
  const raw = typeof process.env.LEADS_WEBHOOK_URL === 'string' ? process.env.LEADS_WEBHOOK_URL.trim() : '';
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch (e) {
    return '';
  }
  if (url.protocol !== 'https:') return '';
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0' || host === '::1') return '';
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return '';
  return url.toString();
}

async function postWebhook(payload) {
  const target = webhookTarget();
  if (!target || !payload) return;
  try {
    await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(4000)
    });
  } catch (e) {}
}

async function handler(req, res) {
  const token = typeof process.env.META_CAPI_TOKEN === 'string' ? process.env.META_CAPI_TOKEN.trim() : '';
  const webhook = webhookTarget();
  if (!token && !webhook) {
    send(res, 204);
    return;
  }

  if (req.method !== 'POST') {
    send(res, token ? 405 : 204);
    return;
  }
  if (!sameOrigin(req)) {
    send(res, token ? 403 : 204);
    return;
  }

  const body = readJson(req);
  if (webhook) await postWebhook(leadPayload(body));
  if (!token) {
    send(res, 204);
    return;
  }
  if (!body || !ALLOWED[body.event_name]) {
    send(res, 400);
    return;
  }
  if (typeof body.event_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.event_id)) {
    send(res, 400);
    return;
  }

  const source = typeof body.event_source_url === 'string' ? body.event_source_url : '';
  let sourceUrl;
  try {
    sourceUrl = new URL(source);
  } catch (e) {
    send(res, 400);
    return;
  }
  if (sourceUrl.protocol !== 'https:' || hostList(req).indexOf(sourceUrl.host.toLowerCase()) === -1) {
    send(res, 400);
    return;
  }

  const jar = cookies(req);
  const userData = {};
  const fbp = metaId(jar._fbp) || metaId(body.fbp);
  const fbcCookie = metaId(jar._fbc) || metaId(body.fbc);
  const fbclid = fbclidOf(source);
  const fbc = fbcCookie || (fbclid ? 'fb.1.' + Date.now() + '.' + fbclid : '');
  const ip = clientIp(req);
  const ua = String(header(req, 'user-agent') || '').trim().slice(0, 512);
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;
  if (ip) userData.client_ip_address = ip;
  if (ua) userData.client_user_agent = ua;
  const hashed = hashedUser(body);
  Object.keys(hashed).forEach(function (key) { userData[key] = hashed[key]; });

  const event = {
    event_name: body.event_name,
    event_time: Math.floor(Date.now() / 1000),
    event_id: body.event_id,
    event_source_url: sourceUrl.toString(),
    action_source: 'website',
    user_data: userData
  };
  const extra = customData(body.custom_data);
  if (Object.keys(extra).length) event.custom_data = extra;

  const payload = { data: [event], access_token: token };
  const testCode = testEventCode();
  if (testCode) payload.test_event_code = testCode;

  try {
    const graph = await fetch(GRAPH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const raw = await graph.text().catch(function () { return ''; });
    let received = null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.events_received === 'number') received = parsed.events_received;
    } catch (e) {}
    if (testCode && typeof received === 'number') res.setHeader('X-CAPI-Events-Received', String(received));
    send(res, graph.ok && received !== 0 ? 204 : 502);
  } catch (e) {
    send(res, 502);
  }
}

module.exports = handler;
