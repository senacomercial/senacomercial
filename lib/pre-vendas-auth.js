const crypto = require('crypto');
const cfg = require('./pre-vendas-config');

function bearer(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  return m ? m[1].trim() : '';
}

function header(req, nome) {
  if (!req.headers) return '';
  const direto = req.headers[nome] || req.headers[nome.toLowerCase()];
  return direto ? String(direto).trim() : '';
}

function keyOk(given, expected) {
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function chaveLeituraPainel() {
  return [
    cfg.painelKey(),
    process.env.JARVIS_READ_KEY || '',
    process.env.JARVIS_WRITE_KEY || ''
  ].filter(Boolean);
}

function chaveEscritaPainel() {
  return [
    cfg.painelKey(),
    process.env.JARVIS_WRITE_KEY || ''
  ].filter(Boolean);
}

function algumaChave(token, lista) {
  return lista.some(function (k) { return keyOk(token, k); });
}

function autenticarLeitura(req) {
  return algumaChave(bearer(req), chaveLeituraPainel());
}

function autenticarEscrita(req) {
  return algumaChave(bearer(req), chaveEscritaPainel());
}

function autenticarBot(req) {
  const esperada = cfg.botKey();
  if (!esperada) return false;
  return keyOk(bearer(req), esperada);
}

function autenticarWebhook(req, body) {
  const esperada = cfg.webhookKey();
  if (!esperada) return false;
  const token = bearer(req);
  if (keyOk(token, esperada)) return true;
  if (keyOk(header(req, 'apikey'), esperada)) return true;
  if (keyOk(header(req, 'x-prevendas-webhook'), esperada)) return true;
  // A Evolution envia a chave da instância no corpo. Só aceitamos se for a chave
  // do webhook (nunca a EVOLUTION_API_KEY do servidor).
  if (body && typeof body.apikey === 'string' && keyOk(body.apikey, esperada)) return true;
  return false;
}

module.exports = {
  bearer,
  keyOk,
  autenticarLeitura,
  autenticarEscrita,
  autenticarBot,
  autenticarWebhook
};
