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
  conferencia: 'hibrido-conferencia-ficticia',
  webhook: 'hibrido-webhook-ficticio',
  cron: 'hibrido-cron-ficticio',
  jarvisFin: 'bot-fin-ficticia-teste'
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
    SENA_CONFERENCIA_KEY: K.conferencia,
    SENA_DRIVE_WEBHOOK_TOKEN: K.webhook,
    SENA_DRIVE_WEBHOOK_URL: 'https://exemplo.teste/api/sena/drive-webhook',
    SENA_HIBRIDO_LOCK_MS: '5000',
    SENA_HIBRIDO_AUTOMACAO_ATIVA: '0',
    CRON_SECRET: K.cron,
    JARVIS_BOT_KEY_FINANCEIRO: K.jarvisFin,
    JARVIS_DATABASE_URL: 'postgresql://nao-usar:nao-usar@localhost/dashboard',
    DATABASE_URL: 'postgresql://nao-usar:nao-usar@localhost/dashboard'
  });
  delete process.env.SENA_HIBRIDO_DATABASE_URL;
  delete process.env.SENA_FINANCEIRO_DATABASE_URL;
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
  assert.equal(parsed.lancamentos.find(function (l) { return l.id === 'fin-fic-001'; }).valor, 1500);
  const resumo = md.calcularFinanceiro(parsed.lancamentos, Date.parse('2026-01-20T00:00:00Z'), '2026-01');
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
  assert.equal(fins.length, 5);
  const arquivos = await store.listarArquivos();
  assert.ok(!arquivos.some(function (a) { return a.file_id === 'file-skill'; }));
});

test('chave de leitura geral não lê financeiro', async () => {
  await sync.cargaInicial();
  const negado = await call('financeiro', { key: K.read });
  assert.equal(negado.code, 401);
  const ok = await call('resumo-financeiro', { key: K.fin, qs: '?mes=2026-01' });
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
  assert.equal(lanc.filter(function (l) { return l.file_id === 'file-fin'; }).length, 4);
  assert.ok(lanc.filter(function (l) { return l.file_id === 'file-fin'; }).every(function (l) { return l.inativo; }));
});

