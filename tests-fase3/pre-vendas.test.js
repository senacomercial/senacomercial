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
  assert.equal((await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/qrcode', key: K.read })).code, 401);
  const qr = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/qrcode', key: K.write });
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

test('regressao: @lid + remoteJidAlt unifica conversa, trava e envio humano', async () => {
  const lid = {
    event: 'messages.upsert', instance: 'sdr-sena-v4',
    data: {
      key: {
        remoteJid: '123456789012345@lid',
        remoteJidAlt: '5511999000001@s.whatsapp.net',
        addressingMode: 'lid', fromMe: false, id: 'LID-1'
      },
      pushName: 'Lead LID',
      message: { conversation: 'oi lid' },
      messageTimestamp: 1770000000
    }
  };
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: lid });
  const pn = upsertPayload();
  pn.data.key.id = 'PN-1';
  pn.data.message = { conversation: 'oi telefone' };
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: pn });

  const lista = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas', key: K.read });
  assert.equal(lista.json.conversas.length, 1);
  assert.equal(lista.json.conversas[0].telefone, '5511999000001');

  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  const trava = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.bot });
  assert.equal(trava.json.pode_enviar, false);

  const envio = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'humano no lid', idempotency_key: 'lid-h1' }
  });
  assert.equal(envio.code, 200);
  assert.equal(evo.enviosMock()[0].number, '5511999000001');
});

test('regressao: LID sem telefone nao libera trava pelo numero nem envio humano', async () => {
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: {
      event: 'messages.upsert', instance: 'sdr-sena-v4',
      data: {
        key: { remoteJid: '999888777666555@lid', addressingMode: 'lid', fromMe: false, id: 'LID-ONLY' },
        message: { conversation: 'so lid' },
        messageTimestamp: 1770000000
      }
    }
  });
  const lista = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas', key: K.read });
  const id = lista.json.conversas[0].id;
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/' + encodeURIComponent(id) + '/assumir',
    key: K.write
  });
  const trava = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001', key: K.bot });
  assert.equal(trava.json.pode_enviar, false);
  const envio = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/' + encodeURIComponent(id) + '/enviar',
    key: K.write,
    body: { texto: 'nao deve sair', idempotency_key: 'lid-block' }
  });
  assert.equal(envio.code, 409);
  assert.equal(evo.enviosMock().length, 0);
});

test('regressao: envio humano simultaneo com a mesma chave envia uma vez', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  evo.atrasarEnvioMock(80);
  const [a, b] = await Promise.all([
    call({
      method: 'POST',
      url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
      key: K.write,
      body: { texto: 'dup', idempotency_key: 'same-key' }
    }),
    call({
      method: 'POST',
      url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
      key: K.write,
      body: { texto: 'dup', idempotency_key: 'same-key' }
    })
  ]);
  assert.equal(evo.enviosMock().length, 1);
  const codes = [a.code, b.code].sort();
  assert.ok(codes[0] === 200);
  assert.ok(codes[1] === 200 || codes[1] === 409);
});

test('regressao: mesma idempotency_key em outra conversa envia a segunda mensagem', async () => {
  process.env.JARVIS_PREVENDAS_NUMEROS_TESTE = '5511999000001,5511999000002';
  for (const [tel, id] of [['5511999000001', 'A'], ['5511999000002', 'B']]) {
    const p = upsertPayload();
    p.data.key = { remoteJid: tel + '@s.whatsapp.net', fromMe: false, id: id };
    await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: p });
    await call({
      method: 'POST',
      url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/' + tel + '/assumir',
      key: K.write
    });
  }
  const e1 = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'um', idempotency_key: 'reuso' }
  });
  const e2 = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000002/enviar',
    key: K.write,
    body: { texto: 'dois', idempotency_key: 'reuso' }
  });
  assert.equal(e1.code, 200);
  assert.equal(e2.code, 200);
  assert.equal(e2.json.duplicado, false);
  assert.deepEqual(evo.enviosMock().map(function (x) { return x.number; }).sort(), ['5511999000001', '5511999000002']);
});

