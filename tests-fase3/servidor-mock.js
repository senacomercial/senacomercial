// Servidor local que imita o roteamento da Vercel para /api/jarvis/* (só teste, Blob em memória, chaves fictícias).
const http = require('http');
const path = require('path');
const Module = require('module');
const store = new Map();
const blobMock = {
  async put(p, b) { store.set(p, String(b)); return { pathname: p }; },
  async get(p) { if (!store.has(p)) return null; return { statusCode: 200, stream: new Response(store.get(p)).body }; },
  async list({ prefix }) { return { blobs: [...store.keys()].filter(k => k.startsWith(prefix || '')).map(pathname => ({ pathname, url: 'mem://' + pathname })) }; },
  async del() {}
};
const orig = Module._load;
Module._load = function (r, p, m) { if (r === '@vercel/blob') return blobMock; return orig.call(this, r, p, m); };
const raiz = path.join(__dirname, '..');
const acao = require(path.join(raiz, 'api/jarvis/[acao].js'));
const painel = require(path.join(raiz, 'api/jarvis/painel/[aba].js'));
Object.assign(process.env, {
  BLOB_READ_WRITE_TOKEN: 'blob-ficticio', JARVIS_READ_KEY: 'leitura-ficticia-teste', JARVIS_WRITE_KEY: 'escrita-ficticia-teste',
  JARVIS_PAINEL_KEY_MAVIS: 'painel-mavis-ficticia', JARVIS_PAINEL_KEY_ORQUESTRADOR: 'painel-orq-ficticia', JARVIS_PAINEL_KEY_FINANCEIRO: 'painel-fin-ficticia'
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
