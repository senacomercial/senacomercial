// Testes do canal em tempo real. Postgres simulado, chaves fictícias, dados de teste.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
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

const K = {
  read: 'leitura-ficticia-teste',
  write: 'escrita-ficticia-teste',
  sdr: 'bot-sdr-ficticia-teste',
  mavis: 'bot-mavis-ficticia-teste',
  fin: 'bot-fin-ficticia-teste'
};

function envPadrao() {
  Object.assign(process.env, {
    JARVIS_DATABASE_URL: 'postgresql://teste:teste@localhost/jarvis',
    JARVIS_READ_KEY: K.read,
    JARVIS_WRITE_KEY: K.write,
    JARVIS_PAINEL_KEY_MAVIS: 'painel-mavis-ficticia',
    JARVIS_PAINEL_KEY_ORQUESTRADOR: 'painel-orq-ficticia',
    JARVIS_PAINEL_KEY_FINANCEIRO: 'painel-fin-ficticia',
    JARVIS_PAINEIS_ATIVO: '1',
    JARVIS_TEMPO_REAL_ATIVO: '1',
    JARVIS_BOT_KEY_SDR_SENA_V4: K.sdr,
    JARVIS_BOT_KEY_MAVIS: K.mavis,
    JARVIS_BOT_KEY_ORQUESTRADOR: 'bot-orq-ficticia-teste',
    JARVIS_BOT_KEY_FINANCEIRO: K.fin,
    JARVIS_TEMPO_REAL_POLL_MS: '1000',
    JARVIS_TEMPO_REAL_STREAM_MS: '250'
  });
  delete process.env.DATABASE_URL;
}

function mkRes() {
  const res = { statusCode: 200, headers: {}, body: '', chunks: [] };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.write = (b) => { res.chunks.push(String(b || '')); res.body += String(b || ''); return true; };
  res.end = (b) => { if (b) { res.chunks.push(String(b)); res.body += String(b); } res.done = true; };
  return res;
}

async function call(handler, { method = 'GET', url = '/', query = {}, key, body, headers = {} }) {
  const req = {
    method, url, query,
    headers: Object.assign({}, headers, key ? { authorization: 'Bearer ' + key } : {}),
    on: function () {}
  };
  if (body !== undefined) req.body = body;
  const res = mkRes();
  await handler(req, res);
  let json = null; try { json = JSON.parse(res.body); } catch (e) {}
  return { code: res.statusCode, json, raw: res.body, headers: res.headers };
}

function snapshotSdr(extra) {
  return Object.assign({
    leads_coletados: 12,
    fila_disparo: 4,
    disparados: 8,
    agendados_dia: 2,
    funil: { coletado: 12, fila: 4, disparado: 8, respondeu: 3, agendado: 2 },
    status: 'ativo'
  }, extra || {});
}

test.beforeEach(() => {
  neonMock.reset();
  db.resetJarvisDbForTests();
  envPadrao();
});

test('recurso desligado: rotas novas seguem 404 e as antigas continuam', async () => {
  delete process.env.JARVIS_TEMPO_REAL_ATIVO;
  let r = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr, body: { eventos: [] } });
  assert.equal(r.code, 404);
  r = await call(acaoHandler, { url: '/api/jarvis/fluxo', query: { acao: 'fluxo' }, key: K.read });
  assert.equal(r.code, 404);
  r = await call(acaoHandler, { url: '/api/jarvis/status', query: { acao: 'status' }, key: K.read });
  assert.equal(r.code, 200);
  r = await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read });
  assert.equal(r.code, 200);
});

test('escrita exige chave do bot; leitura exige JARVIS_READ_KEY', async () => {
  const body = { bot: 'sdr-sena-v4', eventos: [{ evento_id: 'teste-sdr-0001', tipo: 'snapshot', dados: snapshotSdr() }] };
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, body })).code, 401);
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.read, body })).code, 401);
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.write, body })).code, 401);
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.fin, body })).code, 401);
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr, body })).code, 200);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/bots', query: { acao: 'bots' } })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/bots', query: { acao: 'bots' }, key: K.sdr })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/bots', query: { acao: 'bots' }, key: K.write })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/bots', query: { acao: 'bots' }, key: K.read })).code, 200);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/fluxo', query: { acao: 'fluxo' }, key: K.sdr })).code, 401);
});