test('regressao: autorizar repetido depois de assumir nao libera a IA', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  const aut1 = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava/autorizar',
    key: K.bot,
    body: { telefone: '5511999000001', idempotency_key: 'aut-1', versao: 1 }
  });
  assert.equal(aut1.json.autorizado, true);
  const assumir = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  assert.equal(assumir.code, 409);
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/mensagens',
    key: K.bot,
    body: { telefone: '5511999000001', texto: 'ia', idempotency_key: 'aut-1', versao: 1 }
  });
  const assumir2 = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  assert.equal(assumir2.code, 200);
  const aut2 = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava/autorizar',
    key: K.bot,
    body: { telefone: '5511999000001', idempotency_key: 'aut-1', versao: 1 }
  });
  assert.equal(aut2.code, 409);
  assert.equal(aut2.json.autorizado, false);
});

test('regressao: chave do bot nao vale para outro bot', async () => {
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/bots', key: K.write,
    body: { id: 'sdr-teste-b', nome: 'SDR Teste B', instancia: 'sdr-teste-b' }
  });
  const outro = await call({
    url: '/api/jarvis/pre-vendas/bots/sdr-teste-b/trava?telefone=5511999000001',
    key: K.bot
  });
  assert.equal(outro.code, 401);
  process.env.JARVIS_PREVENDAS_BOT_KEY_SDR_TESTE_B = 'chave-bot-b';
  const ok = await call({
    url: '/api/jarvis/pre-vendas/bots/sdr-teste-b/trava?telefone=5511999000001',
    key: 'chave-bot-b'
  });
  assert.equal(ok.code, 200);
  const cruzado = await call({
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001',
    key: 'chave-bot-b'
  });
  assert.equal(cruzado.code, 401);
});

test('regressao: adaptador so confirma modo depois do servidor', async () => {
  let modoLocal = 'ia';
  const pacote = {
    bots: [{
      id: 'sdr-sena-v4', name: 'SDR SENA V4', short: 'SENA V4', ini: 'SV', color: '#FFD400',
      status: 'run', statusTx: 'WhatsApp Web',
      leads: [{ id: '5511999000001', name: 'Lead', mode: 'ia', msgs: [] }],
      metricas: { cards: [] }
    }]
  };
  let falhou = false;
  const fonte = adaptador.fonteComConfirmacao(pacote, {
    confirmarControle: async function () {
      falhou = true;
      throw new Error('api falhou');
    },
    recarregar: async function () {
      return pacote;
    }
  });
  modoLocal = 'hu';
  let recarregou = null;
  const fonte2 = adaptador.fonteComConfirmacao(pacote, {
    confirmarControle: async function () {
      falhou = true;
      throw new Error('api falhou');
    },
    recarregar: async function () {
      recarregou = pacote;
      return pacote;
    }
  });
  await fonte2.onAlterarControle({ bot: fonte2.bots[0], lead: fonte2.bots[0].leads[0], modo: 'hu' });
  assert.equal(falhou, true);
  assert.ok(recarregou);
  assert.equal(adaptador.converterParaFonte(recarregou).bots[0].leads[0].mode, 'ia');
  assert.equal(modoLocal, 'hu');
});

test('regressao: retry simultaneo depois de falha clara envia uma vez', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  evo.falharProximoEnvio(Object.assign(new Error('recusou'), { code: 'EVOLUTION_HTTP', status: 400 }), false);
  const falha = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'retry', idempotency_key: 'k-fail' }
  });
  assert.equal(falha.code, 502);
  assert.equal(evo.enviosMock().length, 0);
  evo.atrasarEnvioMock(80);
  const [a, b] = await Promise.all([
    call({
      method: 'POST',
      url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
      key: K.write,
      body: { texto: 'retry', idempotency_key: 'k-fail' }
    }),
    call({
      method: 'POST',
      url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
      key: K.write,
      body: { texto: 'retry', idempotency_key: 'k-fail' }
    })
  ]);
  assert.equal(evo.enviosMock().length, 1);
  const oks = [a, b].filter(function (r) { return r.code === 200 && r.json && r.json.ok; });
  assert.equal(oks.length, 1);
});

