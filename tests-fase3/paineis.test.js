// Testes locais das rotas de painel (Fase 3). Blob simulado em memória; chaves fictícias.
// Rodar: node --test tests-fase3/
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');

// ---- mock de @vercel/blob ----
const store = new Map();
const blobMock = {
  async put(pathname, body) { store.set(pathname, String(body)); return { pathname }; },
  async get(pathname) {
    if (!store.has(pathname)) return null;
    const text = store.get(pathname);
    return { statusCode: 200, stream: new Response(text).body };
  },
  async list({ prefix }) { return { blobs: [...store.keys()].filter(k => k.startsWith(prefix || '')).map(pathname => ({ pathname, url: 'mem://' + pathname })) }; },
  async del() {}
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@vercel/blob') return blobMock;
  return origLoad.call(this, request, parent, isMain);
};

const raiz = path.join(__dirname, '..');
const acaoHandler = require(path.join(raiz, 'api/jarvis/[acao].js'));
const painelHandler = require(path.join(raiz, 'api/jarvis/painel/[aba].js'));

const K = {
  read: 'leitura-ficticia-teste', write: 'escrita-ficticia-teste',
  mavis: 'painel-mavis-ficticia', orq: 'painel-orq-ficticia', fin: 'painel-fin-ficticia'
};
function envPadrao() {
  Object.assign(process.env, {
    BLOB_READ_WRITE_TOKEN: 'blob-ficticio', JARVIS_READ_KEY: K.read, JARVIS_WRITE_KEY: K.write,
    JARVIS_PAINEL_KEY_MAVIS: K.mavis, JARVIS_PAINEL_KEY_ORQUESTRADOR: K.orq, JARVIS_PAINEL_KEY_FINANCEIRO: K.fin,
    JARVIS_PAINEIS_ATIVO: '1'
  });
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
  return { code: res.statusCode, json };
}
const postAba = (aba, key, body) => call(painelHandler, { method: 'POST', url: '/api/jarvis/painel/' + aba, query: { aba }, key, body });

test.beforeEach(() => { store.clear(); envPadrao(); });

test('rotas antigas continuam iguais: saude, resposta, respostas, status', async () => {
  let r = await call(acaoHandler, { url: '/api/jarvis/saude', query: { acao: 'saude' } });
  assert.equal(r.code, 200); assert.equal(r.json.ok, true);
  r = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/resposta', query: { acao: 'resposta' }, key: K.write, body: { id: 'teste-1', texto: 'OK teste' } });
  assert.equal(r.code, 200);
  r = await call(acaoHandler, { url: '/api/jarvis/respostas?desde=0', query: { acao: 'respostas' }, key: K.read });
  assert.equal(r.code, 200); assert.equal(r.json.respostas.length, 1); assert.equal(r.json.respostas[0].texto, 'OK teste');
  r = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/status', query: { acao: 'status' }, key: K.write, body: { bots: [] } });
  assert.equal(r.code, 200);
  r = await call(acaoHandler, { url: '/api/jarvis/status', query: { acao: 'status' }, key: K.read });
  assert.equal(r.code, 200); assert.deepEqual(r.json.status.bots, []);
  r = await call(acaoHandler, { url: '/api/jarvis/nada', query: { acao: 'nada' }, key: K.read });
  assert.equal(r.code, 404);
});

test('cada bot publica só a própria aba', async () => {
  assert.equal((await postAba('cofre', K.orq, { areas: [{ nome: 'Área teste', itens: [] }] })).code, 200);
  assert.equal((await postAba('financeiro', K.fin, { resumo: [{ rotulo: 'Saldo teste', valor: 1 }] })).code, 200);
  assert.equal((await postAba('comercial', K.mavis, { kpis: [] })).code, 200);
  assert.equal((await postAba('relatorios', K.mavis, { itens: [] })).code, 200);
  assert.equal((await postAba('comando', K.mavis, { tarefas: [] })).code, 200);
  // cruzado
  assert.equal((await postAba('financeiro', K.orq, { resumo: [] })).code, 401);
  assert.equal((await postAba('cofre', K.fin, { areas: [] })).code, 401);
  assert.equal((await postAba('cofre', K.mavis, { areas: [] })).code, 401);
  assert.equal((await postAba('comercial', K.fin, { kpis: [] })).code, 401);
  // chaves do canal não publicam painel
  assert.equal((await postAba('cofre', K.write, { areas: [] })).code, 401);
  assert.equal((await postAba('cofre', K.read, { areas: [] })).code, 401);
  assert.equal((await postAba('cofre', undefined, { areas: [] })).code, 401);
});

