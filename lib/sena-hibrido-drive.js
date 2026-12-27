// Cliente somente leitura da Google Drive API.
// Credenciais só por variável de ambiente. Este módulo nunca cria, altera nem apaga arquivo no Drive.
// Testes injetam global.__senaDriveMock.

const crypto = require('crypto');
const cfg = require('./sena-hibrido-config');

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function chavePrivada() {
  return String(process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '').replace(/\\n/g, '\n');
}

async function tokenAcesso() {
  const direto = cfg.env('GOOGLE_DRIVE_ACCESS_TOKEN');
  if (direto) return direto;
  const email = cfg.env('GOOGLE_SERVICE_ACCOUNT_EMAIL');
  const key = chavePrivada();
  if (!email || !key) {
    const err = new Error('credencial do Drive ausente');
    err.code = 'NO_DRIVE_AUTH';
    throw err;
  }
  const agora = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: email,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: agora,
    exp: agora + 3600
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(header + '.' + claim);
  const jwt = header + '.' + claim + '.' + b64url(signer.sign(key));
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + encodeURIComponent(jwt)
  });
  const body = await resp.json().catch(function () { return {}; });
  if (!resp.ok || !body.access_token) {
    const err = new Error('falha ao obter token do Drive');
    err.code = 'DRIVE_AUTH';
    throw err;
  }
  return body.access_token;
}

async function driveFetch(path, opts) {
  const token = await tokenAcesso();
  const url = path.indexOf('https://') === 0 ? path : ('https://www.googleapis.com/drive/v3/' + path.replace(/^\//, ''));
  const resp = await fetch(url, Object.assign({
    headers: { Authorization: 'Bearer ' + token }
  }, opts || {}));
  if (opts && opts.raw) return resp;
  const text = await resp.text();
  let json = null;
  try { json = text ? JSON.parse(text) : {}; } catch (e) { json = { raw: text }; }
  if (!resp.ok) {
    const err = new Error('Drive HTTP ' + resp.status);
    err.code = 'DRIVE_HTTP';
    err.status = resp.status;
    throw err;
  }
  return json;
}

function clienteReal() {
  return {
    async getStartPageToken() {
      const json = await driveFetch('changes/startPageToken?supportsAllDrives=true');
      return json.startPageToken;
    },
    async listChanges(pageToken) {
      const campos = 'nextPageToken,newStartPageToken,changes(fileId,removed,time,file(id,name,mimeType,parents,trashed,modifiedTime,md5Checksum,size))';
      const json = await driveFetch('changes?pageToken=' + encodeURIComponent(pageToken) + '&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=' + encodeURIComponent(campos));
      return json;
    },
    async getFile(fileId) {
      const campos = 'id,name,mimeType,parents,trashed,modifiedTime,md5Checksum,size';
      return driveFetch('files/' + encodeURIComponent(fileId) + '?supportsAllDrives=true&fields=' + encodeURIComponent(campos));
    },
    async downloadText(fileId) {
      const resp = await driveFetch('files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true', { raw: true });
      if (!resp.ok) {
        const err = new Error('Drive download HTTP ' + resp.status);
        err.code = 'DRIVE_HTTP';
        throw err;
      }
      return await resp.text();
    },
    async listChildren(folderId) {
      const out = [];
      let page = '';
      do {
        const q = "'" + folderId.replace(/'/g, "\\'") + "' in parents and trashed = false";
        const campos = 'nextPageToken,files(id,name,mimeType,parents,trashed,modifiedTime,md5Checksum,size)';
        let path = 'files?q=' + encodeURIComponent(q) + '&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=' + encodeURIComponent(campos);
        if (page) path += '&pageToken=' + encodeURIComponent(page);
        const json = await driveFetch(path);
        (json.files || []).forEach(function (f) { out.push(f); });
        page = json.nextPageToken || '';
      } while (page);
      return out;
    },
    async watchChanges(pageToken, canal) {
      const token = await tokenAcesso();
      const resp = await fetch('https://www.googleapis.com/drive/v3/changes/watch?pageToken=' + encodeURIComponent(pageToken) + '&supportsAllDrives=true', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          id: canal.id,
          type: 'web_hook',
          address: canal.address,
          token: canal.token,
          expiration: canal.expiration
        })
      });
      const json = await resp.json().catch(function () { return {}; });
      if (!resp.ok) {
        const err = new Error('Drive watch HTTP ' + resp.status);
        err.code = 'DRIVE_WATCH';
        throw err;
      }
      return json;
    },
    async stopChannel(canal) {
      const token = await tokenAcesso();
      const resp = await fetch('https://www.googleapis.com/drive/v3/channels/stop', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ id: canal.id, resourceId: canal.resource_id })
      });
      return { ok: resp.ok || resp.status === 404 };
    }
  };
}

function getDrive() {
  if (global.__senaDriveMock) return global.__senaDriveMock;
  return clienteReal();
}

module.exports = { getDrive, tokenAcesso, clienteReal };
