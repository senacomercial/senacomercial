// Receives MaVIS VSL questionnaire payloads from the page and forwards them
// to the Google Apps Script webhook. The Apps Script URL stays in
// MAVIS_LEADS_WEBHOOK_URL and is never committed. If that env var is unset
// this responds 204 and writes nothing, so the quiz still completes.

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
  // Local test pages (file/localhost) and the live/preview hosts.
  if (!from) return false;
  if (from === 'localhost' || from === '127.0.0.1') return true;
  return hostList(req).indexOf(from) !== -1;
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

function send(res, status) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).end();
}

async function handler(req, res) {
  if (req.method === 'OPTIONS') { send(res, 204); return; }
  if (req.method !== 'POST') { send(res, 405); return; }
  if (!sameOrigin(req)) { send(res, 403); return; }

  const hook = typeof process.env.MAVIS_LEADS_WEBHOOK_URL === 'string'
    ? process.env.MAVIS_LEADS_WEBHOOK_URL.trim()
    : '';
  const body = readJson(req);
  if (!body) { send(res, 400); return; }
  if (!hook) { send(res, 204); return; }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(hook)) {
    send(res, 500);
    return;
  }

  try {
    const up = await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(body),
      redirect: 'follow'
    });
    send(res, up.ok ? 204 : 502);
  } catch (e) {
    send(res, 502);
  }
}

module.exports = handler;