test('conferência busca o Drive antes de comparar e não escreve no Drive', async () => {
  await sync.cargaInicial();
  drive.mutate('file-alfa', {
    conteudo: fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/02-Projetos/Marca-Ficticia-Alfa/CLAUDE.md'), 'utf8').replace('cliente_status: ativo', 'cliente_status: inativo'),
    md5Checksum: 'md5-diferente-ficticio',
    modifiedTime: '2026-01-21T00:00:00.000Z'
  });
  const r = await sync.conferir();
  assert.equal(r.ok, true);
  const alfa = (await db.getStore().listarClientes()).find(function (c) { return c.marca === 'Marca-Ficticia-Alfa'; });
  assert.equal(alfa.status, 'inativo');
  assert.equal(drive.writes(), 0);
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

test('canal de notificação é criado e renovado pelo endpoint admin', async () => {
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

test('webhook durante lock não perde a mudança; conferência acusa até sincronizar', async () => {
  await sync.cargaInicial();
  await sync.criarOuRenovarCanal();
  const store = db.getStore();
  assert.equal(await store.adquirirLock('segura-teste', 8000), true);
  drive.mutate('file-alfa', {
    conteudo: fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/02-Projetos/Marca-Ficticia-Alfa/CLAUDE.md'), 'utf8').replace('cliente_status: ativo', 'cliente_status: inativo'),
    md5Checksum: 'md5-concorrente-ficticio',
    modifiedTime: '2026-01-22T12:00:00.000Z'
  });
  const headers = {
    'x-goog-channel-id': (await store.lerCanalAtivo()).id,
    'x-goog-channel-token': K.webhook,
    'x-goog-resource-state': 'change',
    'x-goog-message-number': '11'
  };
  const wh = await sync.processarWebhook(headers);
  assert.equal(wh.ok, true);
  assert.equal((await store.lerEstadoSync()).pending, true);
  const meio = (await store.listarClientes()).find(function (c) { return c.marca === 'Marca-Ficticia-Alfa'; });
  assert.equal(meio.status, 'ativo');
  await store.liberarLock('segura-teste');
  const conf = await sync.conferir();
  assert.equal(conf.ok, true);
  const alfa = (await store.listarClientes()).find(function (c) { return c.marca === 'Marca-Ficticia-Alfa'; });
  assert.equal(alfa.status, 'inativo');
  const repetido = await sync.processarWebhook(headers);
  assert.equal(repetido.ok, true);
  const alfa2 = (await store.listarClientes()).find(function (c) { return c.marca === 'Marca-Ficticia-Alfa'; });
  assert.equal(alfa2.status, 'inativo');
});

test('tarefa e lançamento retirados do arquivo ficam inativos sem apagar', async () => {
  await sync.cargaInicial();
  const store = db.getStore();
  const tarefasAntes = await store.listarTarefas({ incluirInativos: true });
  assert.ok(tarefasAntes.length >= 2);
  const novoTar = fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Tarefas-Pendentes.md'), 'utf8')
    .replace(/- \*\*publicar lote fictício de mensagens\*\*[\s\S]*?origem: teste local\n/, '');
  drive.mutate('file-tar', {
    conteudo: novoTar,
    md5Checksum: 'md5-tarefa-ficticia',
    modifiedTime: '2026-01-23T12:00:00.000Z'
  });
  await store.salvarEstadoSync({ page_token: '1' });
  await sync.puxarMudancas();
  const tarefas = await store.listarTarefas({ incluirInativos: true });
  assert.equal(tarefas.length, tarefasAntes.length);
  assert.ok(tarefas.some(function (t) { return t.inativo && /publicar lote/.test(t.titulo); }));
  assert.ok(tarefas.some(function (t) { return !t.inativo && /revisar o espelho/.test(t.titulo); }));

  const novoFin = fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/2026-01.md'), 'utf8')
    .replace('| fin-fic-002 | 2026-01-08 | Parcela fictícia em aberto | Cliente Ficticio Alfa | receita-recorrente | entrada | 800.00 | 2026-01-12 |  | a_receber | mensal |\n', '');
  drive.mutate('file-fin', {
    conteudo: novoFin,
    md5Checksum: 'md5-fin-ficticio',
    modifiedTime: '2026-01-23T13:00:00.000Z'
  });
  await sync.puxarMudancas();
  const lanc = await store.listarLancamentos({ incluirInativos: true });
  const sumido = lanc.find(function (l) { return l.id === 'fin-fic-002'; });
  assert.ok(sumido);
  assert.equal(sumido.inativo, true);
  assert.equal(sumido.inativo_motivo, 'ausente-no-arquivo');
});

test('MRR usa só o mês de referência e não soma janeiro com fevereiro', () => {
  const jan = md.parseFinanceiro('00-Direcao/Financeiro/2026-01.md', fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/2026-01.md'), 'utf8'));
  const fev = md.parseFinanceiro('00-Direcao/Financeiro/2026-02.md', fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/2026-02.md'), 'utf8'));
  const todos = jan.lancamentos.concat(fev.lancamentos);
  assert.equal(md.calcularFinanceiro(todos, Date.parse('2026-01-20T12:00:00Z'), '2026-01').mrr, 2300);
  assert.equal(md.calcularFinanceiro(todos, Date.parse('2026-02-20T12:00:00Z'), '2026-02').mrr, 1500);
});

test('valor brasileiro, tipo inválido e atraso no fuso America/Fortaleza', () => {
  assert.equal(md.numero('1.500,00').valor, 1500);
  assert.equal(md.numero('R$ 1.500,00').valor, 1500);
  const ruim = md.parseFinanceiro('00-Direcao/Financeiro/2026-03.md', [
    '---', 'tipo: fluxo-caixa', 'mes: 2026-03', '---', '',
    '| id | data | descricao | cliente_fornecedor | categoria | tipo | valor | vencimento | data_pagamento | status | recorrencia |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    '| fin-ruim | 2026-03-01 | x | y | z |  | abc | 2026-03-02 |  | a_receber | mensal |'
  ].join('\n'));
  assert.equal(ruim.lancamentos[0].tipo, '');
  assert.equal(ruim.lancamentos[0].valor, null);
  assert.equal(ruim.lancamentos[0].invalido, true);
  const resumo = md.calcularFinanceiro(ruim.lancamentos, Date.parse('2026-03-10T12:00:00Z'), '2026-03');
  assert.equal(resumo.mrr, 0);
  assert.equal(resumo.a_receber, 0);
  assert.ok(resumo.invalidos.length >= 1);

  const aberto = [{
    id: 'fin-fuso', tipo: 'entrada', valor: 10, vencimento: '2026-01-12',
    data_pagamento: '', status: 'a_receber', recorrencia: 'nenhuma', mes: '2026-01'
  }];
  const aindaDia12 = md.calcularFinanceiro(aberto, Date.parse('2026-01-13T02:30:00Z'), '2026-01');
  assert.equal(aindaDia12.hoje, '2026-01-12');
  assert.equal(aindaDia12.atrasadas.length, 0);
  const jaDia13 = md.calcularFinanceiro(aberto, Date.parse('2026-01-13T04:00:00Z'), '2026-01');
  assert.equal(jaDia13.hoje, '2026-01-13');
  assert.equal(jaDia13.atrasadas.length, 1);
});

test('chave de conferência não vira admin; chave do Jarvis Financeiro não grava IA', async () => {
  const carga = await call('carga', { method: 'POST', key: K.conferencia });
  assert.equal(carga.code, 401);
  const canal = await call('canal', { method: 'POST', key: K.conferencia });
  assert.equal(canal.code, 401);
  const conf = await call('conferencia', { method: 'POST', key: K.conferencia });
  assert.equal(conf.code, 200);
  const jarvis = await call('mensagens', { method: 'POST', key: K.jarvisFin, body: { id: 'msg-x', bot: 'financeiro', texto: 'nao deve gravar' } });
  assert.equal(jarvis.code, 401);
  const finJarvis = await call('financeiro', { key: K.jarvisFin });
  assert.equal(finJarvis.code, 401);
});

test('cron fica inerte sem automação e sem CRON_SECRET recusa', async () => {
  const sem = await call('cron-canal', { method: 'GET' });
  assert.equal(sem.code, 401);
  const off = await call('cron-canal', { method: 'GET', key: K.cron });
  assert.equal(off.code, 200);
  assert.equal(off.json.executado, false);
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '1';
  await sync.cargaInicial();
  const on = await call('cron-conferencia', { method: 'GET', key: K.cron });
  assert.equal(on.code, 200);
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '0';
});

async function esperarListaBloqueada() {
  for (let i = 0; i < 80; i++) {
    if (drive.listaEstaBloqueada()) return;
    await new Promise(function (resolve) { setTimeout(resolve, 10); });
  }
  throw new Error('a lista do Drive nao bloqueou');
}

function cabecalhosWebhook(canalId, numero) {
  return {
    'x-goog-channel-id': canalId,
    'x-goog-channel-token': K.webhook,
    'x-goog-resource-state': 'change',
    'x-goog-message-number': String(numero)
  };
}

test('aviso durante a conferência aplica a mudança do Drive', async () => {
  await sync.cargaInicial();
  await sync.criarOuRenovarCanal();
  const canalId = (await db.getStore().lerCanalAtivo()).id;
  drive.segurarLista();
  const rodando = sync.conferir();
  await esperarListaBloqueada();
  drive.mutate('file-alfa', {
    conteudo: fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/02-Projetos/Marca-Ficticia-Alfa/CLAUDE.md'), 'utf8').replace('cliente_status: ativo', 'cliente_status: inativo'),
    md5Checksum: 'md5-durante-conferencia',
    modifiedTime: '2026-01-24T12:00:00.000Z'
  });
  const wh = await sync.processarWebhook(cabecalhosWebhook(canalId, 21));
  assert.equal(wh.ok, true);
  drive.liberarLista();
  const conf = await rodando;
  assert.equal(conf.ok, true);
  const alfa = (await db.getStore().listarClientes()).find(function (c) { return c.marca === 'Marca-Ficticia-Alfa'; });
  assert.equal(alfa.status, 'inativo');
  assert.equal((await db.getStore().lerEstadoSync()).pending, false);
});

test('aviso durante a carga inicial aplica a mudança do Drive', async () => {
  await sync.criarOuRenovarCanal();
  const canalId = (await db.getStore().lerCanalAtivo()).id;
  drive.segurarLista();
  const rodando = sync.cargaInicial();
  await esperarListaBloqueada();
  drive.mutate('file-beta', {
    conteudo: fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/02-Projetos/Marca-Ficticia-Beta/CLAUDE.md'), 'utf8').replace('cliente_status: inativo', 'cliente_status: ativo'),
    md5Checksum: 'md5-durante-carga',
    modifiedTime: '2026-01-24T13:00:00.000Z'
  });
  const wh = await sync.processarWebhook(cabecalhosWebhook(canalId, 22));
  assert.equal(wh.ok, true);
  drive.liberarLista();
  const carga = await rodando;
  assert.equal(carga.ok, true);
  const beta = (await db.getStore().listarClientes()).find(function (c) { return c.marca === 'Marca-Ficticia-Beta'; });
  assert.equal(beta.status, 'ativo');
});

test('conferência diária recupera mudança que ficou sem aplicar', async () => {
  await sync.cargaInicial();
  drive.mutate('file-alfa', {
    conteudo: fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/02-Projetos/Marca-Ficticia-Alfa/CLAUDE.md'), 'utf8').replace('cliente_status: ativo', 'cliente_status: inativo'),
    md5Checksum: 'md5-recuperacao-ficticia',
    modifiedTime: '2026-01-25T12:00:00.000Z'
  });
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '1';
  const r = await call('cron-conferencia', { method: 'GET', key: K.cron });
  assert.equal(r.code, 200);
  const alfa = (await db.getStore().listarClientes()).find(function (c) { return c.marca === 'Marca-Ficticia-Alfa'; });
  assert.equal(alfa.status, 'inativo');
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '0';
});

test('formato Caixa Sena distingue null de ausente, escapa pipe e gera ocorrências', () => {
  const caixa = require(path.join(raiz, 'lib/sena-hibrido-caixa'));
  const out = fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/caixa/2026-10.md'), 'utf8');
  const nov = fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/caixa/2026-11.md'), 'utf8');
  const a = md.parseFinanceiro('00-Direcao/Financeiro/2026-10.md', out);
  const b = md.parseFinanceiro('00-Direcao/Financeiro/2026-11.md', nov);
  assert.equal(a.formato, 'caixa');
  const cad = a.cadastros.find(function (c) { return c.id === 'teste_1'; });
  assert.equal(cad.campos.to.ausente, true);
  assert.equal(cad.campos.conta.valor, 'pj');
  const aj = a.ajustes.find(function (x) { return x.chave === 'teste_1@2026-10-10'; });
  assert.equal(aj.campos.amount.ausente, true);
  assert.equal(aj.campos.sure.nulo, true);
  assert.equal(aj.campos.sure.valor, null);
  const pipe = a.cadastros.find(function (c) { return c.id === 'teste_pipe'; });
  assert.equal(pipe.campos.desc.valor, 'Item com | no texto');
  assert.equal(a.estado.dados.v, 3);
  assert.equal(a.estado.dados.itemCount, 6);
  const ocs = caixa.gerarOcorrencias(a.cadastros.concat(b.cadastros), a.ajustes.concat(b.ajustes), '2026-12');
  const outNov = ocs.find(function (o) { return o.id === 'teste_1@2026-11-10'; });
  const outOut = ocs.find(function (o) { return o.id === 'teste_1@2026-10-10'; });
  assert.ok(outOut && outNov);
  assert.notEqual(outOut.id, outNov.id);
  assert.equal(outOut.status_caixa, 'paid');
  assert.equal(outOut.data, '2026-10-11');
  assert.equal(outNov.valor, 1100);
  const resumoOut = md.calcularFinanceiro(ocs, Date.parse('2026-10-20T12:00:00Z'), '2026-10');
  assert.equal(resumoOut.mrr, 1400);
  assert.ok(resumoOut.contas_ausentes_no_mrr.indexOf('teste_sem') !== -1);
  assert.ok(resumoOut.recorrencias_futuras.some(function (f) { return f.id === 'teste_futuro'; }));
  assert.equal(resumoOut.a_pagar_por_conta.pf, 200);
  const resumoNov = md.calcularFinanceiro(ocs, Date.parse('2026-11-20T12:00:00Z'), '2026-11');
  assert.equal(resumoNov.mrr, 1500);
  assert.equal(resumoNov.a_receber_por_conta.pj >= 1100, true);
});

test('espelho do Caixa Sena fica no acesso financeiro e a conferência compara cadastro', async () => {
  const out = fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/caixa/2026-10.md'), 'utf8');
  drive.add({
    id: 'file-caixa-out',
    name: '2026-10.md',
    mimeType: 'text/markdown',
    parents: ['pasta-fin'],
    conteudo: out,
    md5Checksum: 'md5-caixa-out',
    modifiedTime: '2026-10-01T12:00:00.000Z'
  });
  await sync.cargaInicial();
  const store = db.getStore();
  const bruto = await store.listarFinanceiroBruto({ incluirInativos: true });
  assert.ok(bruto.some(function (x) { return x.especie === 'cadastro' && x.id === 'teste_1' && x.campos.to.ausente === true; }));
  assert.ok(bruto.some(function (x) { return x.especie === 'ajuste' && x.chave === 'teste_1@2026-10-10' && x.campos.sure && x.campos.sure.nulo === true; }));
  assert.ok(bruto.some(function (x) { return x.especie === 'estado' && x.dados && x.dados.v === 3; }));
  const negado = await call('financeiro', { key: K.read });
  assert.equal(negado.code, 401);
  const ok = await call('financeiro', { key: K.fin });
  assert.equal(ok.code, 200);
  assert.ok(ok.json.cadastros.length >= 1);
  const avisosGerais = await call('dessincronias', { key: K.read });
  assert.ok(!(avisosGerais.json.avisos || []).some(function (a) { return a.tipo === 'financeiro'; }));

  drive.mutate('file-caixa-out', {
    conteudo: out.replace('"teste_1"', '"teste_1"'),
    md5Checksum: 'md5-caixa-out',
    modifiedTime: '2026-10-02T12:00:00.000Z'
  });
  const semMudanca = await sync.conferir();
  assert.equal(semMudanca.ok, true);

  const alterado = out.replace('1000', '1001');
  drive.mutate('file-caixa-out', {
    conteudo: alterado,
    md5Checksum: 'md5-caixa-alterado',
    modifiedTime: '2026-10-03T12:00:00.000Z'
  });
  await store.upsertArquivo({
    file_id: 'file-caixa-out',
    caminho: '00-Direcao/Financeiro/2026-10.md',
    tipo: 'financeiro',
    nome: '2026-10.md',
    md5: 'md5-caixa-out',
    modified_time: '2026-10-01T12:00:00.000Z',
    ativo: true,
    conteudo_hash: 'hash-antigo'
  });
  const conf = await sync.conferir();
  assert.equal(conf.ok, true);
  const cad = (await store.listarFinanceiroBruto({ incluirInativos: true })).find(function (x) { return x.id === 'teste_1'; });
  assert.equal(cad.campos.amount.valor, 1001);
});

test('Raíssa cai na sexta e o complemento mensal respeita o mínimo', () => {
  const caixa = require(path.join(raiz, 'lib/sena-hibrido-caixa'));
  assert.equal(caixa.sextaEmOuDepois('2026-10-31'), '2026-11-06');
  assert.equal(caixa.sextaEmOuDepois('2026-10-30'), '2026-10-30');
  const cadastros = [{
    id: 'repasse_raissa',
    campos: {
      amount: { valor: 400 },
      tipo: { valor: 'out' },
      cat: { valor: 'equipe' },
      desc: { valor: 'Repasse fictício' },
      rec: { valor: false },
      from: { valor: '2026-10-31' },
      raissa: { valor: true },
      active: { valor: true },
      conta: { valor: 'pj' },
      client: { valor: 'Raíssa fictícia' }
    }
  }, {
    id: 'repasse_comum',
    campos: {
      amount: { valor: 50 },
      tipo: { valor: 'out' },
      cat: { valor: 'software' },
      desc: { valor: 'Fornecedor fictício' },
      rec: { valor: false },
      from: { valor: '2026-10-31' },
      raissa: { ausente: true },
      active: { valor: true },
      conta: { valor: 'pj' }
    }
  }];
  const semAjuste = caixa.gerarOcorrencias(cadastros, [], '2026-12', {
    mesAtual: '2026-10',
    settings: { minRaissa: 1000, raissaPagoNov: 0 }
  });
  const raissa = semAjuste.find(function (o) { return o.id === 'repasse_raissa@2026-10-31'; });
  const comum = semAjuste.find(function (o) { return o.id === 'repasse_comum@2026-10-31'; });
  assert.equal(raissa.data, '2026-11-06');
  assert.equal(raissa.data_original, '2026-10-31');
  assert.equal(raissa.mes, '2026-11');
  assert.equal(comum.data, '2026-10-31');
  const comData = caixa.gerarOcorrencias(cadastros, [{
    id: 'ajuste:repasse_raissa@2026-10-31',
    chave: 'repasse_raissa@2026-10-31',
    campos: { date: { valor: '2026-11-02' }, amount: { ausente: true }, status: { ausente: true } }
  }], '2026-12');
  assert.equal(comData.find(function (o) { return o.id === 'repasse_raissa@2026-10-31'; }).data, '2026-11-02');

  const topOut = semAjuste.find(function (o) { return o.id === 'topup@2026-10'; });
  assert.ok(topOut);
  assert.equal(topOut.cadastro_id, 'topup');
  assert.equal(topOut.tipo, 'saida');
  assert.equal(topOut.categoria, 'equipe');
  assert.equal(topOut.valor, 1000);
  assert.equal(topOut.data, '2026-11-01');
  assert.equal(topOut.vencimento, '2026-11-01');
  const topNov = semAjuste.find(function (o) { return o.id === 'topup@2026-11'; });
  assert.equal(topNov.valor, 600);

  const comNov = caixa.gerarOcorrencias(cadastros, [], '2026-12', {
    mesAtual: '2026-11',
    settings: { minRaissa: 1000, raissaPagoNov: 150 }
  });
  assert.equal(comNov.find(function (o) { return o.id === 'topup@2026-11'; }).valor, 450);

  const ajustado = caixa.gerarOcorrencias(cadastros, [{
    id: 'ajuste:topup@2026-10',
    chave: 'topup@2026-10',
    campos: { amount: { valor: 10 }, date: { valor: '2026-11-03' }, status: { valor: 'paid' } }
  }], '2026-12', { mesAtual: '2026-10', settings: { minRaissa: 1000 } });
  const topAj = ajustado.find(function (o) { return o.id === 'topup@2026-10'; });
  assert.equal(topAj.valor, 10);
  assert.equal(topAj.data, '2026-11-03');
  assert.equal(topAj.status_caixa, 'paid');

  const coberto = caixa.gerarOcorrencias(cadastros, [], '2026-12', {
    mesAtual: '2026-10',
    settings: { minRaissa: 0.003 }
  });
  assert.equal(coberto.some(function (o) { return o.id === 'topup@2026-10'; }), false);
});

test('formatos financeiros misturados geram aviso e não somam juntos', () => {
  const legado = md.parseFinanceiro(
    '00-Direcao/Financeiro/2026-01.md',
    fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/2026-01.md'), 'utf8')
  );
  const caixaParsed = md.parseFinanceiro(
    '00-Direcao/Financeiro/2026-10.md',
    fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/caixa/2026-10.md'), 'utf8')
  );
  const caixaLib = require(path.join(raiz, 'lib/sena-hibrido-caixa'));
  const ocs = caixaLib.gerarOcorrencias(caixaParsed.cadastros, caixaParsed.ajustes, '2026-10');
  const resumo = md.calcularFinanceiro(legado.lancamentos.concat(ocs), Date.parse('2026-10-20T12:00:00Z'), '2026-10');
  assert.equal(resumo.coexistencia_legado, true);
  assert.equal(resumo.mrr, 1400);
  assert.match(resumo.aviso, /prevalece/);
});

test('conferência acusa alteração só no Neon e formatos misturados, sem apagar', async () => {
  await sync.cargaInicial();
  const store = db.getStore();
  const antes = (await store.listarLancamentos({ incluirInativos: true })).find(function (l) { return l.id === 'fin-fic-002'; });
  assert.ok(antes);
  antes.valor = 1;
  antes.status = 'pago';
  await store.upsertLancamento(antes);
  const conf = await sync.conferir();
  assert.equal(conf.ok, true);
  const avisos = await store.listarAvisos();
  assert.ok(avisos.some(function (a) { return a.motivo === 'alterado-somente-no-neon' && a.registro_id === 'fin-fic-002'; }));
  const depois = (await store.listarLancamentos({ incluirInativos: true })).find(function (l) { return l.id === 'fin-fic-002'; });
  assert.equal(depois.valor, 1);
  assert.equal(depois.inativo, false);

  const out = fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/caixa/2026-10.md'), 'utf8');
  drive.add({
    id: 'file-caixa-mistura',
    name: '2026-10.md',
    mimeType: 'text/markdown',
    parents: ['pasta-fin'],
    conteudo: out,
    md5Checksum: 'md5-caixa-mistura',
    modifiedTime: '2026-10-01T12:00:00.000Z'
  });
  await sync.cargaInicial();
  await sync.conferir();
  const avisos2 = await store.listarAvisos();
  assert.ok(avisos2.some(function (a) { return a.motivo === 'formatos-misturados'; }));
  const resumo = await call('resumo-financeiro', { key: K.fin, qs: '?mes=2026-10' });
  assert.equal(resumo.code, 200);
  assert.equal(resumo.json.resumo.coexistencia_legado, true);
  assert.equal(resumo.json.resumo.mrr, 1400);
});

test('MRR usa o mês do vencimento original quando o ajuste muda a data de mês', () => {
  const caixa = require(path.join(raiz, 'lib/sena-hibrido-caixa'));
  const cadastros = [{
    id: 'mensal_fic',
    campos: {
      amount: { valor: 1000 },
      tipo: { valor: 'in' },
      cat: { valor: 'clientes' },
      desc: { valor: 'Mensalidade fictícia' },
      rec: { valor: true },
      day: { valor: 25 },
      from: { valor: '2026-11-25' },
      active: { valor: true },
      conta: { valor: 'pj' },
      client: { valor: 'Cliente fictício' }
    }
  }];
  const ajustes = [{
    id: 'ajuste:mensal_fic@2026-11-25',
    chave: 'mensal_fic@2026-11-25',
    campos: {
      date: { valor: '2026-12-04' },
      amount: { ausente: true },
      status: { valor: 'open' }
    }
  }];
  const ocs = caixa.gerarOcorrencias(cadastros, ajustes, '2026-12');
  const nov = ocs.find(function (o) { return o.id === 'mensal_fic@2026-11-25'; });
  const dez = ocs.find(function (o) { return o.id === 'mensal_fic@2026-12-25'; });
  assert.equal(nov.data_original, '2026-11-25');
  assert.equal(nov.data, '2026-12-04');
  assert.equal(nov.mes, '2026-12');
  assert.equal(dez.data_original, '2026-12-25');
  const resumoNov = md.calcularFinanceiro(ocs, Date.parse('2026-11-20T12:00:00Z'), '2026-11');
  const resumoDez = md.calcularFinanceiro(ocs, Date.parse('2026-12-10T12:00:00Z'), '2026-12');
  assert.equal(resumoNov.mrr, 1000);
  assert.equal(resumoDez.mrr, 1000);
  assert.equal(resumoNov.a_receber, 0);
  assert.equal(resumoDez.a_receber, 2000);
});

function jsonCaixaFicticio() {
  return fs.readFileSync(path.join(raiz, 'exemplos/cofre-ficticio/00-Direcao/Financeiro/caixa-completo-ficticio.json'), 'utf8');
}

test('JSON bruto do Caixa Sena lê o caixa completo com PF e PJ', () => {
  const parsed = md.parseFinanceiro('00-Direcao/Financeiro/2026-12.md', jsonCaixaFicticio());
  assert.equal(parsed.formato, 'caixa');
  assert.equal(parsed.completo, true);
  assert.equal(parsed.cadastros.length, 3);
  assert.equal(parsed.ajustes.length, 2);
  assert.equal(parsed.cadastros.find(function (c) { return c.id === 'cx-pf-retirada'; }).campos.conta.valor, 'pf');
  assert.equal(parsed.cadastros.find(function (c) { return c.id === 'cx-pj-mensal'; }).campos.conta.valor, 'pj');
  const caixaLib = require(path.join(raiz, 'lib/sena-hibrido-caixa'));
  const ocs = caixaLib.gerarOcorrencias(parsed.cadastros, parsed.ajustes, '2026-12', { settings: parsed.estado.dados.settings, mesAtual: '2026-12' });
  const mensal = ocs.find(function (o) { return o.id === 'cx-pj-mensal@2026-12-10'; });
  assert.equal(mensal.status_caixa, 'paid');
  assert.equal(mensal.data, '2026-12-11');
  const resumo = md.calcularFinanceiro(ocs, Date.parse('2026-12-20T12:00:00Z'), '2026-12');
  assert.equal(resumo.mrr, 1500);
  assert.equal(resumo.a_pagar_por_conta.pf, 200);
});

test('JSON completo coexiste com Markdown mensal sem duplicar nem perder o caixa', async () => {
  drive.mutate('file-fin', {
    conteudo: jsonCaixaFicticio(),
    md5Checksum: 'md5-json-caixa-ficticio',
    modifiedTime: '2026-12-02T12:00:00.000Z'
  });
  await sync.cargaInicial();
  const store = db.getStore();
  const bruto = await store.listarFinanceiroBruto({ incluirInativos: true });
  const cadastros = bruto.filter(function (x) { return x.especie === 'cadastro' && !x.inativo; });
  assert.equal(cadastros.length, 3);
  assert.ok(cadastros.every(function (c) { return c.file_id === 'file-fin'; }));
  const legado = (await store.listarLancamentos({ incluirInativos: true })).filter(function (l) { return l.id === 'fin-fic-101'; });
  assert.equal(legado.length, 1);
  assert.equal(legado[0].inativo, false);
  const ocorrencias = bruto.filter(function (x) { return x.especie === 'ocorrencia' && !x.inativo; });
  assert.ok(ocorrencias.some(function (o) { return o.id === 'cx-pj-mensal@2026-12-10'; }));
  assert.ok(ocorrencias.some(function (o) { return String(o.id).indexOf('cx-pf-retirada@') === 0; }));
  const resumo = await call('resumo-financeiro', { key: K.fin, qs: '?mes=2026-12' });
  assert.equal(resumo.code, 200);
  assert.equal(resumo.json.resumo.mrr, 1500);
  assert.equal(resumo.json.resumo.coexistencia_legado, true);
  const geral = await call('financeiro', { key: K.read });
  assert.equal(geral.code, 401);
});

test('formato financeiro inválido preserva dados anteriores e gera aviso', async () => {
  drive.mutate('file-fin', {
    conteudo: jsonCaixaFicticio(),
    md5Checksum: 'md5-json-antes-invalido',
    modifiedTime: '2026-12-03T12:00:00.000Z'
  });
  await sync.cargaInicial();
  const store = db.getStore();
  const antes = (await store.listarFinanceiroBruto({ incluirInativos: true })).filter(function (x) { return x.especie === 'cadastro' && !x.inativo; });
  assert.equal(antes.length, 3);
  drive.mutate('file-fin', {
    conteudo: '{ isto nao e um caixa valido',
    md5Checksum: 'md5-json-invalido',
    modifiedTime: '2026-12-04T12:00:00.000Z'
  });
  await store.salvarEstadoSync({ page_token: '1' });
  await sync.puxarMudancas();
  const depois = (await store.listarFinanceiroBruto({ incluirInativos: true })).filter(function (x) { return x.especie === 'cadastro' && !x.inativo; });
  assert.equal(depois.length, 3);
  const avisos = await store.listarAvisos();
  assert.ok(avisos.some(function (a) { return a.motivo === 'formato-financeiro-invalido'; }));
  const ocorrencias = (await store.listarFinanceiroBruto({ incluirInativos: true })).filter(function (x) { return x.especie === 'ocorrencia' && !x.inativo; });
  assert.ok(ocorrencias.length >= 1);
});

test('tarefas de hash, cópia aninhada e rótulos não ficam ativas', async () => {
  const hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  drive.add({ id: 'pasta-hash', name: hash, mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-proj'], conteudo: '' });
  drive.add({ id: 'pasta-hash-proj', name: '02-Projetos', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-hash'], conteudo: '' });
  drive.add({ id: 'pasta-hash-marca', name: 'Agendeasy', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-hash-proj'], conteudo: '' });
  drive.add({ id: 'pasta-hash-dir', name: '00-Direcao', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-hash-marca'], conteudo: '' });
  drive.add({
    id: 'file-tar-hash',
    name: 'Tarefas-Pendentes.md',
    mimeType: 'text/markdown',
    parents: ['pasta-hash-dir'],
    conteudo: '# copia\n\n- **revisar o espelho fictício do Cofre**\n',
    md5Checksum: 'md5-tar-hash',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  drive.add({ id: 'pasta-as', name: 'AS-Conexoes', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-proj'], conteudo: '' });
  drive.add({ id: 'pasta-as-nested', name: 'AS-Conexoes', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-as'], conteudo: '' });
  drive.add({ id: 'pasta-as-dir', name: '00-Direcao', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-as-nested'], conteudo: '' });
  drive.add({
    id: 'file-tar-as',
    name: 'Tarefas-Pendentes.md',
    mimeType: 'text/markdown',
    parents: ['pasta-as-dir'],
    conteudo: [
      '# tarefas',
      '',
      '- **ligar o cliente fictício AS**',
      '- **retorno:**',
      '- **texto completo enviado:**',
      '- **microtarefas registradas:**'
    ].join('\n'),
    md5Checksum: 'md5-tar-as',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  drive.add({ id: 'pasta-as-real', name: 'Site', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-as'], conteudo: '' });
  drive.add({ id: 'pasta-as-real-dir', name: '00-Direcao', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-as-real'], conteudo: '' });
  drive.add({
    id: 'file-tar-as-real',
    name: 'Tarefas-Pendentes.md',
    mimeType: 'text/markdown',
    parents: ['pasta-as-real-dir'],
    conteudo: '# tarefas\n\n- **ligar o cliente fictício AS**\n',
    md5Checksum: 'md5-tar-as-real',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  await sync.cargaInicial();
  const store = db.getStore();
  const ativas = await store.listarTarefas();
  assert.ok(!ativas.some(function (t) { return /retorno:|texto completo enviado:|microtarefas registradas:/.test(t.titulo); }));
  const as = ativas.filter(function (t) { return t.titulo === 'ligar o cliente fictício AS'; });
  assert.equal(as.length, 1);
  assert.equal(as[0].caminho, '02-Projetos/AS-Conexoes/Site/00-Direcao/Tarefas-Pendentes.md');
  const arquivos = await store.listarArquivos();
  assert.ok(!arquivos.some(function (a) { return a.file_id === 'file-tar-hash' && a.ativo; }));

  await store.upsertTarefa({
    id: 'tar-duplicata-antiga',
    file_id: 'file-tar-as',
    titulo: 'ligar o cliente fictício AS',
    status: 'aberta',
    caminho: '02-Projetos/AS-Conexoes/AS-Conexoes/00-Direcao/Tarefas-Pendentes.md',
    inativo: false
  });
  const corr = await sync.corrigirDados();
  assert.equal(corr.ok, true);
  const depois = await store.listarTarefas();
  assert.equal(depois.filter(function (t) { return t.titulo === 'ligar o cliente fictício AS'; }).length, 1);
  const todas = await store.listarTarefas({ incluirInativos: true });
  assert.ok(todas.some(function (t) { return t.id === 'tar-duplicata-antiga' && t.inativo; }));
});

test('mesmo título em duas marcas permanece ativo nas duas', async () => {
  drive.add({ id: 'pasta-alfa-proj', name: 'Oferta-Teste', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-alfa'], conteudo: '' });
  drive.add({ id: 'pasta-alfa-dir', name: '00-Direcao', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-alfa-proj'], conteudo: '' });
  drive.add({
    id: 'file-tar-alfa-proj',
    name: 'Tarefas-Pendentes.md',
    mimeType: 'text/markdown',
    parents: ['pasta-alfa-dir'],
    conteudo: '# tarefas\n\n- **Enviar proposta fictícia**\n',
    md5Checksum: 'md5-tar-alfa-proj',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  drive.add({ id: 'pasta-beta-proj', name: 'Conteudo-Teste', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-beta'], conteudo: '' });
  drive.add({ id: 'pasta-beta-dir', name: '00-Direcao', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-beta-proj'], conteudo: '' });
  drive.add({
    id: 'file-tar-beta-proj',
    name: 'Tarefas-Pendentes.md',
    mimeType: 'text/markdown',
    parents: ['pasta-beta-dir'],
    conteudo: '# tarefas\n\n- **Enviar proposta fictícia**\n',
    md5Checksum: 'md5-tar-beta-proj',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  await sync.cargaInicial();
  const store = db.getStore();
  const ativas = (await store.listarTarefas()).filter(function (t) { return t.titulo === 'Enviar proposta fictícia'; });
  assert.equal(ativas.length, 2);
  assert.ok(ativas.some(function (t) { return /Marca-Ficticia-Alfa/.test(t.caminho); }));
  assert.ok(ativas.some(function (t) { return /Marca-Ficticia-Beta/.test(t.caminho); }));

  const beta = ativas.find(function (t) { return /Marca-Ficticia-Beta/.test(t.caminho); });
  beta.inativo = true;
  beta.inativo_motivo = 'duplicata-ou-copia';
  await store.upsertTarefa(beta);
  const corr = await sync.corrigirDados();
  assert.equal(corr.concluido, true);
  const depois = (await store.listarTarefas()).filter(function (t) { return t.titulo === 'Enviar proposta fictícia'; });
  assert.equal(depois.length, 2);
});

test('índice Pendencias-por-Responsavel só inativa repetição desse arquivo', async () => {
  drive.add({
    id: 'file-indice',
    name: 'Pendencias-por-Responsavel.md',
    mimeType: 'text/markdown',
    parents: ['pasta-00'],
    conteudo: [
      '# índice fictício',
      '',
      '- **revisar o espelho fictício do Cofre**',
      '- **tarefa exclusiva do índice fictício**'
    ].join('\n'),
    md5Checksum: 'md5-indice',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  drive.add({ id: 'pasta-alfa-proj2', name: 'Oferta-Teste', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-alfa'], conteudo: '' });
  drive.add({ id: 'pasta-alfa-dir2', name: '00-Direcao', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-alfa-proj2'], conteudo: '' });
  drive.add({
    id: 'file-tar-alfa-orig',
    name: 'Tarefas-Pendentes.md',
    mimeType: 'text/markdown',
    parents: ['pasta-alfa-dir2'],
    conteudo: '# tarefas\n\n- **revisar o espelho fictício do Cofre**\n',
    md5Checksum: 'md5-tar-alfa-orig',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  await sync.cargaInicial();
  const store = db.getStore();
  const ativas = await store.listarTarefas();
  const originais = ativas.filter(function (t) { return t.titulo === 'revisar o espelho fictício do Cofre'; });
  assert.ok(originais.some(function (t) { return t.caminho === '00-Direcao/Tarefas-Pendentes.md'; }));
  assert.ok(originais.some(function (t) { return /Marca-Ficticia-Alfa/.test(t.caminho); }));
  assert.ok(!originais.some(function (t) { return t.caminho === '00-Direcao/Pendencias-por-Responsavel.md'; }));
  assert.ok(ativas.some(function (t) { return t.titulo === 'tarefa exclusiva do índice fictício' && t.caminho === '00-Direcao/Pendencias-por-Responsavel.md'; }));
  const indice = (await store.listarTarefas({ incluirInativos: true })).find(function (t) {
    return t.caminho === '00-Direcao/Pendencias-por-Responsavel.md' && t.titulo === 'revisar o espelho fictício do Cofre';
  });
  assert.equal(indice.inativo, true);
  assert.equal(indice.inativo_motivo, 'repeticao-no-indice');
});

test('carga não baixa nem guarda conteúdo fora do escopo', async () => {
  drive.add({
    id: 'file-fora',
    name: 'notas.txt',
    mimeType: 'text/plain',
    parents: ['pasta-00'],
    conteudo: 'conteudo fora do escopo ficticio',
    md5Checksum: 'md5-fora',
    modifiedTime: '2026-01-15T12:00:00.000Z'
  });
  const baixados = [];
  const original = drive.downloadText.bind(drive);
  drive.downloadText = async function (fileId) {
    baixados.push(fileId);
    return original(fileId);
  };
  await sync.cargaInicial();
  assert.ok(baixados.indexOf('file-fora') === -1);
  const trabalho = await db.getStore().lerTrabalho();
  const salvo = JSON.stringify(trabalho || {});
  assert.ok(salvo.indexOf('conteudo fora do escopo ficticio') === -1);
  assert.ok(!(trabalho.arquivos || []).some(function (a) { return a.id === 'file-fora' || a.conteudo; }));
  drive.downloadText = original;
});

test('correção retoma dentro do limite e a conferência diária continua sozinha', async () => {
  await sync.cargaInicial();
  process.env.SENA_HIBRIDO_PASSOS_MAX = '1';
  const primeira = await sync.corrigirDados();
  assert.equal(primeira.concluido, false);
  assert.equal(primeira.continuar, true);
  let corr = primeira;
  let voltas = 1;
  while (!corr.concluido && voltas < 30) {
    corr = await sync.corrigirDados();
    voltas += 1;
  }
  assert.equal(corr.concluido, true);
  assert.ok(voltas > 1);

  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '1';
  process.env.SENA_HIBRIDO_PASSOS_MAX = '1';
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://exemplo.teste/api/sena/cron-conferencia';
  const fetchOrig = global.fetch;
  let continuacoes = 0;
  global.fetch = async function (url, opts) {
    continuacoes += 1;
    assert.equal(String(url), 'https://exemplo.teste/api/sena/cron-conferencia');
    assert.equal(opts.headers.Authorization, 'Bearer ' + K.cron);
    assert.equal(opts.redirect, 'manual');
    const req = {
      method: 'GET',
      url: '/api/sena/cron-conferencia',
      query: { acao: 'cron-conferencia' },
      headers: { authorization: 'Bearer ' + K.cron },
      on: function () {}
    };
    const res = mkRes();
    await handler(req, res);
    await sync.aguardarCronPendente();
    return { ok: true, status: res.statusCode };
  };
  const cron = await call('cron-conferencia', { method: 'GET', key: K.cron });
  assert.equal(cron.code, 200);
  await sync.aguardarCronPendente();
  const trabalho = await db.getStore().lerTrabalho();
  assert.equal(trabalho.concluido, true);
  assert.ok(continuacoes >= 1);
  global.fetch = fetchOrig;
  delete process.env.SENA_HIBRIDO_PASSOS_MAX;
  delete process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL;
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '0';
});

test('cron com carga incompleta retoma a carga e não entra em cadeia sem fim', async () => {
  process.env.SENA_HIBRIDO_PASSOS_MAX = '1';
  const carga = await sync.cargaInicial();
  assert.equal(carga.concluido, false);
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '1';
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://exemplo.teste/api/sena/cron-conferencia';
  const fetchOrig = global.fetch;
  let continuacoes = 0;
  global.fetch = async function (url, opts) {
    continuacoes += 1;
    assert.ok(continuacoes < 40, 'cadeia de continuacao sem fim');
    assert.equal(String(url), 'https://exemplo.teste/api/sena/cron-conferencia');
    assert.equal(opts.redirect, 'manual');
    assert.equal(String(url).indexOf('atacante.exemplo'), -1);
    const req = {
      method: 'GET',
      url: '/api/sena/cron-conferencia',
      query: { acao: 'cron-conferencia' },
      headers: { authorization: 'Bearer ' + K.cron, host: 'atacante.exemplo', 'x-sena-continuacao': '1' },
      on: function () {}
    };
    const res = mkRes();
    await handler(req, res);
    await sync.aguardarCronPendente();
    return { ok: true, status: res.statusCode, headers: { get: function () { return null; } } };
  };
  const cron = await call('cron-conferencia', {
    method: 'GET',
    key: K.cron,
    headers: { host: 'atacante.exemplo' }
  });
  assert.equal(cron.code, 200);
  const trabalho = await db.getStore().lerTrabalho();
  assert.equal(trabalho.concluido, true);
  assert.ok(continuacoes >= 1);
  assert.ok(continuacoes < 40);
  const clientes = await db.getStore().listarClientes();
  assert.equal(clientes.length, 2);
  global.fetch = fetchOrig;
  delete process.env.SENA_HIBRIDO_PASSOS_MAX;
  delete process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL;
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '0';
});

test('continuação do cron ignora Host e não segue redirecionamento', async () => {
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '1';
  delete process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL;
  delete process.env.VERCEL_URL;
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const fetchOrig = global.fetch;
  let destinos = [];
  global.fetch = async function (url) {
    destinos.push(String(url));
    return { ok: false, status: 302, headers: { get: function () { return 'https://atacante.exemplo/roubo'; } } };
  };
  const semUrl = await sync.agendarContinuacaoConferencia();
  assert.equal(semUrl.agendado, false);
  assert.equal(destinos.length, 0);

  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://outro-projeto.vercel.app/api/sena/cron-conferencia';
  const vercelAlheio = await sync.agendarContinuacaoConferencia();
  assert.equal(vercelAlheio.agendado, false);
  assert.equal(destinos.length, 0);

  await db.getStore().salvarTrabalho({ tipo: 'conferencia', concluido: false, continuacoes: 0, ultimo_progresso: '' });
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://senacomercial.com/api/sena/cron-conferencia';
  const dominio = await sync.agendarContinuacaoConferencia();
  assert.equal(dominio.agendado, false);
  assert.deepEqual(destinos, ['https://senacomercial.com/api/sena/cron-conferencia']);

  destinos = [];
  await db.getStore().salvarTrabalho({ tipo: 'conferencia', concluido: false, continuacoes: 0, ultimo_progresso: '' });
  process.env.VERCEL_URL = 'senacomercial-git-teste.vercel.app';
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://senacomercial-git-teste.vercel.app/api/sena/cron-conferencia';
  const proprio = await sync.agendarContinuacaoConferencia();
  assert.equal(proprio.agendado, false);
  assert.deepEqual(destinos, ['https://senacomercial-git-teste.vercel.app/api/sena/cron-conferencia']);

  destinos = [];
  await db.getStore().salvarTrabalho({ tipo: 'conferencia', concluido: false, continuacoes: 0, ultimo_progresso: '' });
  global.fetch = async function (url) {
    destinos.push(String(url));
    return { ok: true, status: 202, headers: { get: function () { return null; } } };
  };
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://exemplo.teste/api/sena/cron-conferencia';
  const comUrl = await sync.agendarContinuacaoConferencia();
  assert.equal(comUrl.agendado, true);
  assert.deepEqual(destinos, ['https://exemplo.teste/api/sena/cron-conferencia']);
  global.fetch = fetchOrig;
  delete process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL;
  delete process.env.VERCEL_URL;
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '0';
});

test('contador do cron zera a cada dia e a chamada atual termina antes da próxima concluir', async () => {
  await sync.cargaInicial();
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '1';
  process.env.SENA_HIBRIDO_PASSOS_MAX = '1';
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://exemplo.teste/api/sena/cron-conferencia';
  const fetchOrig = global.fetch;
  const contadores = [];
  let diaAtual = 0;
  global.fetch = async function (url, opts) {
    assert.equal(opts.headers['X-Sena-Continuacao'], '1');
    const req = {
      method: 'GET',
      url: '/api/sena/cron-conferencia',
      query: { acao: 'cron-conferencia' },
      headers: { authorization: 'Bearer ' + K.cron, 'x-sena-continuacao': '1' },
      on: function () {}
    };
    const res = mkRes();
    await handler(req, res);
    assert.equal(res.statusCode, 202);
    const antes = await db.getStore().lerTrabalho();
    if (!contadores.length || contadores[contadores.length - 1].dia !== diaAtual) {
      contadores.push({ dia: diaAtual, primeiro: Number(antes && antes.continuacoes) || 0 });
    }
    await sync.aguardarCronPendente();
    return { ok: true, status: 202 };
  };

  for (let dia = 0; dia < 3; dia++) {
    diaAtual = dia;
    await db.getStore().salvarTrabalho({ tipo: 'conferencia', fase: 'concluido', concluido: true, continuacoes: 9, ultimo_progresso: 'antigo' });
    const cron = await call('cron-conferencia', { method: 'GET', key: K.cron });
    assert.equal(cron.code, 200);
    await sync.aguardarCronPendente();
    const trabalho = await db.getStore().lerTrabalho();
    assert.equal(trabalho.concluido, true);
    assert.ok((Number(trabalho.continuacoes) || 0) < 9);
  }
  assert.equal(contadores.length, 3);
  assert.ok(contadores.every(function (c) { return c.primeiro === 1; }));

  await db.getStore().salvarTrabalho({ tipo: 'conferencia', fase: 'concluido', concluido: true, continuacoes: 0 });
  let liberar;
  const espera = new Promise(function (resolve) { liberar = resolve; });
  let trabalhoDaContinuacaoTerminou = false;
  global.__senaAntesTrabalhoCron = async function () {
    await espera;
    trabalhoDaContinuacaoTerminou = true;
  };
  global.fetch = async function (url, opts) {
    const req = {
      method: 'GET',
      url: '/api/sena/cron-conferencia',
      query: { acao: 'cron-conferencia' },
      headers: { authorization: 'Bearer ' + K.cron, 'x-sena-continuacao': opts.headers['X-Sena-Continuacao'] },
      on: function () {}
    };
    const res = mkRes();
    await handler(req, res);
    return { ok: true, status: res.statusCode };
  };
  const atual = await call('cron-conferencia', { method: 'GET', key: K.cron });
  assert.equal(atual.code, 200);
  assert.equal(trabalhoDaContinuacaoTerminou, false);
  liberar();
  await sync.aguardarCronPendente();
  assert.equal(trabalhoDaContinuacaoTerminou, true);

  delete global.__senaAntesTrabalhoCron;
  global.fetch = fetchOrig;
  delete process.env.SENA_HIBRIDO_PASSOS_MAX;
  delete process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL;
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '0';
});

test('carga e conferência retomam depois de um lote parcial e ignoram _backup', async () => {
  drive.add({ id: 'pasta-backup-fin', name: 'Financeiro', mimeType: 'application/vnd.google-apps.folder', parents: ['pasta-backup'], conteudo: '' });
  drive.add({
    id: 'file-backup-fin',
    name: '2026-01.md',
    mimeType: 'text/markdown',
    parents: ['pasta-backup-fin'],
    conteudo: '# backup ficticio\n',
    md5Checksum: 'md5-backup',
    modifiedTime: '2026-01-01T00:00:00.000Z'
  });
  let listas = 0;
  const original = drive.listChildren.bind(drive);
  drive.listChildren = async function (folderId) {
    listas += 1;
    if (folderId === 'pasta-backup' || folderId === 'pasta-backup-fin') {
      throw new Error('nao deveria varrer _backup');
    }
    return original(folderId);
  };
  process.env.SENA_HIBRIDO_PASSOS_MAX = '1';
  process.env.SENA_HIBRIDO_LOTE_ARQUIVOS = '1';
  const primeira = await sync.cargaInicial();
  assert.equal(primeira.ok, true);
  assert.equal(primeira.concluido, false);
  assert.equal(primeira.continuar, true);
  let voltas = 1;
  let ultima = primeira;
  while (!ultima.concluido && voltas < 40) {
    ultima = await sync.cargaInicial();
    voltas += 1;
  }
  assert.equal(ultima.concluido, true);
  assert.ok(voltas > 1);
  const clientes = await db.getStore().listarClientes();
  assert.equal(clientes.length, 2);
  const arquivos = await db.getStore().listarArquivos();
  assert.ok(!arquivos.some(function (a) { return a.file_id === 'file-backup-fin'; }));
  assert.ok(listas >= 1);

  process.env.SENA_HIBRIDO_PASSOS_MAX = '1';
  const conf1 = await sync.conferir();
  assert.equal(conf1.concluido, false);
  let conf = conf1;
  let voltasConf = 1;
  while (!conf.concluido && voltasConf < 40) {
    conf = await sync.conferir();
    voltasConf += 1;
  }
  assert.equal(conf.concluido, true);
  assert.ok(voltasConf > 1);
  delete process.env.SENA_HIBRIDO_PASSOS_MAX;
  delete process.env.SENA_HIBRIDO_LOTE_ARQUIVOS;
  drive.listChildren = original;
});

function caixaGrandeFicticio(ajusteValor) {
  const items = [];
  for (let i = 0; i < 242; i++) {
    const rec = i < 47;
    items.push({
      id: 'cx-grande-' + String(i).padStart(3, '0'),
      cat: i % 5 === 0 ? 'clientes' : 'operacao',
      day: 10,
      rec: rec,
      desc: 'Cadastro ficticio ' + i,
      from: rec ? '2026-01-10' : '2026-12-10',
      tipo: i % 2 === 0 ? 'in' : 'out',
      active: true,
      amount: (ajusteValor || 100) + i,
      client: 'Cliente ficticio ' + i,
      to: rec ? '2027-01-10' : null,
      conta: i % 3 === 0 ? 'pf' : 'pj',
      offbook: false,
      raissa: false
    });
  }
  const ov = {};
  for (let i = 0; i < 220; i++) {
    const cad = items[i % items.length];
    const data = cad.rec ? '2026-0' + String((i % 9) + 1) + '-10' : cad.from;
    ov[cad.id + '@' + data] = { amount: 50 + i, status: i % 7 === 0 ? 'paid' : 'open' };
  }
  return JSON.stringify({ v: 3, base: {}, settings: { minRaissa: 0 }, items: items, ov: ov, sim: {} });
}

function progressoAntigo(trabalho) {
  return [
    trabalho.tipo || '',
    trabalho.fase || '',
    trabalho.indice == null ? '' : trabalho.indice,
    trabalho.aplicados == null ? '' : trabalho.aplicados,
    trabalho.concluidos_arquivos == null ? '' : trabalho.concluidos_arquivos,
    trabalho.concluido ? '1' : '0'
  ].join('|');
}

test('conferência na indexação mede pastas, fila e arquivos e retoma a cadeia parada', async () => {
  await sync.cargaInicial();
  for (let i = 0; i < 18; i++) {
    drive.add({
      id: 'pasta-idx-' + i,
      name: 'Pasta-Idx-' + i,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [i === 0 ? RAIZ : 'pasta-idx-' + (i - 1)],
      conteudo: ''
    });
  }
  const original = drive.listChildren.bind(drive);
  drive.listChildren = async function (folderId) {
    await new Promise(function (resolve) { setTimeout(resolve, 25); });
    return original(folderId);
  };
  process.env.SENA_HIBRIDO_ORCAMENTO_MS = '200';
  const primeira = await sync.conferir();
  assert.equal(primeira.concluido, false);
  assert.equal(primeira.fase, 'indexar');
  const meio = await db.getStore().lerTrabalho();
  assert.equal(meio.fase, 'indexar');
  assert.equal(meio.indice, 0);
  assert.ok((meio.pastas || 0) > 0);
  assert.ok((meio.fila || []).length > 0);
  const antigo = progressoAntigo(meio);
  const atual = sync.progressoTrabalho(meio);
  assert.notEqual(atual, antigo);
  assert.ok(atual.indexOf(String(meio.pastas)) !== -1);

  meio.continuacoes = 1;
  meio.ultimo_progresso = antigo;
  await db.getStore().salvarTrabalho(meio);
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '1';
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://exemplo.teste/api/sena/cron-conferencia';
  const fetchOrig = global.fetch;
  let continuacoes = 0;
  global.fetch = async function (url, opts) {
    continuacoes += 1;
    assert.ok(continuacoes < 40, 'cadeia de indexacao sem fim');
    const req = {
      method: 'GET',
      url: '/api/sena/cron-conferencia',
      query: { acao: 'cron-conferencia' },
      headers: { authorization: 'Bearer ' + K.cron, 'x-sena-continuacao': '1' },
      on: function () {}
    };
    const res = mkRes();
    await handler(req, res);
    await sync.aguardarCronPendente();
    return { ok: true, status: res.statusCode };
  };
  const segue = await sync.agendarContinuacaoConferencia();
  assert.equal(segue.agendado, true);
  await sync.aguardarCronPendente();
  let trabalho = await db.getStore().lerTrabalho();
  let voltas = 0;
  while (!trabalho.concluido && voltas < 40) {
    const passo = await sync.conferir();
    if (passo.concluido) break;
    trabalho = await db.getStore().lerTrabalho();
    voltas += 1;
  }
  trabalho = await db.getStore().lerTrabalho();
  assert.equal(trabalho.concluido, true);
  assert.ok(continuacoes >= 1);

  const parado = {
    tipo: 'conferencia',
    fase: 'indexar',
    indice: 0,
    pastas: 4,
    fila: [{ id: 'pasta-idx-3', caminho: 'Pasta-Idx-3' }],
    arquivos: [{ id: 'a' }],
    continuacoes: 2,
    concluido: false
  };
  parado.ultimo_progresso = sync.progressoTrabalho(parado);
  await db.getStore().salvarTrabalho(parado);
  const sem = await sync.agendarContinuacaoConferencia();
  assert.equal(sem.agendado, false);
  assert.equal(sem.motivo, 'sem-progresso');
  const avisos = await db.getStore().listarAvisos();
  assert.ok(avisos.some(function (a) { return a.motivo === 'continuacao-sem-progresso'; }));

  await db.getStore().salvarTrabalho({
    tipo: 'conferencia',
    fase: 'indexar',
    indice: 0,
    pastas: 2,
    fila: [{ id: RAIZ, caminho: '' }],
    arquivos: [],
    avisosNeon: [],
    abertos: [],
    formatos: { legado: 0, caixa: 0, json: 0, invalido: 0 },
    continuacoes: 3,
    ultimo_progresso: 'conferencia|indexar|0|||0',
    concluido: false
  });
  delete process.env.SENA_HIBRIDO_ORCAMENTO_MS;
  drive.listChildren = original;
  const retomada = await sync.conferir();
  assert.equal(retomada.ok, true);
  let fim = retomada;
  let n = 0;
  while (!fim.concluido && n < 20) {
    fim = await sync.conferir();
    n += 1;
  }
  assert.equal(fim.concluido, true);

  global.fetch = fetchOrig;
  delete process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL;
  process.env.SENA_HIBRIDO_AUTOMACAO_ATIVA = '0';
});

test('financeiro grande grava em lote, só o que mudou e sem ficar parcial', async () => {
  const caixaLib = require(path.join(raiz, 'lib/sena-hibrido-caixa'));
  const json = caixaGrandeFicticio(100);
  const parsed = md.parseFinanceiro('00-Direcao/Financeiro/2026-12.md', json);
  assert.equal(parsed.cadastros.length, 242);
  assert.equal(parsed.ajustes.length, 220);
  process.env.SENA_HIBRIDO_MES_REF = '2026-12';
  const ocs = caixaLib.gerarOcorrencias(parsed.cadastros, parsed.ajustes, '2027-12', {
    settings: parsed.estado.dados.settings,
    mesAtual: '2026-12'
  });
  assert.equal(ocs.length, 806);
  drive.add({
    id: 'file-caixa-grande',
    name: '2026-12.md',
    mimeType: 'text/markdown',
    parents: ['pasta-fin'],
    conteudo: json,
    md5Checksum: 'md5-caixa-grande',
    modifiedTime: '2026-12-10T12:00:00.000Z'
  });
  process.env.SENA_HIBRIDO_LOTE_FINANCEIRO = '40';
  await sync.cargaInicial();
  const store = db.getStore();
  const bruto = await store.listarFinanceiroBruto({ incluirInativos: true });
  assert.equal(bruto.filter(function (x) { return x.especie === 'cadastro' && !x.inativo; }).length, 242);
  assert.equal(bruto.filter(function (x) { return x.especie === 'ajuste' && !x.inativo; }).length, 220);
  assert.equal(bruto.filter(function (x) { return x.especie === 'ocorrencia' && !x.inativo; }).length, 806);
  const cont1 = store.contadoresFinanceiro();
  assert.ok(cont1.lotes >= 1);
  assert.ok(cont1.lotes < cont1.escritas);
  assert.ok(!(await store.listarFinanceiroBruto({ incluirInativos: true })).some(function (x) {
    return String(x.id).indexOf('__rascunho:') === 0;
  }));

  const json2 = caixaGrandeFicticio(100);
  drive.mutate('file-caixa-grande', {
    conteudo: json2,
    md5Checksum: 'md5-caixa-grande',
    modifiedTime: '2026-12-11T12:00:00.000Z'
  });
  await store.salvarEstadoSync({ page_token: '1' });
  const antes = store.contadoresFinanceiro();
  await sync.puxarMudancas();
  const depoisIgual = store.contadoresFinanceiro();
  assert.equal(depoisIgual.escritas, antes.escritas);

  const json3 = caixaGrandeFicticio(101);
  drive.mutate('file-caixa-grande', {
    conteudo: json3,
    md5Checksum: 'md5-caixa-grande-2',
    modifiedTime: '2026-12-12T12:00:00.000Z'
  });
  await sync.puxarMudancas();
  const depoisMudou = store.contadoresFinanceiro();
  assert.ok(depoisMudou.escritas > depoisIgual.escritas);
  assert.ok((depoisMudou.escritas - depoisIgual.escritas) < 806 + 242 + 220);
  const cad = (await store.listarFinanceiroBruto()).find(function (x) { return x.id === 'cx-grande-000'; });
  assert.equal(cad.campos.amount.valor, 101);

  const publicadosAntes = (await store.listarFinanceiroBruto()).map(function (x) { return x.id + ':' + (x.campos && x.campos.amount && x.campos.amount.valor); }).sort().join('|');
  let viuParcial = false;
  global.__senaAposLoteFinanceiro = async function () {
    const agora = (await store.listarFinanceiroBruto()).map(function (x) { return x.id + ':' + (x.campos && x.campos.amount && x.campos.amount.valor); }).sort().join('|');
    if (agora !== publicadosAntes) viuParcial = true;
  };
  const json4 = caixaGrandeFicticio(102);
  drive.mutate('file-caixa-grande', {
    conteudo: json4,
    md5Checksum: 'md5-caixa-grande-3',
    modifiedTime: '2026-12-13T12:00:00.000Z'
  });
  process.env.SENA_HIBRIDO_ORCAMENTO_MS = '200';
  global.__senaAposLoteFinanceiro = async function () {
    await new Promise(function (resolve) { setTimeout(resolve, 80); });
    const agora = (await store.listarFinanceiroBruto()).map(function (x) { return x.id + ':' + (x.campos && x.campos.amount && x.campos.amount.valor); }).sort().join('|');
    if (agora !== publicadosAntes) viuParcial = true;
  };
  const parcial = await sync.puxarMudancas();
  assert.equal(viuParcial, false);
  let volta = parcial;
  let n = 0;
  while (volta && volta.continuar && n < 80) {
    volta = await sync.puxarMudancas();
    n += 1;
  }
  delete global.__senaAposLoteFinanceiro;
  assert.equal(viuParcial, false);
  const cad2 = (await store.listarFinanceiroBruto()).find(function (x) { return x.id === 'cx-grande-000'; });
  assert.equal(cad2.campos.amount.valor, 102);
  delete process.env.SENA_HIBRIDO_LOTE_FINANCEIRO;
  delete process.env.SENA_HIBRIDO_ORCAMENTO_MS;
  delete process.env.SENA_HIBRIDO_MES_REF;
});

test('webhook de financeiro grande não perde mudança e conclui em mais de uma chamada', async () => {
  const json = caixaGrandeFicticio(100);
  drive.add({
    id: 'file-caixa-grande',
    name: '2026-12.md',
    mimeType: 'text/markdown',
    parents: ['pasta-fin'],
    conteudo: json,
    md5Checksum: 'md5-caixa-wh',
    modifiedTime: '2026-12-10T12:00:00.000Z'
  });
  process.env.SENA_HIBRIDO_MES_REF = '2026-12';
  await sync.cargaInicial();
  await sync.criarOuRenovarCanal();
  const store = db.getStore();
  drive.mutate('file-caixa-grande', {
    conteudo: caixaGrandeFicticio(130),
    md5Checksum: 'md5-caixa-wh-2',
    modifiedTime: '2026-12-14T12:00:00.000Z'
  });
  process.env.SENA_HIBRIDO_LOTE_FINANCEIRO = '25';
  process.env.SENA_HIBRIDO_ORCAMENTO_MS = '200';
  process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL = 'https://exemplo.teste/api/sena/cron-conferencia';
  global.__senaAposLoteFinanceiro = async function () {
    await new Promise(function (resolve) { setTimeout(resolve, 80); });
  };
  const fetchOrig = global.fetch;
  let continuacoes = 0;
  global.fetch = async function () {
    continuacoes += 1;
    assert.ok(continuacoes < 40);
    const req = {
      method: 'GET',
      url: '/api/sena/cron-conferencia',
      query: { acao: 'cron-conferencia' },
      headers: { authorization: 'Bearer ' + K.cron, 'x-sena-continuacao': '1' },
      on: function () {}
    };
    const res = mkRes();
    await handler(req, res);
    await sync.aguardarCronPendente();
    return { ok: true, status: res.statusCode };
  };
  const headers = {
    'x-goog-channel-id': (await store.lerCanalAtivo()).id,
    'x-goog-channel-token': K.webhook,
    'x-goog-resource-state': 'change',
    'x-goog-message-number': '77'
  };
  const wh = await sync.processarWebhook(headers);
  assert.equal(wh.ok, true);
  await sync.aguardarCronPendente();
  let n = 0;
  let cad = (await store.listarFinanceiroBruto()).find(function (x) { return x.id === 'cx-grande-000'; });
  while ((!cad || cad.campos.amount.valor !== 130) && n < 80) {
    await sync.puxarMudancas();
    cad = (await store.listarFinanceiroBruto()).find(function (x) { return x.id === 'cx-grande-000'; });
    n += 1;
  }
  assert.equal(cad.campos.amount.valor, 130);
  const repetido = await sync.processarWebhook(headers);
  assert.equal(repetido.ok, true);
  const cad2 = (await store.listarFinanceiroBruto()).find(function (x) { return x.id === 'cx-grande-000'; });
  assert.equal(cad2.campos.amount.valor, 130);
  delete global.__senaAposLoteFinanceiro;
  global.fetch = fetchOrig;
  delete process.env.SENA_HIBRIDO_LOTE_FINANCEIRO;
  delete process.env.SENA_HIBRIDO_ORCAMENTO_MS;
  delete process.env.SENA_HIBRIDO_CRON_CONFERENCIA_URL;
  delete process.env.SENA_HIBRIDO_MES_REF;
});

test('conexão dedicada não cai para JARVIS_DATABASE_URL nem DATABASE_URL', () => {
  const cfg = require(path.join(raiz, 'lib/sena-hibrido-config'));
  assert.equal(cfg.databaseUrl(), '');
  assert.equal(cfg.financeiroDatabaseUrl(), '');
  assert.equal(cfg.conexoesDedicadasOk(), false);
  const dbSrc = fs.readFileSync(path.join(raiz, 'lib/sena-hibrido-db.js'), 'utf8');
  assert.ok(!/CREATE TABLE IF NOT EXISTS/.test(dbSrc));
  assert.ok(!/JARVIS_DATABASE_URL/.test(dbSrc));
});
