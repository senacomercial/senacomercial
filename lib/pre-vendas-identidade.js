// Unifica telefone (@s.whatsapp.net) e LID (@lid) da Evolution v2.3.6+.
const { soDigitos } = require('./pre-vendas-config');

function jidLimpo(v) {
  return String(v || '').trim();
}

function ehLid(jid) {
  return /@lid$/i.test(jidLimpo(jid));
}

function ehTelefoneJid(jid) {
  const j = jidLimpo(jid).toLowerCase();
  return j.indexOf('@s.whatsapp.net') >= 0 || j.indexOf('@c.us') >= 0;
}

function telefoneDeJidTelefone(jid) {
  if (!ehTelefoneJid(jid) && !/^\d{8,15}$/.test(jidLimpo(jid))) return '';
  if (ehLid(jid)) return '';
  const d = soDigitos(String(jid).split('@')[0]);
  return d.length >= 8 && d.length <= 15 ? d : '';
}

function resolverIdentidade(data) {
  const key = (data && data.key) || {};
  const remote = jidLimpo(key.remoteJid || (data && data.remoteJid) || (data && data.jid) || '');
  const alt = jidLimpo(key.remoteJidAlt || (data && data.remoteJidAlt) || '');
  const senderPn = jidLimpo(key.senderPn || (data && data.senderPn) || '');
  const participantAlt = jidLimpo(key.participantAlt || (data && data.participantAlt) || '');
  const candidatos = [remote, alt, senderPn, participantAlt].filter(Boolean);

  let jidTelefone = '';
  let lid = '';
  for (const c of candidatos) {
    if (!jidTelefone && ehTelefoneJid(c)) jidTelefone = c;
    if (!lid && ehLid(c)) lid = c;
  }
  if (!jidTelefone && remote && !ehLid(remote) && remote.indexOf('@') < 0) {
    const d = telefoneDeJidTelefone(remote);
    if (d) jidTelefone = d + '@s.whatsapp.net';
  }

  const telefone = jidTelefone ? telefoneDeJidTelefone(jidTelefone) : '';
  const jidCanonico = telefone ? (telefone + '@s.whatsapp.net') : (lid || remote);
  return {
    remoteJid: remote,
    remoteJidAlt: alt,
    lid: lid,
    telefone: telefone,
    jid: jidCanonico,
    resolvido: Boolean(telefone)
  };
}

function telefoneResolvido(conversa) {
  if (!conversa) return '';
  const tel = telefoneDeJidTelefone(conversa.telefone || '');
  if (tel && !ehLid(conversa.jid)) return tel;
  if (tel && conversa.lid && conversa.telefone === tel) return tel;
  if (ehTelefoneJid(conversa.jid)) return telefoneDeJidTelefone(conversa.jid);
  return '';
}

module.exports = {
  ehLid,
  ehTelefoneJid,
  telefoneDeJidTelefone,
  resolverIdentidade,
  telefoneResolvido
};
