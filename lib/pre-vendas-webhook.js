// Interpreta eventos da Evolution API v2. Ignora grupos e status/broadcast.

const { horaLocal } = require('./pre-vendas-metricas');
const { resolverIdentidade } = require('./pre-vendas-identidade');

function eventoNome(body) {
  return String((body && (body.event || body.evento)) || '').toLowerCase().replace(/_/g, '.');
}

function jidDe(data) {
  const ident = resolverIdentidade(data);
  return ident.jid || ident.remoteJid || '';
}

function foraDeEscopo(jid, data) {
  const ident = resolverIdentidade(data || { remoteJid: jid });
  const ids = [jid, ident.remoteJid, ident.remoteJidAlt, ident.lid, ident.jid];
  for (const raw of ids) {
    const j = String(raw || '').toLowerCase();
    if (!j) continue;
    if (j.indexOf('@g.us') >= 0) return true;
    if (j.indexOf('@broadcast') >= 0) return true;
    if (j.indexOf('status@') === 0) return true;
    if (j.indexOf('@newsletter') >= 0) return true;
  }
  if (!ident.jid && !jid) return true;
  if (data && (data.isGroup === true || data.group === true)) return true;
  return false;
}

function textoMensagem(message) {
  if (!message || typeof message !== 'object') return '';
  if (typeof message.conversation === 'string') return message.conversation;
  if (message.extendedTextMessage && message.extendedTextMessage.text) return String(message.extendedTextMessage.text);
  if (message.imageMessage && message.imageMessage.caption) return String(message.imageMessage.caption);
  if (message.videoMessage && message.videoMessage.caption) return String(message.videoMessage.caption);
  if (message.documentMessage && (message.documentMessage.caption || message.documentMessage.fileName)) {
    return String(message.documentMessage.caption || message.documentMessage.fileName);
  }
  if (message.buttonsResponseMessage && message.buttonsResponseMessage.selectedDisplayText) {
    return String(message.buttonsResponseMessage.selectedDisplayText);
  }
  if (message.listResponseMessage && message.listResponseMessage.title) {
    return String(message.listResponseMessage.title);
  }
  if (message.templateButtonReplyMessage && message.templateButtonReplyMessage.selectedDisplayText) {
    return String(message.templateButtonReplyMessage.selectedDisplayText);
  }
  return '[mídia]';
}

function telefoneDeJid(jid) {
  const ident = resolverIdentidade({ remoteJid: jid, key: { remoteJid: jid } });
  return ident.telefone || '';
}

function tsDe(data) {
  const t = Number((data && (data.messageTimestamp || data.timestamp)) || 0);
  if (!t) return Date.now();
  return t < 1e12 ? t * 1000 : t;
}

function pediuHumano(texto) {
  return /falar com (uma )?pessoa|atendimento humano|quero (um )?humano|n[aã]o (quero|falo) com rob[oô]/i.test(String(texto || ''));
}

