// POST /api/jarvis/painel/<aba> — publica o painel de uma aba (chave do bot dono). Fase 3.
const { postPainel } = require('../../../lib/jarvis-paineis');
const { logFalhaJarvis } = require('../../../lib/jarvis-log');
module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  try { return await postPainel(req, res); }
  catch (e) {
    logFalhaJarvis('painel', e);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, erro: 'falha interna' }));
  }
};
