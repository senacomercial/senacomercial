// Testes de persistencia Postgres, autenticacao, filtros de respostas e erro 500.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');
const { createNeonMock } = require('./neon-mock');

const neonMock = createNeonMock();
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@neondatabase/serverless') return { neon: neonMock.neon };
  return origLoad.call(this, request, parent, isMain);
};

const raiz = path.join(__dirname, '..');
const db = require(path.join(raiz, 'lib/jarvis-db'));
const acaoHandler = require(path.join(raiz, 'api/jarvis/[acao].js'));
const painelHandler = require(path.join(raiz, 'api/jarvis/painel/[aba].js'));

const K = {
  read: 'leitura-ficticia-teste', write: 'escrita-ficticia-teste',
  mavis: 'painel-mavis-ficticia', orq: 'painel-orq-ficticia', fin: 'painel-fin-ficticia'
};

function envPadrao() {
  Object.assign(process.env, {
    JARVIS_DATABASE_URL: 'postgresql://teste:teste@localhost/jarvis',
    JARVIS_READ_KEY: K.read, JARVIS_WRITE_KEY: K.write,
    JARVIS_PAINEL_KEY_MAVIS: K.mavis, JARVIS_PAINEL_KEY_ORQUESTRADOR: K.orq, JARVIS_PAINEL_KEY_FINANCEIRO: K.fin,
    JARVIS_PAINEIS_ATIVO: '1'
  });
  delete process.env.DATABASE_URL;
  delete process.env.JARVIS_TEMPO_REAL_ATIVO;
}

function mkRes() {
  const res = { statusCode: 200, headers: {}, body: '' };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.end = (b) => { res.body = b || ''; res.done = true; };
  return res;
}

async function call(handler, { method = 'GET', url = '/', query = {}, key, body }) {
  const req = { method, url, query, headers: key ? { authorization: 'Bearer ' + key } : {} };
  if (body !== undefined) req.body = body;
  const res = mkRes();
  await handler(req, res);
  let json = null; try { json = JSON.parse(res.body); } catch (e) {}
  return { code: res.statusCode, json, raw: res.body };
}

test.beforeEach(() => {
  neonMock.reset();
  db.resetJarvisDbForTests();
  envPadrao();
});

test('grava e le paineis comando, comercial e relatorios', async () => {
  const posts = [
    ['comando', { tarefas: [{ id: 1 }] }],
    ['comercial', { kpis: [{ nome: 'leads', valor: 3 }] }],
    ['relatorios', { itens: [{ titulo: 'semana' }] }]
  ];
  for (const [aba, body] of posts) {
    const r = await call(painelHandler, { method: 'POST', url: '/api/jarvis/painel/' + aba, query: { aba }, key: K.mavis, body });
    assert.equal(r.code, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.aba, aba);
    assert.equal(typeof r.json.atualizado_em, 'number');
  }
  const g = await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read });
  assert.equal(g.code, 200);
  assert.equal(g.json.paineis.comando.bloco.tarefas[0].id, 1);
  assert.equal(g.json.paineis.comercial.bloco.kpis[0].valor, 3);
  assert.equal(g.json.paineis.relatorios.bloco.itens[0].titulo, 'semana');
  assert.equal(g.json.paineis.comando.publicado_por, 'mavis');
});

test('upsert de painel substitui so a propria aba', async () => {
  await call(painelHandler, { method: 'POST', url: '/api/jarvis/painel/comando', query: { aba: 'comando' }, key: K.mavis, body: { tarefas: [1] } });
  await call(painelHandler, { method: 'POST', url: '/api/jarvis/painel/comercial', query: { aba: 'comercial' }, key: K.mavis, body: { kpis: [1] } });
  await call(painelHandler, { method: 'POST', url: '/api/jarvis/painel/comando', query: { aba: 'comando' }, key: K.mavis, body: { tarefas: [2] } });
  const g = await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.write });
  assert.deepEqual(g.json.paineis.comando.bloco.tarefas, [2]);
  assert.deepEqual(g.json.paineis.comercial.bloco.kpis, [1]);
});

test('POST resposta grava e GET respostas devolve o contrato', async () => {
  const post = await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, key: K.write,
    body: { id: 'abc-1', texto: 'ola', card: { tipo: 'info' } }
  });
  assert.equal(post.code, 200);
  assert.equal(post.json.ok, true);
  assert.equal(post.json.id, 'abc-1');
  assert.equal(typeof post.json.ts, 'number');

  const get = await call(acaoHandler, { url: '/api/jarvis/respostas?desde=0', query: { acao: 'respostas' }, key: K.read });
  assert.equal(get.code, 200);
  assert.equal(get.json.ok, true);
  assert.equal(typeof get.json.agora, 'number');
  assert.equal(get.json.respostas.length, 1);
  assert.deepEqual(get.json.respostas[0], {
    id: 'abc-1', texto: 'ola', card: { tipo: 'info' }, ts: post.json.ts
  });
});

