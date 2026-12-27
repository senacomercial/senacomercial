// Cliente da Evolution API v2. A chave fica só no servidor.
// Em teste, JARVIS_PREVENDAS_EVOLUTION_MOCK=1 usa o simulador em memória.

const cfg = require('./pre-vendas-config');

let mockEstado = null;

function criarMock() {
  return {
    instancias: new Map(),
    envios: [],
    falharProximo: null,
    atrasoMs: 0,
    lids: new Map(),
    telefones: new Map()
  };
}

function getMock() {
  if (!mockEstado) mockEstado = criarMock();
  return mockEstado;
}

function resetEvolutionMock() {
  mockEstado = criarMock();
}

function instanciaMock(nome) {
  const m = getMock();
  if (!m.instancias.has(nome)) {
    m.instancias.set(nome, {
      state: 'close',
      qr: {
        pairingCode: null,
        code: '2@qr-teste-' + nome,
        base64: 'data:image/png;base64,AAAAQRTESTE',
        count: 1
      }
    });
  }
  return m.instancias.get(nome);
}

async function pedir(caminho, opcoes) {
  if (cfg.evolutionMock()) {
    return pedirMock(caminho, opcoes || {});
  }
  if (!cfg.evolutionConfigurado()) {
    const err = new Error('evolution nao configurada');
    err.code = 'EVOLUTION_OFF';
    throw err;
  }
  const url = cfg.evolutionUrl() + caminho;
  const headers = Object.assign({
    apikey: cfg.evolutionKey(),
    Accept: 'application/json'
  }, (opcoes && opcoes.headers) || {});
  const res = await fetch(url, Object.assign({}, opcoes, { headers: headers }));
  const texto = await res.text();
  let json = null;
  try { json = texto ? JSON.parse(texto) : null; } catch (e) { json = { bruto: texto }; }
  if (!res.ok) {
    const err = new Error('evolution http ' + res.status);
    err.code = 'EVOLUTION_HTTP';
    err.status = res.status;
    throw err;
  }
  return json;
}

async function pedirMock(caminho, opcoes) {
  const m = getMock();
  if (m.falharProximo) {
    const err = m.falharProximo;
    m.falharProximo = null;
    if (m.falhaAposEnvio && /^\/message\/sendText\//.test(caminho)) {
      let body = {};
      try { body = opcoes.body ? JSON.parse(opcoes.body) : {}; } catch (e) { body = {}; }
      m.envios.push({
        instance: decodeURIComponent((/^\/message\/sendText\/([^/?]+)/.exec(caminho) || [])[1] || ''),
        number: body.number,
        text: body.text || '',
        id: 'MOCK-AMBIGUO'
      });
      m.falhaAposEnvio = false;
    }
    throw err;
  }
  const metodo = String((opcoes && opcoes.method) || 'GET').toUpperCase();
  let match = /^\/instance\/connectionState\/([^/?]+)/.exec(caminho);
  if (match && metodo === 'GET') {
    const inst = instanciaMock(decodeURIComponent(match[1]));
    return { instance: { instanceName: decodeURIComponent(match[1]), state: inst.state } };
  }
  match = /^\/instance\/connect\/([^/?]+)/.exec(caminho);
  if (match && metodo === 'GET') {
    const inst = instanciaMock(decodeURIComponent(match[1]));
    return Object.assign({}, inst.qr);
  }
  match = /^\/chat\/findContacts\/([^/?]+)/.exec(caminho);
  if (match && metodo === 'POST') {
    let body = {};
    try { body = opcoes.body ? JSON.parse(opcoes.body) : {}; } catch (e) { body = {}; }
    const jid = body.where && body.where.remoteJid;
    const tel = jid && m.telefones.get(String(jid));
    if (!tel) return [];
    return [{ id: String(jid), remoteJid: String(jid), number: tel, pushName: 'mock' }];
  }
  match = /^\/chat\/fetchLid\/([^/?]+)/.exec(caminho);
  if (match && metodo === 'POST') {
    let body = {};
    try { body = opcoes.body ? JSON.parse(opcoes.body) : {}; } catch (e) { body = {}; }
    const number = String(body.number || '');
    const lid = m.lids.get(number) || null;
    return { wuid: number + '@s.whatsapp.net', lid: lid };
  }
  match = /^\/message\/sendText\/([^/?]+)/.exec(caminho);
  if (match && metodo === 'POST') {
    let body = {};
    try { body = opcoes.body ? JSON.parse(opcoes.body) : {}; } catch (e) { body = {}; }
    const id = 'MOCK' + String(m.envios.length + 1).padStart(6, '0');
    const item = {
      instance: decodeURIComponent(match[1]),
      number: body.number,
      text: body.text || (body.textMessage && body.textMessage.text) || '',
      id: id
    };
    m.envios.push(item);
    if (m.atrasoMs) await new Promise(function (r) { setTimeout(r, m.atrasoMs); });
    return { key: { id: id, fromMe: true, remoteJid: String(body.number || '') + '@s.whatsapp.net' }, status: 'PENDING' };
  }
  const err = new Error('rota mock inexistente ' + caminho);
  err.code = 'EVOLUTION_MOCK';
  throw err;
}

async function estadoConexao(instanceName) {
  return pedir('/instance/connectionState/' + encodeURIComponent(instanceName), { method: 'GET' });
}

async function obterQr(instanceName) {
  return pedir('/instance/connect/' + encodeURIComponent(instanceName), { method: 'GET' });
}

async function buscarContato(instanceName, remoteJid) {
  return pedir('/chat/findContacts/' + encodeURIComponent(instanceName), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ where: { remoteJid: String(remoteJid) } })
  });
}

async function buscarLid(instanceName, number) {
  return pedir('/chat/fetchLid/' + encodeURIComponent(instanceName), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: String(number) })
  });
}

async function enviarTexto(instanceName, number, text) {
  return pedir('/message/sendText/' + encodeURIComponent(instanceName), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: String(number), text: String(text) })
  });
}

function definirEstadoMock(instanceName, state) {
  instanciaMock(instanceName).state = state;
}

function enviosMock() {
  return getMock().envios.slice();
}

function atrasarEnvioMock(ms) {
  getMock().atrasoMs = Number(ms) || 0;
}

function definirMapeamentoMock(lid, telefone) {
  const m = getMock();
  m.lids.set(String(telefone), String(lid));
  m.telefones.set(String(lid), String(telefone));
}

function falharProximoEnvio(err, aposEnvio) {
  const m = getMock();
  m.falharProximo = err;
  m.falhaAposEnvio = Boolean(aposEnvio);
}

module.exports = {
  estadoConexao,
  obterQr,
  enviarTexto,
  buscarContato,
  buscarLid,
  resetEvolutionMock,
  definirMapeamentoMock,
  definirEstadoMock,
  enviosMock,
  atrasarEnvioMock,
  falharProximoEnvio,
  getMock
};