test('lote grava snapshot do SDR e GET bots devolve so agregados', async () => {
  const r = await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: {
      bot: 'sdr-sena-v4',
      lote_id: 'lote-teste-1',
      eventos: [
        { evento_id: 'teste-sdr-0002', tipo: 'snapshot', dados: snapshotSdr() },
        { evento_id: 'teste-sdr-0003', tipo: 'status', dados: { status: 'ativo', fila_disparo: 4 } }
      ]
    }
  });
  assert.equal(r.code, 200);
  assert.equal(r.json.gravados, 2);
  assert.equal(r.json.duplicados, 0);
  const g = await call(acaoHandler, { url: '/api/jarvis/bots', query: { acao: 'bots' }, key: K.read });
  assert.equal(g.json.bots['sdr-sena-v4'].dados.leads_coletados, 12);
  assert.equal(g.json.bots['sdr-sena-v4'].dados.funil.agendado, 2);
  assert.equal(g.json.ultimo_seq, 2);
  assert.equal(g.json.cursor_seq, 2);
});

test('reenvio do mesmo evento_id nao duplica', async () => {
  const body = { bot: 'sdr-sena-v4', eventos: [{ evento_id: 'teste-sdr-dup-01', tipo: 'snapshot', dados: snapshotSdr() }] };
  const a = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr, body });
  const b = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr, body });
  assert.equal(a.json.eventos[0].seq, b.json.eventos[0].seq);
  assert.equal(b.json.duplicados, 1);
  const g = await call(acaoHandler, { url: '/api/jarvis/eventos?desde=0', query: { acao: 'eventos', desde: '0' }, key: K.read });
  assert.equal(g.json.eventos.length, 1);
});

test('recusa dado pessoal de lead, segredo e dado bancario', async () => {
  const pessoal = await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: { eventos: [{ evento_id: 'teste-sdr-pii-01', tipo: 'snapshot', dados: snapshotSdr({ telefone: '11999999999' }) }] }
  });
  assert.equal(pessoal.code, 400);
  const banco = await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.fin,
    body: { eventos: [{ evento_id: 'teste-fin-banco-1', tipo: 'snapshot', dados: { saldo_empresa: 10, conta: '123' } }] }
  });
  assert.equal(banco.code, 400);
  const okFin = await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.fin,
    body: { eventos: [{ evento_id: 'teste-fin-ok-0001', tipo: 'snapshot', dados: { saldo_empresa: 10, status: 'ok' } }] }
  });
  assert.equal(okFin.code, 200);
});

test('GET eventos recupera a partir de desde/seq', async () => {
  await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: { eventos: [
      { evento_id: 'teste-sdr-seq-01', tipo: 'status', dados: { status: 'ativo' } },
      { evento_id: 'teste-sdr-seq-02', tipo: 'status', dados: { status: 'pausado' } }
    ] }
  });
  const g = await call(acaoHandler, { url: '/api/jarvis/eventos?desde=1', query: { acao: 'eventos', desde: '1' }, key: K.read });
  assert.equal(g.json.eventos.length, 1);
  assert.equal(g.json.eventos[0].evento_id, 'teste-sdr-seq-02');
});

test('SSE envia evento gravado, respeita Last-Event-ID e pede reconexao', async () => {
  await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: { eventos: [
      { evento_id: 'teste-sdr-sse-01', tipo: 'snapshot', dados: snapshotSdr() },
      { evento_id: 'teste-sdr-sse-02', tipo: 'status', dados: { status: 'ativo' } }
    ] }
  });
  const r = await call(acaoHandler, {
    url: '/api/jarvis/fluxo', query: { acao: 'fluxo' }, key: K.read,
    headers: { 'last-event-id': '1' }
  });
  assert.equal(r.code, 200);
  assert.match(String(r.headers['Content-Type'] || ''), /text\/event-stream/);
  assert.match(r.raw, /event: ola/);
  assert.match(r.raw, /id: 2/);
  assert.match(r.raw, /teste-sdr-sse-02/);
  assert.doesNotMatch(r.raw, /teste-sdr-sse-01/);
  assert.match(r.raw, /event: reconectar/);
  assert.ok(!r.raw.includes(K.read));
  assert.ok(!r.raw.includes(K.sdr));
});

test('duas instancias: escrita numa e leitura noutra pelo Neon simulado', async () => {
  await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.mavis,
    body: { bot: 'mavis', eventos: [{ evento_id: 'teste-mavis-inst-1', tipo: 'status', dados: { status: 'ok' } }] }
  });
  db.resetJarvisDbForTests();
  const g = await call(acaoHandler, { url: '/api/jarvis/eventos?desde=0', query: { acao: 'eventos', desde: '0' }, key: K.read });
  assert.equal(g.json.eventos.length, 1);
  assert.equal(g.json.eventos[0].bot_id, 'mavis');
});

