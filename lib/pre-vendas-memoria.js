// Store em memória para testes. Não apaga dados de produção.
const { BOTS_INICIAIS } = require('./pre-vendas-bots');

function agoraMs() { return Date.now(); }

function criarEstado() {
  return {
    bots: new Map(),
    conversas: new Map(),
    mensagens: [],
    alertas: [],
    envios: new Map(),
    conexoes: new Map(),
    config: { desligada: false },
    seqMsg: 0,
    seqAlerta: 0
  };
}

let estado = criarEstado();

function reset() {
  estado = criarEstado();
}

function chaveConversa(botId, conversaId) {
  return botId + '::' + conversaId;
}

function clonar(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

async function ensureSchema() {
  if (estado.bots.size === 0) {
    for (const b of BOTS_INICIAIS) {
      estado.bots.set(b.id, Object.assign({
        estado_conexao: 'desconhecido',
        criado_em: agoraMs()
      }, b));
    }
  }
}

async function listarBots() {
  await ensureSchema();
  return Array.from(estado.bots.values()).map(clonar);
}

async function obterBot(id) {
  await ensureSchema();
  const b = estado.bots.get(String(id));
  return b ? clonar(b) : null;
}

async function obterBotPorInstancia(instancia) {
  await ensureSchema();
  const nome = String(instancia || '');
  for (const b of estado.bots.values()) {
    if (b.instancia === nome || b.id === nome) return clonar(b);
  }
  return null;
}

async function criarBot(bot) {
  await ensureSchema();
  if (estado.bots.has(bot.id)) return clonar(estado.bots.get(bot.id));
  const row = Object.assign({
    estado_conexao: 'desconhecido',
    criado_em: agoraMs(),
    suspenso: false
  }, bot);
  estado.bots.set(row.id, row);
  return clonar(row);
}

async function atualizarEstadoBot(botId, estadoConexao) {
  await ensureSchema();
  const b = estado.bots.get(botId);
  if (!b) return null;
  b.estado_conexao = estadoConexao;
  return clonar(b);
}

async function listarConversas(botId) {
  await ensureSchema();
  return Array.from(estado.conversas.values())
    .filter(function (c) { return c.bot_id === botId; })
    .sort(function (a, b) { return (b.atualizado_em || 0) - (a.atualizado_em || 0); })
    .map(clonar);
}

async function obterConversa(botId, conversaId) {
  await ensureSchema();
  const c = estado.conversas.get(chaveConversa(botId, conversaId));
  return c ? clonar(c) : null;
}

async function obterConversaPorJid(botId, jid) {
  await ensureSchema();
  for (const c of estado.conversas.values()) {
    if (c.bot_id === botId && (c.jid === jid || c.telefone === jid || c.id === jid)) return clonar(c);
  }
  return null;
}

async function upsertConversa(dados) {
  await ensureSchema();
  const existente = await obterConversaPorJid(dados.bot_id, dados.jid);
  if (existente) {
    const atual = estado.conversas.get(chaveConversa(existente.bot_id, existente.id));
    if (dados.nome) atual.nome = dados.nome;
    if (dados.empresa) atual.empresa = dados.empresa;
    if (dados.telefone) atual.telefone = dados.telefone;
    atual.atualizado_em = dados.atualizado_em || agoraMs();
    if (dados.ultima_msg != null) atual.ultima_msg = dados.ultima_msg;
    if (dados.ultima_hora != null) atual.ultima_hora = dados.ultima_hora;
    if (typeof dados.nao_lidas === 'number') atual.nao_lidas = dados.nao_lidas;
    if (dados.agendado != null) atual.agendado = Boolean(dados.agendado);
    if (dados.interessado != null) atual.interessado = Boolean(dados.interessado);
    if (dados.pediu_humano != null) atual.pediu_humano = Boolean(dados.pediu_humano);
    return clonar(atual);
  }
  const id = dados.id || dados.telefone || dados.jid;
  const row = {
    id: id,
    bot_id: dados.bot_id,
    jid: dados.jid,
    telefone: dados.telefone || '',
    nome: dados.nome || dados.telefone || id,
    empresa: dados.empresa || '',
    controle: 'ia',
    versao: 1,
    assumido_em: null,
    agendado: Boolean(dados.agendado),
    interessado: Boolean(dados.interessado),
    pediu_humano: Boolean(dados.pediu_humano),
    nao_lidas: dados.nao_lidas || 0,
    ultima_msg: dados.ultima_msg || '',
    ultima_hora: dados.ultima_hora || '',
    criado_em: dados.criado_em || agoraMs(),
    atualizado_em: dados.atualizado_em || agoraMs()
  };
  estado.conversas.set(chaveConversa(row.bot_id, row.id), row);
  return clonar(row);
}

async function inserirMensagem(msg) {
  await ensureSchema();
  const dup = estado.mensagens.find(function (m) {
    return m.bot_id === msg.bot_id && m.id_externo && m.id_externo === msg.id_externo;
  });
  if (dup) return { inserida: false, duplicada: true, mensagem: clonar(dup) };
  estado.seqMsg += 1;
  const row = Object.assign({ seq: estado.seqMsg, status: msg.status || 'recebida' }, msg);
  estado.mensagens.push(row);
  return { inserida: true, duplicada: false, mensagem: clonar(row) };
}

async function listarMensagens(botId, conversaId) {
  await ensureSchema();
  return estado.mensagens
    .filter(function (m) { return m.bot_id === botId && m.conversa_id === conversaId; })
    .sort(function (a, b) { return a.ts - b.ts || a.seq - b.seq; })
    .map(clonar);
}

async function atualizarStatusMensagem(botId, idExterno, status) {
  await ensureSchema();
  const m = estado.mensagens.find(function (x) { return x.bot_id === botId && x.id_externo === idExterno; });
  if (!m) return null;
  m.status = status;
  return clonar(m);
}

async function assumirConversa(botId, conversaId, agora) {
  await ensureSchema();
  const c = estado.conversas.get(chaveConversa(botId, conversaId));
  if (!c) return { ok: false, motivo: 'inexistente' };
  if (c.controle === 'humano') return { ok: true, ja: true, conversa: clonar(c) };
  c.controle = 'humano';
  c.versao += 1;
  c.assumido_em = agora;
  c.atualizado_em = agora;
  return { ok: true, ja: false, conversa: clonar(c) };
}

async function devolverConversa(botId, conversaId, agora) {
  await ensureSchema();
  const c = estado.conversas.get(chaveConversa(botId, conversaId));
  if (!c) return { ok: false, motivo: 'inexistente' };
  if (c.controle === 'ia') return { ok: true, ja: true, conversa: clonar(c) };
  c.controle = 'ia';
  c.versao += 1;
  c.assumido_em = null;
  c.atualizado_em = agora;
  return { ok: true, ja: false, conversa: clonar(c) };
}

async function marcarNaoLidas(botId, conversaId, n) {
  const c = estado.conversas.get(chaveConversa(botId, conversaId));
  if (!c) return;
  c.nao_lidas = n;
}

async function buscarIdempotencia(chave) {
  await ensureSchema();
  const v = estado.envios.get(chave);
  return v ? clonar(v) : null;
}

async function gravarIdempotencia(chave, registro) {
  await ensureSchema();
  if (estado.envios.has(chave)) return { gravou: false, registro: clonar(estado.envios.get(chave)) };
  estado.envios.set(chave, registro);
  return { gravou: true, registro: clonar(registro) };
}

async function inserirAlerta(alerta) {
  await ensureSchema();
  estado.seqAlerta += 1;
  const row = Object.assign({ seq: estado.seqAlerta }, alerta);
  estado.alertas.push(row);
  return clonar(row);
}

async function listarAlertas(botId, limite) {
  await ensureSchema();
  return estado.alertas
    .filter(function (a) { return a.bot_id === botId; })
    .sort(function (a, b) { return b.ts - a.ts || b.seq - a.seq; })
    .slice(0, limite || 20)
    .map(clonar);
}

async function salvarConexao(botId, dados) {
  await ensureSchema();
  estado.conexoes.set(botId, Object.assign({ bot_id: botId, atualizado_em: agoraMs() }, dados));
  if (dados.estado) await atualizarEstadoBot(botId, dados.estado);
  return clonar(estado.conexoes.get(botId));
}

async function lerConexao(botId) {
  await ensureSchema();
  const c = estado.conexoes.get(botId);
  return c ? clonar(c) : null;
}

async function lerConfig() {
  await ensureSchema();
  return clonar(estado.config);
}

async function salvarConfig(parcial) {
  await ensureSchema();
  estado.config = Object.assign({}, estado.config, parcial);
  return clonar(estado.config);
}

async function listarMensagensBot(botId) {
  await ensureSchema();
  return estado.mensagens.filter(function (m) { return m.bot_id === botId; }).map(clonar);
}

module.exports = {
  reset,
  ensureSchema,
  listarBots,
  obterBot,
  obterBotPorInstancia,
  criarBot,
  atualizarEstadoBot,
  listarConversas,
  obterConversa,
  obterConversaPorJid,
  upsertConversa,
  inserirMensagem,
  listarMensagens,
  atualizarStatusMensagem,
  assumirConversa,
  devolverConversa,
  marcarNaoLidas,
  buscarIdempotencia,
  gravarIdempotencia,
  inserirAlerta,
  listarAlertas,
  salvarConexao,
  lerConexao,
  lerConfig,
  salvarConfig,
  listarMensagensBot
};