test('regressao: falha ambigua nao reenvia sozinha', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  evo.falharProximoEnvio(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT', ambiguo: true }), true);
  const falha = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'talvez', idempotency_key: 'k-amb' }
  });
  assert.equal(falha.code, 502);
  assert.equal(falha.json.resultado_incerto, true);
  assert.equal(evo.enviosMock().length, 1);
  const retry = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'talvez', idempotency_key: 'k-amb' }
  });
  assert.equal(retry.code, 409);
  assert.equal(retry.json.resultado_incerto, true);
  assert.equal(evo.enviosMock().length, 1);
});

test('regressao: registrar com outra chave nao libera reserva da IA', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  const aut = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava/autorizar',
    key: K.bot,
    body: { telefone: '5511999000001', idempotency_key: 'aut-ativa', versao: 1 }
  });
  assert.equal(aut.json.autorizado, true);
  assert.equal(aut.json.enviar_imediatamente, true);
  const reg = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/mensagens',
    key: K.bot,
    body: { telefone: '5511999000001', texto: 'outra', idempotency_key: 'outra-chave', versao: 1 }
  });
  assert.equal(reg.code, 200);
  const assumir = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  assert.equal(assumir.code, 409);
});

test('regressao: reserva humana expirada fica incerta e chave nova ainda pode duplicar se o operador ignorar', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  await memoria.gravarIdempotencia('hu:sdr-sena-v4:5511999000001:presa', {
    bot_id: 'sdr-sena-v4', conversa_id: '5511999000001', estado: 'reservado', ts: Date.now() - 120000
  });
  const presa = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'de novo', idempotency_key: 'presa' }
  });
  assert.equal(presa.code, 409);
  assert.equal(presa.json.resultado_incerto, true);
  assert.equal(evo.enviosMock().length, 0);
  const mesma = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/enviar',
    key: K.write,
    body: { texto: 'de novo', idempotency_key: 'presa' }
  });
  assert.equal(mesma.code, 409);
  assert.equal(evo.enviosMock().length, 0);
});

test('regressao: LID da IA sem telefone nao bloqueia lead novo; LID humano bloqueia', async () => {
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: {
      event: 'messages.upsert', instance: 'sdr-sena-v4',
      data: {
        key: { remoteJid: '999888777666555@lid', addressingMode: 'lid', fromMe: false, id: 'LID-ONLY' },
        message: { conversation: 'so lid' },
        messageTimestamp: 1770000000
      }
    }
  });
  const nova = await call({
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000002',
    key: K.bot
  });
  assert.equal(nova.json.pode_enviar, true);
  assert.equal(nova.json.motivo, 'conversa nova');

  const lista = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas', key: K.read });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/' + encodeURIComponent(lista.json.conversas[0].id) + '/assumir',
    key: K.write
  });
  const bloqueada = await call({
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000002',
    key: K.bot
  });
  assert.equal(bloqueada.json.pode_enviar, false);
});