test('GET respostas filtra desde, ordena por ts e limita a 25', async () => {
  for (let i = 1; i <= 30; i++) {
    await db.salvarResposta({ id: 'r' + i, texto: 't' + i, card: null, ts: 1000 + i });
  }
  const todas = await call(acaoHandler, { url: '/api/jarvis/respostas?desde=0', query: { acao: 'respostas' }, key: K.read });
  assert.equal(todas.json.respostas.length, 25);
  assert.equal(todas.json.respostas[0].id, 'r1');
  assert.equal(todas.json.respostas[24].id, 'r25');
  for (let i = 1; i < todas.json.respostas.length; i++) {
    assert.ok(todas.json.respostas[i].ts > todas.json.respostas[i - 1].ts);
  }

  const filtrado = await call(acaoHandler, { url: '/api/jarvis/respostas?desde=1020', query: { acao: 'respostas' }, key: K.read });
  assert.equal(filtrado.json.respostas[0].id, 'r21');
  assert.ok(filtrado.json.respostas.every(function (item) { return item.ts > 1020; }));
});

test('autenticacao: escrita, leitura e chave ausente', async () => {
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, body: { texto: 'x' } })).code, 401);
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, key: K.read, body: { texto: 'x' } })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/respostas?desde=0', query: { acao: 'respostas' } })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/respostas?desde=0', query: { acao: 'respostas' }, key: 'errada' })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/respostas?desde=0', query: { acao: 'respostas' }, key: K.write })).code, 200);
  assert.equal((await call(painelHandler, { method: 'POST', url: '/api/jarvis/painel/comando', query: { aba: 'comando' }, key: K.fin, body: { tarefas: [] } })).code, 401);
});

test('POST resposta recusa corpo invalido; canal sem banco responde 503', async () => {
  const ruim = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, key: K.write, body: { id: 'x' } });
  assert.equal(ruim.code, 400);
  assert.equal(ruim.json.erro, 'envie JSON {id, texto, card?}');

  delete process.env.JARVIS_DATABASE_URL;
  delete process.env.DATABASE_URL;
  db.resetJarvisDbForTests();
  const saude = await call(acaoHandler, { url: '/api/jarvis/saude', query: { acao: 'saude' } });
  assert.equal(saude.code, 200);
  assert.equal(saude.json.armazenamento, false);
  const r = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, key: K.write, body: { texto: 'x' } });
  assert.equal(r.code, 503);
  assert.equal(r.json.erro, 'canal nao configurado');
});

test('DATABASE_URL serve de fallback quando JARVIS_DATABASE_URL falta', async () => {
  delete process.env.JARVIS_DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://teste:teste@localhost/jarvis';
  db.resetJarvisDbForTests();
  const r = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, key: K.write, body: { texto: 'fallback' } });
  assert.equal(r.code, 200);
});

test('falha interna responde 500 seguro e registra o erro sem vazar segredo', async () => {
  const logs = [];
  const orig = console.error;
  console.error = function () { logs.push(Array.from(arguments).join(' ')); };
  try {
    await db.ensureSchema();
    const boom = new Error('connect failed postgres://usuario:senha-secreta@host/db Bearer ' + K.write);
    boom.code = 'ECONNREFUSED';
    neonMock.state.failNext = boom;
    const r = await call(acaoHandler, {
      method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, key: K.write,
      body: { texto: 'nao deve vazar' }
    });
    assert.equal(r.code, 500);
    assert.deepEqual(r.json, { ok: false, erro: 'falha interna' });
    assert.ok(!r.raw.includes(K.write));
    assert.ok(!r.raw.includes('senha-secreta'));
    const joined = logs.join('\n');
    assert.ok(joined.includes('ECONNREFUSED') || joined.includes('falha'));
    assert.ok(!joined.includes(K.write));
    assert.ok(!joined.includes('senha-secreta'));
    assert.ok(!joined.includes(process.env.JARVIS_DATABASE_URL));
  } finally {
    console.error = orig;
  }
});

test('falha ao publicar painel tambem responde 500 seguro', async () => {
  const logs = [];
  const orig = console.error;
  console.error = function () { logs.push(Array.from(arguments).join(' ')); };
  try {
    await db.ensureSchema();
    const boom = new Error('write failed');
    boom.code = '57P01';
    neonMock.state.failNext = boom;
    const r = await call(painelHandler, {
      method: 'POST', url: '/api/jarvis/painel/relatorios', query: { aba: 'relatorios' }, key: K.mavis,
      body: { itens: [] }
    });
    assert.equal(r.code, 500);
    assert.deepEqual(r.json, { ok: false, erro: 'falha interna' });
    assert.ok(logs.join('\n').includes('57P01'));
  } finally {
    console.error = orig;
  }
});

test('OPTIONS continua 204 nas duas rotas', async () => {
  const a = await call(acaoHandler, { method: 'OPTIONS', url: '/api/jarvis/resposta', query: { acao: 'resposta' } });
  const b = await call(painelHandler, { method: 'OPTIONS', url: '/api/jarvis/painel/comando', query: { aba: 'comando' } });
  assert.equal(a.code, 204);
  assert.equal(b.code, 204);
});
