// Testes da arquitetura híbrida. Drive e Neon simulados, dados fictícios, chaves de teste.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

const raiz = path.join(__dirname, '..');
const { createDriveMock, montarCofreFicticio } = require('./drive-mock');
const md = require(path.join(raiz, 'lib/sena-hibrido-md'));
const db = require(path.join(raiz, 'lib/sena-hibrido-db'));
const sync = require(path.join(raiz, 'lib/sena-hibrido-sync'));
const handler = require(path.join(raiz, 'api/sena/[acao].js'));
const jarvis = require(path.join(raiz, 'api/jarvis/[acao].js'));

const RAIZ = 'cofre-ficticio-raiz';
const K = {
  read: 'hibrido-leitura-ficticia',
  write: 'hibrido-escrita-ficticia',
  fin: 'hibrido-financeiro-ficticia',
  admin: 'hibrido-admin-ficticia',
  webhook: 'hibrido-webhook-ficticio'
};

const drive = createDriveMock();

function envBase(ativo) {
  Object.assign(process.env, {
    SENA_HIBRIDO_ATIVO: ativo ? '1' : '0',
    SENA_HIBRIDO_PERMITIR_MEMORIA: '1',
    SENA_HIBRIDO_STORE: 'memoria',
    SENA_COFRE_RAIZ_ID: RAIZ,
    SENA_HIBRIDO_READ_KEY: K.read,
    SENA_HIBRIDO_WRITE_KEY: K.write,
    SENA_FINANCEIRO_READ_KEY: K.fin,
    SENA_HIBRIDO_ADMIN_KEY: K.admin,
    SENA_CONFERENCIA_KEY: K.admin,
    SENA_DRIVE_WEBHOOK_TOKEN: K.webhook,
    SENA_DRIVE_WEBHOOK_URL: 'https://exemplo.teste/api/sena/drive-webhook',
    SENA_HIBRIDO_LOCK_MS: '5000'
  });
}

function mkRes() {
  const res = { statusCode: 200, headers: {}, body: '' };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.end = (b) => { res.body = b || ''; res.done = true; };
  return res;
}

async function call(acao, opts) {
  opts = opts || {};
  const req = {
    method: opts.method || 'GET',
    url: '/api/sena/' + acao + (opts.qs || ''),
    query: { acao: acao },
    headers: Object.assign({}, opts.headers || {}, opts.key ? { authorization: 'Bearer ' + opts.key } : {}),
    on: function () {}
  };
  if (opts.body !== undefined) req.body = opts.body;
  const res = mkRes();
  await handler(req, res);
  let json = null;
  try { json = JSON.parse(res.body); } catch (e) {}
  return { code: res.statusCode, json: json, raw: res.body };
}

test.beforeEach(() => {
  envBase(true);
  db.resetDbForTests();
  drive.reset();
  montarCofreFicticio(drive, RAIZ);
  global.__senaDriveMock = drive;
});

test.after(() => {
  delete global.__senaDriveMock;
});

test('desligado por padrão: rotas novas respondem 404', async () => {
  envBase(false);
  const r = await call('saude');
  assert.equal(r.code, 404);
  const j = await call('mensagens', { key: K.read });
  assert.equal(j.code, 404);
});

test('saude do Jarvis antigo continua igual com o híbrido desligado', async () => {
  envBase(false);
  process.env.JARVIS_READ_KEY = 'leitura-ficticia-teste';
  process.env.JARVIS_WRITE_KEY = 'escrita-ficticia-teste';
  const req = { method: 'GET', url: '/api/jarvis/saude', query: { acao: 'saude' }, headers: {}, on: function () {} };
  const res = mkRes();
  await jarvis(req, res);
  const json = JSON.parse(res.body);
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
  assert.ok('armazenamento' in json);
  assert.ok('chaves' in json);
});

test('parser financeiro calcula MRR, a receber e atrasadas; cancelado permanece', () => {
  const texto = fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/2026-01.md'), 'utf8');
  const parsed = md.parseFinanceiro('00-Direcao/Financeiro/2026-01.md', texto);
  assert.equal(parsed.lancamentos.length, 4);
  const cancelado = parsed.lancamentos.find(function (l) { return l.id === 'fin-fic-004'; });
  assert.equal(cancelado.status, 'cancelado');
  const resumo = md.calcularFinanceiro(parsed.lancamentos, Date.parse('2026-01-20T00:00:00Z'));
  assert.equal(resumo.mrr, 2300);
  assert.equal(resumo.a_receber, 800);
  assert.equal(resumo.a_pagar, 120);
  assert.ok(resumo.atrasadas.some(function (a) { return a.id === 'fin-fic-002'; }));
  assert.ok(!resumo.atrasadas.some(function (a) { return a.id === 'fin-fic-004'; }));
});

