// Drive simulado em memória. Só dados fictícios. Não fala com a conta real.

function createDriveMock() {
  const files = new Map();
  const changes = [];
  let page = 1;
  let watchCalls = 0;
  let stopCalls = 0;
  let writes = 0;
  let gate = null;
  let liberarGate = null;
  let listaBloqueada = false;

  function add(file) {
    files.set(file.id, Object.assign({ trashed: false, parents: [], mimeType: 'text/markdown' }, file));
    return files.get(file.id);
  }

  function registrar(fileId, removed) {
    page += 1;
    const file = files.get(fileId);
    changes.push({
      fileId: fileId,
      removed: Boolean(removed),
      time: new Date().toISOString(),
      file: removed ? null : Object.assign({}, file)
    });
  }

  const api = {
    files: files,
    writes: function () { return writes; },
    watchCalls: function () { return watchCalls; },
    add: add,
    mutate: function (fileId, patch) {
      const atual = files.get(fileId);
      if (!atual) return null;
      Object.assign(atual, patch);
      registrar(fileId, false);
      return atual;
    },
    trash: function (fileId) {
      const atual = files.get(fileId);
      if (!atual) return;
      atual.trashed = true;
      registrar(fileId, false);
    },
    remove: function (fileId) {
      files.delete(fileId);
      registrar(fileId, true);
    },
    async getStartPageToken() { return String(page); },
    async listChanges(pageToken) {
      const desde = Number(pageToken) || 0;
      const filtrado = changes.filter(function (ch, idx) {
        return (idx + 2) > desde;
      });
      return {
        changes: Number(pageToken) >= page ? [] : filtrado,
        newStartPageToken: String(page)
      };
    },
    async getFile(fileId) {
      const f = files.get(fileId);
      if (!f) {
        const err = new Error('nao encontrado');
        err.status = 404;
        throw err;
      }
      return Object.assign({}, f);
    },
    async downloadText(fileId) {
      const f = files.get(fileId);
      if (!f) throw new Error('nao encontrado');
      return String(f.conteudo || '');
    },
    async listChildren(folderId) {
      if (gate) {
        listaBloqueada = true;
        await gate;
      }
      const out = [];
      files.forEach(function (f) {
        if (!f.trashed && f.parents && f.parents[0] === folderId) out.push(Object.assign({}, f));
      });
      return out;
    },
    segurarLista: function () {
      listaBloqueada = false;
      gate = new Promise(function (resolve) { liberarGate = resolve; });
    },
    liberarLista: function () {
      if (liberarGate) liberarGate();
      gate = null;
      liberarGate = null;
      listaBloqueada = false;
    },
    listaEstaBloqueada: function () { return listaBloqueada; },
    async watchChanges(pageToken, canal) {
      watchCalls += 1;
      return { resourceId: 'res-' + canal.id, expiration: canal.expiration, pageToken: pageToken };
    },
    async stopChannel() {
      stopCalls += 1;
      return { ok: true };
    },
    reset: function () {
      files.clear();
      changes.length = 0;
      page = 1;
      watchCalls = 0;
      stopCalls = 0;
      writes = 0;
      if (liberarGate) liberarGate();
      gate = null;
      liberarGate = null;
      listaBloqueada = false;
    }
  };
  return api;
}

function montarCofreFicticio(drive, raizId) {
  const fs = require('fs');
  const path = require('path');
  const base = path.join(__dirname, '..', 'exemplos', 'cofre-ficticio');

  function pasta(id, name, parent) {
    drive.add({ id: id, name: name, mimeType: 'application/vnd.google-apps.folder', parents: [parent], conteudo: '' });
  }
  function arquivo(id, name, parent, rel) {
    const conteudo = fs.readFileSync(path.join(base, rel), 'utf8');
    drive.add({
      id: id,
      name: name,
      mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/plain',
      parents: [parent],
      conteudo: conteudo,
      md5Checksum: require('crypto').createHash('md5').update(conteudo).digest('hex'),
      modifiedTime: '2026-01-15T12:00:00.000Z'
    });
  }

  drive.add({ id: raizId, name: 'Agency-Machine', mimeType: 'application/vnd.google-apps.folder', parents: [], conteudo: '' });
  pasta('pasta-00', '00-Direcao', raizId);
  pasta('pasta-fin', 'Financeiro', 'pasta-00');
  pasta('pasta-proj', '02-Projetos', raizId);
  pasta('pasta-alfa', 'Marca-Ficticia-Alfa', 'pasta-proj');
  pasta('pasta-beta', 'Marca-Ficticia-Beta', 'pasta-proj');
  pasta('pasta-claude', '.claude', raizId);
  pasta('pasta-skills', 'skills', 'pasta-claude');
  pasta('pasta-backup', '_backup', raizId);

  arquivo('file-tar', 'Tarefas-Pendentes.md', 'pasta-00', '00-Direcao/Tarefas-Pendentes.md');
  arquivo('file-fin', '2026-01.md', 'pasta-fin', '00-Direcao/Financeiro/2026-01.md');
  arquivo('file-fin-fev', '2026-02.md', 'pasta-fin', '00-Direcao/Financeiro/2026-02.md');
  arquivo('file-alfa', 'CLAUDE.md', 'pasta-alfa', '02-Projetos/Marca-Ficticia-Alfa/CLAUDE.md');
  arquivo('file-beta', 'CLAUDE.md', 'pasta-beta', '02-Projetos/Marca-Ficticia-Beta/CLAUDE.md');
  arquivo('file-skill', 'nao-espelhar.md', 'pasta-skills', '.claude/skills/nao-espelhar.md');
}

module.exports = { createDriveMock, montarCofreFicticio };
