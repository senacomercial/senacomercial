// Receives quiz events and forwards them to the Meta Conversions API.
// The access token stays in META_CAPI_TOKEN. If that env var is unset, this
// responds 204 and does not call Meta.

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

async function handler(req, res) {
  const token = typeof process.env.META_CAPI_TOKEN === 'string' ? process.env.META_CAPI_TOKEN.trim() : '';
  if (!token) {
    send(res, 204);
    return;
  }

  if (req.method !== 'POST') {
    send(res, 405);
    return;
  }
  if (!sameOrigin(req)) {
    send(res, 403);
    return;
  }

  const body = readJson(req);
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
  const fbp = metaId(jar._fbp);
  const fbcCookie = metaId(jar._fbc);
  const fbclid = fbclidOf(source);
  const fbc = fbcCookie || (fbclid ? 'fb.1.' + Date.now() + '.' + fbclid : '');
  const ip = clientIp(req);
  const ua = String(header(req, 'user-agent') || '').trim().slice(0, 512);
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;
  if (ip) userData.client_ip_address = ip;
  if (ua) userData.client_user_agent = ua;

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
  const testCode = typeof process.env.META_TEST_EVENT_CODE === 'string' ? process.env.META_TEST_EVENT_CODE.trim() : '';
  if (/^[A-Za-z0-9_-]{1,32}$/.test(testCode)) payload.test_event_code = testCode;

  try {
    const graph = await fetch(GRAPH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    await graph.arrayBuffer().catch(function () {});
    send(res, graph.ok ? 204 : 502);
  } catch (e) {
    send(res, 502);
  }
}

module.exports = handler;