test('classifica escopo e recusa skill', () => {
  assert.equal(md.classificarArquivo('02-Projetos/Marca-Ficticia-Alfa/CLAUDE.md', { nome: 'CLAUDE.md' }).tipo, 'cliente');
  assert.equal(md.classificarArquivo('.claude/skills/nao-espelhar.md', { nome: 'nao-espelhar.md' }).ok, false);
  assert.equal(md.classificarArquivo('_backup/00-Direcao/Tarefas-Pendentes.md', { nome: 'Tarefas-Pendentes.md' }).inativo, true);
});

test('carga inicial espelha só o escopo e ignora skill', async () => {
  const r = await sync.cargaInicial();
  assert.equal(r.ok, true);
  const store = db.getStore();
  const clientes = await store.listarClientes();
  const tarefas = await store.listarTarefas();
  const fins = await store.listarLancamentos();
  assert.equal(clientes.length, 2);
  assert.ok(clientes.some(function (c) { return c.marca === 'Marca-Ficticia-Alfa' && c.status === 'ativo'; }));
  assert.ok(clientes.some(function (c) { return c.marca === 'Marca-Ficticia-Beta' && c.status === 'inativo'; }));
  assert.ok(tarefas.length >= 2);
  assert.equal(fins.length, 4);
  const arquivos = await store.listarArquivos();
  assert.ok(!arquivos.some(function (a) { return a.file_id === 'file-skill'; }));
});

test('chave de leitura geral não lê financeiro', async () => {
  await sync.cargaInicial();
  const negado = await call('financeiro', { key: K.read });
  assert.equal(negado.code, 401);
  const ok = await call('resumo-financeiro', { key: K.fin });
  assert.equal(ok.code, 200);
  assert.equal(ok.json.resumo.mrr, 2300);
  const clientes = await call('clientes', { key: K.read });
  assert.equal(clientes.code, 200);
});

test('bots gravam e leem mensagens, disparos e respostas com idempotência', async () => {
  const m1 = await call('mensagens', { method: 'POST', key: K.write, body: { id: 'msg-fic-1', bot: 'sdr-sena-v4', texto: 'oi ficticio' } });
  assert.equal(m1.code, 200);
  const m2 = await call('mensagens', { method: 'POST', key: K.write, body: { id: 'msg-fic-1', bot: 'sdr-sena-v4', texto: 'oi ficticio' } });
  assert.equal(m2.json.duplicado, true);
  const d1 = await call('disparos', { method: 'POST', key: K.write, body: { id: 'disp-fic-1', bot: 'sdr-sena-v4', dados: { fila: 1 } } });
  assert.equal(d1.code, 200);
  const r1 = await call('respostas', { method: 'POST', key: K.write, body: { id: 'resp-fic-1', bot: 'sdr-sena-v4', texto: 'resposta ficticia' } });
  assert.equal(r1.code, 200);
  const lista = await call('mensagens', { key: K.read, qs: '?desde=0' });
  assert.equal(lista.json.itens.length, 1);
  const sem = await call('mensagens', { method: 'POST', body: { id: 'x', bot: 'sdr', texto: 'nao' } });
  assert.equal(sem.code, 401);
});

test('webhook autenticado puxa mudança, repetido é idempotente, token errado recusa', async () => {
  await sync.cargaInicial();
  await sync.criarOuRenovarCanal();
  drive.mutate('file-alfa', {
    conteudo: fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/02-Projetos/Marca-Ficticia-Alfa/CLAUDE.md'), 'utf8').replace('cliente_status: ativo', 'cliente_status: inativo'),
    md5Checksum: 'md5-novo-ficticio',
    modifiedTime: '2026-01-16T12:00:00.000Z'
  });
  const headers = {
    'x-goog-channel-id': (await db.getStore().lerCanalAtivo()).id,
    'x-goog-channel-token': K.webhook,
    'x-goog-resource-state': 'change',
    'x-goog-message-number': '7'
  };
  const a = await sync.processarWebhook(headers);
  assert.equal(a.ok, true);
  const clientes = await db.getStore().listarClientes();
  const alfa = clientes.find(function (c) { return c.marca === 'Marca-Ficticia-Alfa'; });
  assert.equal(alfa.status, 'inativo');
  const b = await sync.processarWebhook(headers);
  assert.equal(b.duplicado, true);
  const ruim = await sync.processarWebhook(Object.assign({}, headers, { 'x-goog-channel-token': 'errado' }));
  assert.equal(ruim.status, 401);
});