test('um bot não apaga o painel de outro', async () => {
  await postAba('cofre', K.orq, { areas: [{ nome: 'A' }] });
  await postAba('financeiro', K.fin, { resumo: [{ rotulo: 'R', valor: 2 }] });
  await postAba('cofre', K.orq, { areas: [{ nome: 'B' }] });
  const r = await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read });
  assert.equal(r.code, 200);
  assert.equal(r.json.paineis.cofre.bloco.areas[0].nome, 'B');
  assert.equal(r.json.paineis.financeiro.bloco.resumo[0].valor, 2);
  assert.equal(r.json.paineis.financeiro.publicado_por, 'financeiro');
  assert.equal(typeof r.json.paineis.cofre.atualizado_em, 'number');
});

test('GET /paineis exige chave de leitura', async () => {
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' } })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.fin })).code, 401);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read })).code, 200);
  assert.equal((await call(acaoHandler, { method: 'POST', url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read })).code, 405);
});

test('POST /api/jarvis/painel?aba=financeiro (rota de um segmento) também funciona', async () => {
  const r = await call(acaoHandler, { method: 'POST', url: '/api/jarvis/painel?aba=financeiro', query: { acao: 'painel', aba: 'financeiro' }, key: K.fin, body: { resumo: [] } });
  assert.equal(r.code, 200); assert.equal(r.json.aba, 'financeiro');
});

test('aceita {"<aba>": {...}} e grava o bloco direto', async () => {
  await postAba('cofre', K.orq, { cofre: { areas: [{ nome: 'X' }] } });
  const r = await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read });
  assert.equal(r.json.paineis.cofre.bloco.areas[0].nome, 'X');
});

test('validações: aba inexistente, corpo inválido, campo de segredo, tamanho, método', async () => {
  assert.equal((await postAba('outra', K.mavis, {})).code, 404);
  assert.equal((await postAba('cofre', K.orq, [1, 2])).code, 400);
  assert.equal((await postAba('cofre', K.orq, 'texto')).code, 400);
  assert.equal((await postAba('financeiro', K.fin, { resumo: [], api_key: 'xxx' })).code, 400);
  assert.equal((await postAba('financeiro', K.fin, { contas: [{ senha: 'xxx' }] })).code, 400);
  assert.equal((await postAba('cofre', K.orq, { texto: 'a'.repeat(210000) })).code, 413);
  assert.equal((await call(painelHandler, { method: 'GET', url: '/api/jarvis/painel/cofre', query: { aba: 'cofre' }, key: K.orq })).code, 405);
});

test('aba sem chave configurada responde 503; JARVIS_PAINEIS_ATIVO=0 desliga só as rotas novas', async () => {
  delete process.env.JARVIS_PAINEL_KEY_FINANCEIRO;
  assert.equal((await postAba('financeiro', K.fin, { resumo: [] })).code, 503);
  assert.equal((await postAba('cofre', K.orq, { areas: [] })).code, 200);
  process.env.JARVIS_PAINEIS_ATIVO = '0';
  assert.equal((await postAba('cofre', K.orq, { areas: [] })).code, 404);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read })).code, 404);
  assert.equal((await call(acaoHandler, { url: '/api/jarvis/status', query: { acao: 'status' }, key: K.read })).code, 200);
});

test('nenhuma chave aparece nas respostas', async () => {
  const saidas = [];
  saidas.push(await postAba('cofre', K.orq, { areas: [] }));
  saidas.push(await postAba('cofre', 'errada', { areas: [] }));
  saidas.push(await call(acaoHandler, { url: '/api/jarvis/paineis', query: { acao: 'paineis' }, key: K.read }));
  const txt = JSON.stringify(saidas) + JSON.stringify([...store.values()]);
  for (const v of Object.values(K)) assert.ok(!txt.includes(v));
});