test('nenhuma chave aparece nas respostas nem no estado gravado', async () => {
  const saidas = [];
  saidas.push(await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: { eventos: [{ evento_id: 'teste-sdr-chave-1', tipo: 'snapshot', dados: snapshotSdr() }] }
  }));
  saidas.push(await call(acaoHandler, { url: '/api/jarvis/bots', query: { acao: 'bots' }, key: K.read }));
  const txt = JSON.stringify(saidas) + JSON.stringify(neonMock.state.eventos) + JSON.stringify([...neonMock.state.estados.values()]);
  for (const v of Object.values(K)) assert.ok(!txt.includes(v));
});

test('lote misto grava os validos e devolve recusados sem o campo pessoal', async () => {
  const r = await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: {
      eventos: [
        { evento_id: 'teste-sdr-mix-ok1', tipo: 'status', dados: { status: 'ativo' } },
        { evento_id: 'teste-sdr-mix-bad', tipo: 'snapshot', dados: snapshotSdr({ telefone: '11900000000' }) },
        { evento_id: 'teste-sdr-mix-ok2', tipo: 'status', dados: { status: 'pausado' } }
      ]
    }
  });
  assert.equal(r.code, 200);
  assert.equal(r.json.gravados, 2);
  assert.equal(r.json.recusados.length, 1);
  assert.equal(r.json.recusados[0].evento_id, 'teste-sdr-mix-bad');
  assert.ok(!JSON.stringify(r.json).includes('11900000000'));
  const g = await call(acaoHandler, { url: '/api/jarvis/eventos?desde=0', query: { acao: 'eventos', desde: '0' }, key: K.read });
  assert.equal(g.json.eventos.length, 2);
  assert.deepEqual(g.json.eventos.map(function (e) { return e.evento_id; }), ['teste-sdr-mix-ok1', 'teste-sdr-mix-ok2']);
});

test('GET bots le cursor_seq antes dos snapshots', async () => {
  await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: { eventos: [{ evento_id: 'teste-sdr-cursor-1', tipo: 'snapshot', dados: snapshotSdr() }] }
  });
  const g = await call(acaoHandler, { url: '/api/jarvis/bots', query: { acao: 'bots' }, key: K.read });
  assert.equal(typeof g.json.cursor_seq, 'number');
  assert.ok(g.json.cursor_seq <= g.json.ultimo_seq);
  const consultas = neonMock.state.consultas.filter(function (s) { return /jarvis_evento_seq|jarvis_bot_estado/i.test(s); });
  const iCursor = consultas.findIndex(function (s) { return /^SELECT valor FROM jarvis_evento_seq/i.test(s); });
  const iBots = consultas.findIndex(function (s) { return /FROM jarvis_bot_estado/i.test(s); });
  assert.ok(iCursor >= 0 && iBots >= 0 && iCursor < iBots);
});

test('SSE ocioso consulta so a marca de seq, nao a tabela de eventos', async () => {
  neonMock.state.consultas = [];
  const r = await call(acaoHandler, { url: '/api/jarvis/fluxo', query: { acao: 'fluxo' }, key: K.read });
  assert.equal(r.code, 200);
  const pollsEventos = neonMock.state.consultas.filter(function (s) {
    return /^SELECT seq, evento_id, bot_id, tipo, dados, ts FROM jarvis_eventos WHERE seq/i.test(s);
  });
  const pollsMarca = neonMock.state.consultas.filter(function (s) {
    return /^SELECT valor FROM jarvis_evento_seq/i.test(s);
  });
  assert.ok(pollsMarca.length >= 1);
  assert.equal(pollsEventos.length, 0);
});

test('servidor HTTP local entrega SSE com Authorization', async () => {
  const servidor = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    req.query = Object.fromEntries(u.searchParams.entries());
    req.query.acao = 'fluxo';
    return acaoHandler(req, res);
  });
  await new Promise((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  const porta = servidor.address().port;
  await call(acaoHandler, {
    method: 'POST', url: '/api/jarvis/eventos', query: { acao: 'eventos' }, key: K.sdr,
    body: { eventos: [{ evento_id: 'teste-sdr-http-01', tipo: 'status', dados: { status: 'ativo' } }] }
  });
  const bruto = await new Promise((resolve, reject) => {
    const req = http.get({
      hostname: '127.0.0.1', port: porta, path: '/api/jarvis/fluxo',
      headers: { Authorization: 'Bearer ' + K.read, Accept: 'text/event-stream' }
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ code: res.statusCode, data }));
    });
    req.on('error', reject);
  });
  servidor.close();
  assert.equal(bruto.code, 200);
  assert.match(bruto.data, /teste-sdr-http-01/);
});
