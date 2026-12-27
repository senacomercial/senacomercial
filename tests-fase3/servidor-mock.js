// Servidor local que imita o roteamento da Vercel para /api/jarvis/* (só teste, Postgres em memória, chaves fictícias).
const http = require('http');
const path = require('path');
const Module = require('module');
const { createNeonMock } = require('./neon-mock');
const neonMock = createNeonMock();
const orig = Module._load;
Module._load = function (r, p, m) { if (r === '@neondatabase/serverless') return { neon: neonMock.neon }; return orig.call(this, r, p, m); };
const raiz = path.join(__dirname, '..');
const acao = require(path.join(raiz, 'api/jarvis/[acao].js'));
const painel = require(path.join(raiz, 'api/jarvis/painel/[aba].js'));
Object.assign(process.env, {
  JARVIS_DATABASE_URL: 'postgresql://teste:teste@localhost/jarvis',
  JARVIS_READ_KEY: 'leitura-ficticia-teste', JARVIS_WRITE_KEY: 'escrita-ficticia-teste',
  JARVIS_PAINEL_KEY_MAVIS: 'painel-mavis-ficticia', JARVIS_PAINEL_KEY_ORQUESTRADOR: 'painel-orq-ficticia', JARVIS_PAINEL_KEY_FINANCEIRO: 'painel-fin-ficticia',
  JARVIS_TEMPO_REAL_ATIVO: process.env.JARVIS_TEMPO_REAL_ATIVO || '1',
  JARVIS_BOT_KEY_SDR_SENA_V4: 'bot-sdr-ficticia-teste',
  JARVIS_BOT_KEY_MAVIS: 'bot-mavis-ficticia-teste',
  JARVIS_BOT_KEY_ORQUESTRADOR: 'bot-orq-ficticia-teste',
  JARVIS_BOT_KEY_FINANCEIRO: 'bot-fin-ficticia-teste',
  JARVIS_TEMPO_REAL_POLL_MS: process.env.JARVIS_TEMPO_REAL_POLL_MS || '1000',
  JARVIS_TEMPO_REAL_STREAM_MS: process.env.JARVIS_TEMPO_REAL_STREAM_MS || '4000'
});
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const m = /^\/api\/jarvis\/([^\/]+)(?:\/([^\/]+))?\/?$/.exec(u.pathname);
  if (!m) { res.statusCode = 404; return res.end('{}'); }
  req.query = Object.fromEntries(u.searchParams.entries());
  if (m[1] === 'painel' && m[2]) { req.query.aba = m[2]; return painel(req, res); }
  req.query.acao = m[1];
  return acao(req, res);
}).listen(Number(process.env.PORTA || 47991), '127.0.0.1', () => console.log('mock pronto'));
