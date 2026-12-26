// Interpreta eventos da Evolution API v2. Ignora grupos e status/broadcast.

const { horaLocal } = require('./pre-vendas-metricas');
const { resolverIdentidade, telefoneDeJidTelefone, ehLid } = require('./pre-vendas-identidade');
const evo = require('./pre-vendas-evolution');
const cfg = require('./pre-vendas-config');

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

  if (evento === 'contacts.upsert' || evento === 'contacts.update' || evento === 'contacts_upsert' || evento === 'contacts_update') {
    const data = body.data || {};
    const lista = Array.isArray(data) ? data : [data];
    let ligados = 0;
    for (const item of lista) {
      const ok = await registrarContato(store, bot, item);
      if (ok) ligados += 1;
    }
    return { ok: true, evento: evento, bot: bot.id, ligados: ligados };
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

async function completarIdentidade(store, bot, ident) {
  ident = Object.assign({}, ident);
  if (ident.lid && ident.telefone) {
    await store.salvarMapeamento(bot.id, ident.lid, ident.telefone);
    return ident;
  }
  if (ident.lid && !ident.telefone) {
    const mapa = await store.lerMapeamentoPorLid(bot.id, ident.lid);
    if (mapa && mapa.telefone) ident.telefone = mapa.telefone;
  }
  if (ident.telefone && !ident.lid) {
    const mapa = await store.lerMapeamentoPorTelefone(bot.id, ident.telefone);
    if (mapa && mapa.lid) ident.lid = mapa.lid;
  }
  if ((!ident.telefone && ident.lid) || (!ident.lid && ident.telefone)) {
    try {
      if (ident.lid && !ident.telefone && (cfg.evolutionConfigurado() || cfg.evolutionMock())) {
        const contatos = await evo.buscarContato(bot.instancia, ident.lid);
        const lista = Array.isArray(contatos) ? contatos : [];
        const n = lista[0] && (lista[0].number || lista[0].remoteJid);
        const tel = telefoneDeJidTelefone(n || '');
        if (tel) ident.telefone = tel;
      }
      if (ident.telefone && !ident.lid && (cfg.evolutionConfigurado() || cfg.evolutionMock())) {
        const r = await evo.buscarLid(bot.instancia, ident.telefone);
        if (r && r.lid && ehLid(r.lid)) ident.lid = r.lid;
      }
    } catch (e) {
      // v2.3.8 pode não ter /chat/fetchLid; segue sem mapeamento remoto.
    }
  }
  if (ident.lid && ident.telefone) {
    await store.salvarMapeamento(bot.id, ident.lid, ident.telefone);
    ident.jid = ident.telefone + '@s.whatsapp.net';
    ident.resolvido = true;
  }
  return ident;
}

async function registrarContato(store, bot, item) {
  const ident = await completarIdentidade(store, bot, resolverIdentidade({
    remoteJid: item.remoteJid || item.id || item.jid,
    remoteJidAlt: item.remoteJidAlt,
    senderPn: item.senderPn || item.number,
    key: {
      remoteJid: item.remoteJid || item.id,
      remoteJidAlt: item.remoteJidAlt,
      senderPn: item.senderPn || item.number
    }
  }));
  if (ident.lid && ident.telefone) {
    await store.upsertConversa({
      bot_id: bot.id,
      jid: ident.jid,
      lid: ident.lid,
      telefone: ident.telefone,
      nome: item.pushName || item.name
    });
    return true;
  }
  return false;
}

async function aplicarBloqueioIdentidade(store, bot, conversa, ident) {
  if (!conversa) return conversa;
  if (ident.telefone && ident.lid) {
    const outra = await store.obterConversaPorJid(bot.id, ident.lid);
    if (outra && outra.id !== conversa.id && outra.controle === 'humano' && conversa.controle !== 'humano') {
      return store.definirControle(bot.id, conversa.id, 'humano', Date.now());
    }
    const porTel = await store.obterConversaPorJid(bot.id, ident.telefone);
    if (porTel && porTel.id !== conversa.id && porTel.controle === 'humano' && conversa.controle !== 'humano') {
      return store.definirControle(bot.id, conversa.id, 'humano', Date.now());
    }
    return conversa;
  }
  if (ident.telefone && !ident.lid && await store.existeLidHumanoNaoResolvido(bot.id)) {
    if (conversa.controle !== 'humano') return store.definirControle(bot.id, conversa.id, 'humano', Date.now());
  }
  if (ident.lid && !ident.telefone && await store.existeTelefoneHumanoSemLid(bot.id)) {
    if (conversa.controle !== 'humano') return store.definirControle(bot.id, conversa.id, 'humano', Date.now());
  }
  return conversa;
}

async function gravarMensagem(store, bot, data, origem) {
  let ident = await completarIdentidade(store, bot, resolverIdentidade(data));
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
  let conversa = await store.upsertConversa({
    bot_id: bot.id,
    jid: jid,
    lid: ident.lid || '',
    telefone: telefone,
    nome: fromMe ? undefined : nome,
    ultima_msg: texto,
    ultima_hora: horaLocal(ts),
    atualizado_em: ts
  });
  conversa = await aplicarBloqueioIdentidade(store, bot, conversa, ident) || conversa;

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
  resolverIdentidade,
  completarIdentidade
};
