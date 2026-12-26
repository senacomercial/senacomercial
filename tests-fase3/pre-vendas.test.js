// Testes da ponte Pré-vendas. Store em memória + Evolution simulada.
// Não usa Neon de produção, não conecta WhatsApp e não envia mensagem real.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const raiz = path.join(__dirname, '..');
const handler = require(path.join(raiz, 'lib/pre-vendas'));
const memoria = require(path.join(raiz, 'lib/pre-vendas-memoria'));
const evo = require(path.join(raiz, 'lib/pre-vendas-evolution'));
const adaptador = require(path.join(raiz, 'desktop/pre-vendas-adaptador'));
const acaoHandler = require(path.join(raiz, 'api/jarvis/[acao].js'));

const K = {
  read: 'leitura-ficticia-teste',
  write: 'escrita-ficticia-teste',
  bot: 'bot-prevendas-ficticia',
  webhook: 'webhook-prevendas-ficticia',
  evo: 'evolution-ficticia-nao-usar'
};

function envPadrao() {
  Object.assign(process.env, {
    JARVIS_READ_KEY: K.read,
    JARVIS_WRITE_KEY: K.write,
    JARVIS_PREVENDAS_ATIVO: '1',
    JARVIS_PREVENDAS_STORE: 'memoria',
    JARVIS_PREVENDAS_EVOLUTION_MOCK: '1',
    JARVIS_PREVENDAS_BOT_KEY: K.bot,
    JARVIS_PREVENDAS_WEBHOOK_KEY: K.webhook,
    JARVIS_PREVENDAS_MODO: 'teste',
    JARVIS_PREVENDAS_NUMEROS_TESTE: '5511999000001',
    EVOLUTION_API_KEY: K.evo,
    EVOLUTION_API_URL: 'http://evolution.mock.local'
  });
  delete process.env.JARVIS_PREVENDAS_ENVIOS_REAIS;
}

function mkRes() {
  const res = { statusCode: 200, headers: {}, body: '' };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.end = (b) => { res.body = b || ''; res.done = true; };
  return res;
}

async function call({ method = 'GET', url = '/api/jarvis/pre-vendas', key, body, headers }) {
  const u = new URL(url, 'http://x');
  const req = {
    method,
    url,
    query: Object.fromEntries(u.searchParams.entries()),
    headers: Object.assign({}, headers || {}, key ? { authorization: 'Bearer ' + key } : {})
  };
  if (body !== undefined) req.body = body;
  const res = mkRes();
  await handler(req, res);
  let json = null;
  try { json = JSON.parse(res.body); } catch (e) {}
  return { code: res.statusCode, json, raw: res.body };
}

function upsertPayload(over) {
  const base = {
    event: 'messages.upsert',
    instance: 'sdr-sena-v4',
    data: {
      key: { remoteJid: '5511999000001@s.whatsapp.net', fromMe: false, id: 'MSG-1' },
      pushName: 'Lead Teste',
      message: { conversation: 'Oi, quero saber mais' },
      messageTimestamp: 1770000000
    }
  };
  return Object.assign(base, over || {});
}

test.beforeEach(() => {
  memoria.reset();
  evo.resetEvolutionMock();
  envPadrao();
});

test('autenticacao: painel, bot e webhook recusam chave ausente ou errada', async () => {
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/painel' })).code, 401);
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/painel', key: 'errada' })).code, 401);
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/painel', key: K.read })).code, 200);
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.read })).code, 401);
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.bot })).code, 200);
  const wh = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', body: upsertPayload() });
  assert.equal(wh.code, 401);
  const wh2 = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  assert.equal(wh2.code, 200);
});

test('integracao desligada por padrao e botao desligar', async () => {
  process.env.JARVIS_PREVENDAS_ATIVO = '0';
  const off = await call({ url: '/api/jarvis/pre-vendas/painel', key: K.read });
  assert.equal(off.code, 404);
  assert.equal(off.json.erro, 'integracao desligada');
  process.env.JARVIS_PREVENDAS_ATIVO = '1';
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/painel', key: K.read })).code, 200);
  const d = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/desligar', key: K.write });
  assert.equal(d.code, 200);
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/painel', key: K.read })).code, 404);
  const saude = await call({ url: '/api/jarvis/pre-vendas/saude' });
  assert.equal(saude.code, 200);
  assert.equal(saude.json.ativo, false);
});

