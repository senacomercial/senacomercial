// Arquitetura híbrida SENA. Desligada por padrão (SENA_HIBRIDO_ATIVO diferente de 1).
//   GET  /api/sena/saude
//   POST/GET /api/sena/mensagens | disparos | respostas
//   GET  /api/sena/tarefas | clientes
//   GET  /api/sena/financeiro | resumo-financeiro     (chave financeira)
//   GET  /api/sena/dessincronias | dessincronias-financeiro
//   POST /api/sena/drive-webhook                     (token do canal)
//   POST /api/sena/carga | corrigir | canal | conferencia | puxar (chave admin)
// Não altera /api/jarvis/*. Não escreve no Drive.

const hibrido = require('../../lib/sena-hibrido-api');
const { logFalhaJarvis } = require('../../lib/jarvis-log');

module.exports = async function handler(req, res) {
  const acao = String((req.query && req.query.acao) || '').toLowerCase();
  try {
    return await hibrido.handle(req, res, acao);
  } catch (e) {
    logFalhaJarvis('sena ' + (acao || 'acao'), e);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, erro: 'falha interna' }));
  }
};