test('evento fora de ordem não sobrescreve versão mais nova', async () => {
  await sync.cargaInicial();
  const store = db.getStore();
  const driveCli = drive;
  const file = await driveCli.getFile('file-beta');
  file.caminho = '02-Projetos/Marca-Ficticia-Beta/CLAUDE.md';
  file.modifiedTime = '2026-01-20T00:00:00.000Z';
  file.conteudo = (await driveCli.downloadText('file-beta')).replace('inativo', 'ativo');
  await sync.aplicarArquivo(store, driveCli, file, file.caminho, '');
  file.modifiedTime = '2026-01-10T00:00:00.000Z';
  file.conteudo = await driveCli.downloadText('file-beta');
  const r = await sync.aplicarArquivo(store, driveCli, file, file.caminho, '');
  assert.equal(r.foraDeOrdem, true);
  const clientes = await store.listarClientes();
  const beta = clientes.find(function (c) { return c.marca === 'Marca-Ficticia-Beta'; });
  assert.equal(beta.status, 'ativo');
});

test('lixeira, remoção e _backup marcam inativo sem apagar', async () => {
  await sync.cargaInicial();
  const store = db.getStore();
  drive.trash('file-tar');
  await store.salvarEstadoSync({ page_token: '1' });
  await sync.puxarMudancas();
  const arquivos = await store.listarArquivos();
  const tar = arquivos.find(function (a) { return a.file_id === 'file-tar'; });
  assert.equal(tar.ativo, false);
  const tarefas = await store.listarTarefas({ incluirInativos: true });
  assert.ok(tarefas.length >= 2);
  assert.ok(tarefas.every(function (t) { return t.inativo; }));

  drive.mutate('file-fin', { parents: ['pasta-backup'], modifiedTime: '2026-01-18T00:00:00.000Z' });
  // o mock de caminho usa pais; aplicar direto
  const fin = await drive.getFile('file-fin');
  fin.conteudo = await drive.downloadText('file-fin');
  await sync.aplicarArquivo(store, drive, fin, '_backup/00-Direcao/Financeiro/2026-01.md', 'backup');
  const lanc = await store.listarLancamentos({ incluirInativos: true });
  assert.equal(lanc.length, 4);
  assert.ok(lanc.every(function (l) { return l.inativo; }));
});

test('conferência registra dessincronia e não escreve no Drive', async () => {
  await sync.cargaInicial();
  drive.mutate('file-alfa', { md5Checksum: 'md5-diferente-ficticio', modifiedTime: '2026-01-21T00:00:00.000Z' });
  const r = await sync.conferir();
  assert.ok(r.avisos >= 1);
  const avisos = await db.getStore().listarAvisos();
  assert.ok(avisos.some(function (a) { return a.motivo === 'conteudo-diferente' && a.registro_id === 'file-alfa'; }));
  assert.equal(drive.writes(), 0);
  const api = await call('dessincronias', { key: K.read });
  assert.equal(api.code, 200);
  assert.ok(api.json.avisos.length >= 1);
});

test('lock impede duas sincronizações ao mesmo tempo', async () => {
  const store = db.getStore();
  const pegou = await store.adquirirLock('teste-a', 5000);
  assert.equal(pegou, true);
  const r = await sync.cargaInicial();
  assert.equal(r.ocupado, true);
  await store.liberarLock('teste-a');
  const r2 = await sync.cargaInicial();
  assert.equal(r2.ok, true);
});

test('canal de notificação é criado e renovado sem cron', async () => {
  await sync.cargaInicial();
  const a = await call('canal', { method: 'POST', key: K.admin });
  assert.equal(a.code, 200);
  const primeiro = a.json.canal_id;
  const b = await call('canal', { method: 'POST', key: K.admin });
  assert.equal(b.code, 200);
  assert.notEqual(b.json.canal_id, primeiro);
  assert.ok(drive.watchCalls() >= 2);
});

test('migração é aditiva e não contém DELETE nem tabela do dashboard', () => {
  const sql = fs.readFileSync(path.join(raiz, 'migrations/20261226_sena_hibrido.sql'), 'utf8');
  assert.ok(!/DROP TABLE/i.test(sql));
  assert.ok(!/DELETE FROM/i.test(sql));
  assert.ok(!/CREATE TABLE[\s\S]*"Client"/.test(sql));
  assert.ok(!/ALTER TABLE[\s\S]*jarvis_/.test(sql));
  assert.ok(!/CREATE TABLE IF NOT EXISTS jarvis_/.test(sql));
  assert.ok(/sena_cofre_financeiro/.test(sql));
});
