// Magic-link access for the Retomada 14 app.
// Without KIWIFY_WEBHOOK_SECRET, KV/Upstash and Resend, the app stays in preview.

const crypto = require('crypto');

function kvConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return { url: String(url).replace(/\/$/, ''), token: String(token) };
}

function previewMode() {
  return !process.env.KIWIFY_WEBHOOK_SECRET || !kvConfig() || !process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL;
}

function sendJson(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(status).end(JSON.stringify(body));
}

function sameOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  const origin = req.headers.origin || '';
  if (!origin || origin === 'null') {
    const referer = req.headers.referer || '';
    if (!referer) return false;
    try { return new URL(referer).host.toLowerCase() === host; } catch (e) { return false; }
  }
  try { return new URL(origin).host.toLowerCase() === host; } catch (e) { return false; }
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

function emailOf(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 80) return '';
  return email;
}

async function kv(command) {
  const cfg = kvConfig();
  if (!cfg) return null;
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(command)
  });
  if (!res.ok) return null;
  return res.json();
}

async function productsFor(email) {
  const got = await kv(['GET', 'r14:buy:' + email]);
  if (!got || !got.result) return [];
  try {
    const list = JSON.parse(got.result);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

async function handler(req, res) {
  if (req.method === 'GET') {
    sendJson(res, 200, { preview: previewMode() });
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false });
    return;
  }
  if (!sameOrigin(req)) {
    sendJson(res, 403, { ok: false });
    return;
  }
  const body = readJson(req) || {};
  if (previewMode()) {
    sendJson(res, 200, { preview: true, ok: true });
    return;
  }
  if (body.action === 'request') {
    const email = emailOf(body.email);
    if (!email) {
      sendJson(res, 400, { ok: false });
      return;
    }
    const products = await productsFor(email);
    if (!products.length) {
      sendJson(res, 200, { ok: true });
      return;
    }
    const token = crypto.randomBytes(24).toString('hex');
    const saved = await kv(['SET', 'r14:magic:' + token, email, 'EX', '1200']);
    if (!saved) {
      sendJson(res, 503, { ok: false });
      return;
    }
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const link = 'https://' + host + '/pages/retomada14/app?token=' + token;
    try {
      const mail = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: process.env.RESEND_FROM_EMAIL,
          to: email,
          subject: 'Seu acesso ao Retomada 14',
          text: 'Abra este link neste aparelho para entrar no app:\n' + link + '\n\nO link vale por 20 minutos.'
        })
      });
      sendJson(res, mail.ok ? 200 : 502, { ok: mail.ok });
    } catch (e) {
      sendJson(res, 502, { ok: false });
    }
    return;
  }
  if (body.action === 'redeem' || body.action === 'session') {
    const token = String(body.token || '');
    if (!/^[a-f0-9]{32,64}$/.test(token)) {
      sendJson(res, 400, { ok: false });
      return;
    }
    const key = body.action === 'redeem' ? 'r14:magic:' + token : 'r14:session:' + token;
    const got = await kv(['GET', key]);
    if (!got || !got.result) {
      sendJson(res, 200, { ok: false });
      return;
    }
    const email = body.action === 'redeem' ? emailOf(got.result) : emailOf((function () {
      try { return JSON.parse(got.result).email; } catch (e) { return ''; }
    })());
    if (!email) {
      sendJson(res, 200, { ok: false });
      return;
    }
    const products = await productsFor(email);
    let session = token;
    if (body.action === 'redeem') {
      await kv(['DEL', key]);
      session = crypto.randomBytes(24).toString('hex');
      await kv(['SET', 'r14:session:' + session, JSON.stringify({ email: email }), 'EX', '2592000']);
    }
    sendJson(res, 200, { ok: true, session: session, products: products });
    return;
  }
  sendJson(res, 400, { ok: false });
}

module.exports = handler;
module.exports._previewMode = previewMode;