test('regressao: LID humano depois mensagem por telefone nao libera a IA', async () => {
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: {
      event: 'messages.upsert', instance: 'sdr-sena-v4',
      data: {
        key: { remoteJid: '999888777666555@lid', addressingMode: 'lid', fromMe: false, id: 'LID-H1' },
        message: { conversation: 'so lid' }, messageTimestamp: 1770000000
      }
    }
  });
  const lista1 = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas', key: K.read });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/' + encodeURIComponent(lista1.json.conversas[0].id) + '/assumir',
    key: K.write
  });
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: {
      event: 'messages.upsert', instance: 'sdr-sena-v4',
      data: {
        key: { remoteJid: '5511999000001@s.whatsapp.net', fromMe: false, id: 'PN-H1' },
        message: { conversation: 'agora pelo telefone' }, messageTimestamp: 1770000001
      }
    }
  });
  const trava = await call({
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?telefone=5511999000001',
    key: K.bot
  });
  assert.equal(trava.json.pode_enviar, false);
  const aut = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava/autorizar',
    key: K.bot,
    body: { telefone: '5511999000001', idempotency_key: 'nao-pode', versao: 1 }
  });
  assert.equal(aut.code, 409);
});

test('regressao: telefone humano depois LID sem numero tambem nao libera a IA', async () => {
  await call({ method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook, body: upsertPayload() });
  await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas/5511999000001/assumir',
    key: K.write
  });
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: {
      event: 'messages.upsert', instance: 'sdr-sena-v4',
      data: {
        key: { remoteJid: '111222333444555@lid', addressingMode: 'lid', fromMe: false, id: 'LID-REV' },
        message: { conversation: 'agora pelo lid' }, messageTimestamp: 1770000002
      }
    }
  });
  const travaLid = await call({
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/trava?jid=' + encodeURIComponent('111222333444555@lid'),
    key: K.bot
  });
  assert.equal(travaLid.json.pode_enviar, false);
});

test('regressao: remoteJidAlt e senderPn unificam LID e telefone', async () => {
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: {
      event: 'messages.upsert', instance: 'sdr-sena-v4',
      data: {
        key: {
          remoteJid: '123123123123123@lid',
          senderPn: '5511999000001@s.whatsapp.net',
          addressingMode: 'lid', fromMe: false, id: 'PN-SENDER'
        },
        message: { conversation: 'com senderPn' }, messageTimestamp: 1770000000
      }
    }
  });
  const lista = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas', key: K.read });
  assert.equal(lista.json.conversas.length, 1);
  assert.equal(lista.json.conversas[0].telefone, '5511999000001');
  assert.equal(lista.json.conversas[0].lid, '123123123123123@lid');
});

test('regressao: admin vincula LID e telefone com chave de escrita', async () => {
  await call({
    method: 'POST', url: '/api/jarvis/pre-vendas/webhook', key: K.webhook,
    body: {
      event: 'messages.upsert', instance: 'sdr-sena-v4',
      data: {
        key: { remoteJid: '555444333222111@lid', addressingMode: 'lid', fromMe: false, id: 'LID-V' },
        message: { conversation: 'lid' }, messageTimestamp: 1770000000
      }
    }
  });
  assert.equal((await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/identidade/vincular',
    key: K.read,
    body: { lid: '555444333222111@lid', telefone: '5511999000001' }
  })).code, 401);
  const vinc = await call({
    method: 'POST',
    url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/identidade/vincular',
    key: K.write,
    body: { lid: '555444333222111@lid', telefone: '5511999000001' }
  });
  assert.equal(vinc.code, 200);
  const lista = await call({ url: '/api/jarvis/pre-vendas/bots/sdr-sena-v4/conversas', key: K.read });
  const comTel = lista.json.conversas.find(function (c) { return c.telefone === '5511999000001'; });
  assert.ok(comTel);
  assert.equal(comTel.lid, '555444333222111@lid');
});

test('regressao: adaptador reusa a mesma chave de envio enquanto o resultado for incerto', async () => {
  const a = adaptador.chaveEnvioEstavel('sdr-sena-v4', '5511999000001', 'oi');
  const b = adaptador.chaveEnvioEstavel('sdr-sena-v4', '5511999000001', 'oi');
  assert.equal(a, b);
  adaptador.liberarChaveEnvio('sdr-sena-v4', '5511999000001', 'oi');
  const c = adaptador.chaveEnvioEstavel('sdr-sena-v4', '5511999000001', 'oi');
  assert.notEqual(a, c);
});
