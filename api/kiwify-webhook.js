// Records approved Kiwify purchases when KIWIFY_WEBHOOK_SECRET and a KV/Upstash
// database are configured. Without the secret, responds 204 and stores nothing.
// Email addresses and payloads are not logged.

const crypto = require('crypto');

const PRODUCTS = {
  '5900cb70-edd4-11f1-8189-d97dce10e8ad': 'retomada-14',
  '7143c600-edd5-11f1-bde4-4b0f6329b84a': 'baixo-impacto',
  '808b8440-edd5-11f1-8189-d97dce10e8ad': 'arrancada-5',
  '900c53e0-edd5-11f1-8189-d97dce10e8ad': 'turbo-28',
  '9ffc6010-edd5-11f1-a3f1-058ac1ae4f29': 'turbo-21'
};

function kvConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return { url: String(url).replace(/\/$/, ''), token: String(token) };
}

function send(res, status) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).end();
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function authorized(req, raw) {
  const secret = typeof process.env.KIWIFY_WEBHOOK_SECRET === 'string' ? process.env.KIWIFY_WEBHOOK_SECRET.trim() : '';
  if (!secret) return false;
  const header = req.headers['x-kiwify-secret'] || req.headers['x-webhook-secret'] || '';
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if ((header && safeEqual(header, secret)) || (bearer && safeEqual(bearer, secret))) return true;
  const signature = req.headers['x-kiwify-signature'] || '';
  if (!signature || !raw) return false;
  const digest = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(signature, digest);
}

function readJson(req) {
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { return { parsed: null, raw: body }; }
    return { parsed: body, raw: typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(body) };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { parsed: null, raw: '' };
  return { parsed: body, raw: typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(body) };
}

function dig(obj, path) {
  let cur = obj;
  for (let i = 0; i < path.length; i++) {
    if (!cur || typeof cur !== 'object') return '';
    cur = cur[path[i]];
  }
  return typeof cur === 'string' ? cur.trim() : '';
}

function extract(body) {
  const email = (
    dig(body, ['Customer', 'email']) ||
    dig(body, ['customer', 'email']) ||
    dig(body, ['email'])
  ).toLowerCase();
  const product = dig(body, ['Product', 'product_id']) || dig(body, ['product', 'product_id']) || dig(body, ['product_id']);
  const event = (
    dig(body, ['webhook_event_type']) ||
    dig(body, ['event']) ||
    dig(body, ['order_status']) ||
    ''
  ).toLowerCase();
  let status = '';
  if (/refund|chargeback|cancelled|canceled/.test(event)) status = 'revoked';
  else if (/approved|paid|order_approved/.test(event)) status = 'approved';
  return { email: email, product: PRODUCTS[product] || '', status: status };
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

async function readList(email) {
  const got = await kv(['GET', 'r14:buy:' + email]);
  if (!got || !got.result) return [];
  try {
    const list = JSON.parse(got.result);
    return Array.isArray(list) ? list.filter(function (id) { return typeof id === 'string'; }) : [];
  } catch (e) {
    return [];
  }
}

async function writeList(email, list) {
  await kv(['SET', 'r14:buy:' + email, JSON.stringify(list)]);
}

async function handler(req, res) {
  if (!process.env.KIWIFY_WEBHOOK_SECRET) {
    send(res, 204);
    return;
  }
  if (req.method !== 'POST') {
    send(res, 405);
    return;
  }
  if (!kvConfig()) {
    send(res, 503);
    return;
  }
  const packed = readJson(req);
  if (!authorized(req, packed.raw)) {
    send(res, 401);
    return;
  }
  const found = extract(packed.parsed || {});
  if (!found.email || !found.product || !found.status) {
    send(res, 204);
    return;
  }
  const list = await readList(found.email);
  const has = list.indexOf(found.product) !== -1;
  if (found.status === 'approved' && !has) list.push(found.product);
  if (found.status === 'revoked' && has) list.splice(list.indexOf(found.product), 1);
  await writeList(found.email, list);
  send(res, 204);
}

module.exports = handler;
module.exports._extract = extract;