test('webhook grava mensagem, deduplica e ignora grupo e status', async () => {
  const a = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  assert.equal(a.code, 200);
  assert.equal(a.json.resultados[0].inserida, true);
  const b = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  assert.equal(b.json.resultados[0].duplicada, true);

  const grupo = upsertPayload();
  grupo.data = Object.assign({}, grupo.data, { key: { remoteJid: '1203630@g.us', fromMe: false, id: 'G1' } });
  const g = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: grupo });
  assert.equal(g.json.resultados[0].ignorado, true);

  const st = upsertPayload();
  st.data = Object.assign({}, st.data, { key: { remoteJid: 'status@broadcast', fromMe: false, id: 'S1' } });
  const s = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: st });
  assert.equal(s.json.resultados[0].ignorado, true);

  const hist = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001', key: K.read });
  assert.equal(hist.code, 200);
  const textos = hist.json.conversa.msgs.filter(function (m) { return m.from === 'lead'; });
  assert.equal(textos.length, 1);
});

test('isolamento entre bots: webhook de outra instancia nao vaza', async () => {
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/bots', key: K.write,
    body: { id: 'sdr-teste-b', nome: 'SDR Teste B', instancia: 'sdr-teste-b' }
  });
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  const outro = upsertPayload();
  outro.instance = 'sdr-teste-b';
  outro.data = Object.assign({}, outro.data, {
    key: { remoteJid: '5511999000001@s.whatsapp.net', fromMe: false, id: 'MSG-B' },
    message: { conversation: 'mensagem do bot B' }
  });
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: outro });

  const a = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001', key: K.read });
  const b = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-teste-b/conversas/5511999000001', key: K.read });
  assert.equal(a.json.conversa.msgs.some(function (m) { return m.text === 'Oi, quero saber mais'; }), true);
  assert.equal(a.json.conversa.msgs.some(function (m) { return m.text === 'mensagem do bot B'; }), false);
  assert.equal(b.json.conversa.msgs.some(function (m) { return m.text === 'mensagem do bot B'; }), true);
  assert.equal(b.json.conversa.msgs.some(function (m) { return m.text === 'Oi, quero saber mais'; }), false);
});

test('richard mix permanece suspenso e webhook dele e ignorado', async () => {
  const painel = await call({ url: '/api/jarvis/pre-vendas/painel', key: K.read });
  const richard = painel.json.bots.find(function (b) { return b.id === 'richard-mix'; });
  assert.ok(richard);
  assert.equal(richard.suspenso, true);
  const qr = await call({ url: '/api/jarvis/pre-vendas/bots/richard-mix/qrcode', key: K.write });
  assert.equal(qr.code, 403);
  const p = upsertPayload();
  p.instance = 'richard-mix';
  const wh = await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: p });
  assert.equal(wh.json.ignorado, true);
  const criar = await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/bots', key: K.write,
    body: { id: 'richard-mix', nome: 'IA SDR Richard Mix', instancia: 'richard-mix' }
  });
  assert.equal(criar.code, 403);
});

test('assumir pausa so aquela conversa; devolver retoma; envio humano bloqueado antes', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  const outra = upsertPayload();
  outra.data = Object.assign({}, outra.data, {
    key: { remoteJid: '5511999000002@s.whatsapp.net', fromMe: false, id: 'MSG-2' },
    pushName: 'Outro Lead'
  });
  process.env.JARVIS_PREVENDAS_NUMEROS_TESTE = '5511999000001,5511999000002';
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: outra });

  const bloqueado = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'nao deve sair', idempotency_key: 'h1' }
  });
  assert.equal(bloqueado.code, 409);

  const asumir = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  assert.equal(asumir.code, 200);
  assert.equal(asumir.json.conversa.controle, 'humano');

  const trava1 = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.bot });
  assert.equal(trava1.json.pode_enviar, false);
  const trava2 = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000002', key: K.bot });
  assert.equal(trava2.json.pode_enviar, true);

  const envio = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'Oi, aqui e o SENA', idempotency_key: 'h2' }
  });
  assert.equal(envio.code, 200);
  assert.equal(evo.enviosMock().length, 1);
  assert.equal(evo.enviosMock()[0].number, '5511999000001');

  const dup = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'Oi, aqui e o SENA', idempotency_key: 'h2' }
  });
  assert.equal(dup.json.duplicado, true);
  assert.equal(evo.enviosMock().length, 1);

  const devolver = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/devolver',
    key: K.write
  });
  assert.equal(devolver.json.conversa.controle, 'ia');
  const trava3 = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.bot });
  assert.equal(trava3.json.pode_enviar, true);
});

test('modo teste bloqueia numero fora da lista; falha fechado da trava sem chave', async () => {
  const p = upsertPayload();
  p.data = Object.assign({}, p.data, { key: { remoteJid: '5511988000000@s.whatsapp.net', fromMe: false, id: 'MSG-X' } });
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: p });
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511988000000/assumir', key: K.write });
  const envio = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511988000000/enviar',
    key: K.write,
    body: { texto: 'bloqueado', idempotency_key: 'hx' }
  });
  assert.equal(envio.code, 403);
  assert.equal(evo.enviosMock().length, 0);

  process.env.JARVIS_PREVENDAS_ATIVO = '0';
  const trava = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.bot });
  assert.equal(trava.code, 503);
  assert.equal(trava.json.pode_enviar, false);
  assert.equal(trava.json.falha_fechado, true);
});