async function processarWebhook(store, body) {
  const evento = eventoNome(body);
  const instancia = String((body && (body.instance || body.instanceName)) || '');
  const bot = await store.obterBotPorInstancia(instancia);
  if (!bot) return { ok: true, ignorado: true, motivo: 'instancia desconhecida' };
  if (bot.suspenso) return { ok: true, ignorado: true, motivo: 'bot suspenso' };

  if (evento === 'connection.update' || evento === 'connection_update') {
    const data = body.data || {};
    const estado = String(data.state || data.status || (data.instance && data.instance.state) || 'desconhecido');
    await store.salvarConexao(bot.id, { estado: estado });
    return { ok: true, evento: 'connection.update', bot: bot.id, estado: estado };
  }

  if (evento === 'qrcode.updated' || evento === 'qrcode_updated') {
    const data = body.data || {};
    const qr = data.qrcode || data;
    await store.salvarConexao(bot.id, {
      estado: 'qr',
      qr_base64: qr.base64 || data.base64 || null,
      qr_code: qr.code || data.code || null
    });
    return { ok: true, evento: 'qrcode.updated', bot: bot.id };
  }

  if (evento === 'messages.update' || evento === 'messages_update' || evento === 'send.message' || evento === 'send_message') {
    const data = body.data || {};
    const lista = Array.isArray(data) ? data : [data];
    let atualizadas = 0;
    for (const item of lista) {
      const id = (item.key && item.key.id) || item.id || item.messageId;
      const status = item.status || (item.update && item.update.status) || '';
      if (id && status) {
        const r = await store.atualizarStatusMensagem(bot.id, String(id), String(status));
        if (r) atualizadas += 1;
      }
      if (evento.indexOf('send') >= 0) {
        const gravou = await gravarMensagem(store, bot, item, 'envio');
        if (gravou && gravou.inserida) atualizadas += 1;
      }
    }
    return { ok: true, evento: evento, bot: bot.id, atualizadas: atualizadas };
  }

  if (evento === 'messages.upsert' || evento === 'messages_upsert') {
    const data = body.data || {};
    const lista = Array.isArray(data) ? data : (Array.isArray(data.messages) ? data.messages : [data]);
    const resultados = [];
    for (const item of lista) {
      resultados.push(await gravarMensagem(store, bot, item, 'webhook'));
    }
    return { ok: true, evento: 'messages.upsert', bot: bot.id, resultados: resultados };
  }

  return { ok: true, ignorado: true, motivo: 'evento fora do contrato', evento: evento };
}

async function gravarMensagem(store, bot, data, origem) {
  const ident = resolverIdentidade(data);
  const jid = ident.jid;
  if (foraDeEscopo(jid, data)) return { ignorado: true, motivo: 'grupo ou status' };
  const key = data.key || {};
  const idExterno = String(key.id || data.id || '');
  if (!idExterno) return { ignorado: true, motivo: 'sem id' };
  const fromMe = Boolean(key.fromMe || data.fromMe);
  const texto = textoMensagem(data.message || data);
  const ts = tsDe(data);
  const telefone = ident.telefone;
  const nome = data.pushName || data.notifyName || telefone || ident.lid || jid;
  const conversa = await store.upsertConversa({
    bot_id: bot.id,
    jid: jid,
    lid: ident.lid || '',
    telefone: telefone,
    nome: fromMe ? undefined : nome,
    ultima_msg: texto,
    ultima_hora: horaLocal(ts),
    atualizado_em: ts
  });

  let de = 'lead';
  if (fromMe) de = conversa.controle === 'humano' ? 'hu' : 'ia';

  const grav = await store.inserirMensagem({
    bot_id: bot.id,
    conversa_id: conversa.id,
    id_externo: idExterno,
    de: de,
    texto: texto,
    ts: ts,
    status: data.status || (fromMe ? 'enviada' : 'recebida'),
    origem: origem
  });

  if (grav.inserida && !fromMe) {
    await store.upsertConversa({
      bot_id: bot.id,
      jid: jid,
      lid: ident.lid || conversa.lid,
      telefone: telefone || conversa.telefone,
      nao_lidas: (conversa.nao_lidas || 0) + 1,
      ultima_msg: texto,
      ultima_hora: horaLocal(ts),
      atualizado_em: ts,
      pediu_humano: pediuHumano(texto) ? true : undefined
    });
    if (pediuHumano(texto)) {
      await store.inserirAlerta({
        bot_id: bot.id,
        tipo: 'hum',
        titulo: 'Lead pediu atendimento humano',
        detalhe: (conversa.nome || telefone) + ' · aguardando você',
        ts: ts
      });
    }
  }

  return {
    ignorado: false,
    duplicada: grav.duplicada,
    inserida: grav.inserida,
    conversa_id: conversa.id,
    de: de
  };
}

module.exports = {
  processarWebhook,
  foraDeEscopo,
  eventoNome,
  textoMensagem,
  telefoneDeJid,
  resolverIdentidade
};