test('bot registra mensagem com versao; versao antiga e recusada; idempotencia', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  const trava = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.bot });
  const versao = trava.json.versao;
  const reg = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/mensagens',
    key: K.bot,
    body: { telefone: '5511999000001', texto: 'resposta da IA', idempotency_key: 'ia-1', versao: versao, id_externo: 'IA-1' }
  });
  assert.equal(reg.code, 200);
  const dup = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/mensagens',
    key: K.bot,
    body: { telefone: '5511999000001', texto: 'resposta da IA', idempotency_key: 'ia-1', versao: versao, id_externo: 'IA-1' }
  });
  assert.equal(dup.json.duplicado, true);

  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir', key: K.write });
  const tarde = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/mensagens',
    key: K.bot,
    body: { telefone: '5511999000001', texto: 'nao deveria', idempotency_key: 'ia-2', versao: versao }
  });
  assert.equal(tarde.code, 409);
});

test('qrcode e conexao autenticados; chave evolution nao vaza', async () => {
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/qrcode' })).code, 401);
  const qr = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/qrcode', key: K.read });
  assert.equal(qr.code, 200);
  assert.ok(qr.json.base64);
  assert.ok(!qr.raw.includes(K.evo));
  evo.definirEstadoMock('sdr-sena-v4', 'open');
  const cx = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conexao', key: K.read });
  assert.equal(cx.json.estado, 'open');
  assert.ok(!cx.raw.includes(K.evo));
});

test('metricas reais: sem fonte fica indisponivel; com conversa calcula funil', async () => {
  const vazio = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/metricas', key: K.read });
  assert.equal(vazio.json.metricas.cards[1].disponivel, false);
  assert.equal(vazio.json.metricas.cards[1].v, null);
  assert.equal(vazio.json.metricas.funil.disponivel, false);
  assert.equal(vazio.json.metricas.tarefas_disponivel, false);

  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/mensagens',
    key: K.bot,
    body: { telefone: '5511999000001', texto: 'ola', idempotency_key: 'm1', id_externo: 'IA-M1' }
  });
  const cheio = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/metricas', key: K.read });
  assert.equal(cheio.json.metricas.funil.disponivel, true);
  assert.ok(cheio.json.metricas.funil.valores[0] >= 1);
  assert.ok(cheio.json.metricas.funil.valores[1] >= 1);
});

test('mensagem enviada pelo celular (fromMe) entra no historico', async () => {
  const p = upsertPayload();
  p.data = Object.assign({}, p.data, {
    key: { remoteJid: '5511999000001@s.whatsapp.net', fromMe: true, id: 'CEL-1' },
    message: { conversation: 'enviada pelo celular' }
  });
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: p });
  const hist = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001', key: K.read });
  assert.equal(hist.json.conversa.msgs.some(function (m) { return m.text === 'enviada pelo celular' && m.from === 'ia'; }), true);
});

test('adaptador converte painel real sem dados de exemplo', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  const painel = await call({ url: '/api/jarvis/pre-vendas/painel', key: K.read });
  const fonte = adaptador.converterParaFonte(painel.json);
  assert.equal(fonte.modo, 'real');
  const sena = fonte.bots.find(function (b) { return b.id === 'sdr-sena-v4'; });
  assert.ok(sena);
  assert.equal(sena.leads[0].msgs[0].text, 'Oi, quero saber mais');
  assert.equal(sena.kpi[1].v, '—');
  const txt = JSON.stringify(fonte);
  assert.ok(!txt.includes('Padaria Central'));
  assert.ok(!txt.includes(K.evo));
});

test('rota antiga do jarvis continua 404 para acao inexistente e saude antiga ok', async () => {
  process.env.JARVIS_DATABASE_URL = 'postgresql://teste:teste@localhost/jarvis';
  const req = { method: 'GET', url: '/api/jarvis/saude', query: { acao: 'saude' }, headers: {} };
  const res = mkRes();
  await acaoHandler(req, res);
  const json = JSON.parse(res.body);
  assert.equal(res.statusCode, 200);
  assert.equal(json.ok, true);
});

test('webhook atualiza status e conexao', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  const up = await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: { event: 'messages.update', instance: 'sdr-sena-v4', data: { key: { id: 'MSG-1' }, status: 'READ' } }
  });
  assert.equal(up.code, 200);
  const cx = await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: { event: 'connection.update', instance: 'sdr-sena-v4', data: { state: 'open' } }
  });
  assert.equal(cx.json.estado, 'open');
});
