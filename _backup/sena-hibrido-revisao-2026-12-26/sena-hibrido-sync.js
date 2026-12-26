// Espelhamento de mão única Drive -> Neon.
// Carga inicial, changes.watch, idempotência, fora de ordem, concorrência e conferência.
// Nunca escreve no Drive. Arquivo removido, na lixeira ou em _backup fica inativo.

const crypto = require('crypto');
const cfg = require('./sena-hibrido-config');
const md = require('./sena-hibrido-md');
const { getStore } = require('./sena-hibrido-db');
const { getDrive } = require('./sena-hibrido-drive');

function hashTexto(texto) {
  return crypto.createHash('sha256').update(String(texto || '')).digest('hex');
}

function donoLock() {
  return 'sync-' + crypto.randomBytes(6).toString('hex');
}

async function comLock(fn) {
  const store = getStore();
  const dono = donoLock();
  const ok = await store.adquirirLock(dono, cfg.lockTtlMs());
  if (!ok) {
    await store.salvarEstadoSync({ pending: true });
    return { ok: false, ocupado: true };
  }
  try {
    const resultado = await fn(store);
    const estado = await store.lerEstadoSync();
    if (estado.pending) {
      await store.salvarEstadoSync({ pending: false });
    }
    return Object.assign({ ok: true, ocupado: false }, resultado || {});
  } finally {
    await store.liberarLock(dono);
  }
}

async function caminhoDoArquivo(store, drive, file, raizId) {
  if (file && file.caminho) return file.caminho;
  const nomes = [];
  let atual = file;
  const vistos = new Set();
  while (atual) {
    if (vistos.has(atual.id)) break;
    vistos.add(atual.id);
    if (atual.id === raizId) {
      return nomes.reverse().join('/');
    }
    nomes.push(atual.name);
    const parentId = atual.parents && atual.parents[0];
    if (!parentId) break;
    if (parentId === raizId) {
      return nomes.reverse().join('/');
    }
    const cached = await store.lerPasta(parentId);
    if (cached && cached.caminho != null) {
      const prefix = cached.caminho ? cached.caminho + '/' : '';
      return prefix + nomes.reverse().join('/');
    }
    try {
      atual = await drive.getFile(parentId);
      if (atual && atual.mimeType === 'application/vnd.google-apps.folder') {
        await store.salvarPasta({ id: atual.id, nome: atual.name, parent_id: (atual.parents && atual.parents[0]) || '', caminho: '' });
      }
    } catch (e) {
      break;
    }
  }
  return null;
}

async function indexarPastas(store, drive, folderId, caminho) {
  await store.salvarPasta({ id: folderId, nome: caminho.split('/').pop() || 'raiz', parent_id: '', caminho: caminho });
  const filhos = await drive.listChildren(folderId);
  const arquivos = [];
  for (let i = 0; i < filhos.length; i++) {
    const f = filhos[i];
    const rel = caminho ? (caminho + '/' + f.name) : f.name;
    if (f.mimeType === 'application/vnd.google-apps.folder') {
      if (cfg.segmentosProibidos().indexOf(f.name) !== -1) continue;
      const sub = await indexarPastas(store, drive, f.id, rel);
      sub.forEach(function (x) { arquivos.push(x); });
    } else {
      f.caminho = rel;
      arquivos.push(f);
    }
  }
  return arquivos;
}

async function aplicarArquivo(store, drive, file, caminho, motivoInativo) {
  const classe = md.classificarArquivo(caminho, { nome: file.name, mimeType: file.mimeType });
  const inativo = Boolean(motivoInativo) || Boolean(file.trashed) || (classe.ok && classe.inativo) || md.emBackup(caminho);
  if (!classe.ok && !motivoInativo) {
    const existente = await store.lerArquivo(file.id);
    if (existente && existente.ativo) {
      await store.upsertArquivo({
        file_id: file.id,
        caminho: caminho || existente.caminho,
        tipo: existente.tipo,
        nome: file.name || existente.nome,
        md5: file.md5Checksum || existente.md5,
        modified_time: file.modifiedTime || existente.modified_time,
        ativo: false,
        inativo_motivo: 'fora-do-escopo',
        conteudo_hash: existente.conteudo_hash
      });
      await store.marcarRegistrosDoArquivo(file.id, true, 'fora-do-escopo');
      return { aplicado: true, inativo: true };
    }
    return { aplicado: false, ignorado: true };
  }

  const tipo = classe.ok ? classe.tipo : ((await store.lerArquivo(file.id)) || {}).tipo;
  if (!tipo) return { aplicado: false, ignorado: true };

  let texto = '';
  if (!inativo && !file.removed) {
    texto = file.conteudo != null ? String(file.conteudo) : await drive.downloadText(file.id);
  }
  const gravacao = await store.upsertArquivo({
    file_id: file.id,
    caminho: caminho,
    tipo: tipo,
    nome: file.name || '',
    md5: file.md5Checksum || '',
    modified_time: file.modifiedTime || '',
    ativo: !inativo,
    inativo_motivo: inativo ? (motivoInativo || (file.trashed ? 'lixeira' : (md.emBackup(caminho) ? 'backup' : 'inativo'))) : '',
    conteudo_hash: texto ? hashTexto(texto) : ''
  });
  if (gravacao.ignorado) return { aplicado: false, foraDeOrdem: true };

  if (inativo) {
    await store.marcarRegistrosDoArquivo(file.id, true, motivoInativo || (file.trashed ? 'lixeira' : 'backup'));
    return { aplicado: true, inativo: true };
  }

  await store.marcarRegistrosDoArquivo(file.id, false, '');
  if (tipo === 'cliente') {
    const cli = md.parseCliente(caminho, texto);
    cli.file_id = file.id;
    cli.inativo = false;
    await store.upsertCliente(cli);
  } else if (tipo === 'tarefa') {
    const tarefas = md.parseTarefas(caminho, texto);
    for (let i = 0; i < tarefas.length; i++) {
      const t = tarefas[i];
      t.file_id = file.id;
      t.inativo = false;
      await store.upsertTarefa(t);
    }
  } else if (tipo === 'financeiro') {
    const fin = md.parseFinanceiro(caminho, texto);
    for (let i = 0; i < fin.lancamentos.length; i++) {
      const l = fin.lancamentos[i];
      l.file_id = file.id;
      l.inativo = false;
      await store.upsertLancamento(l);
    }
  }
  return { aplicado: true, inativo: false, tipo: tipo };
}

async function marcarRemovido(store, fileId, motivo) {
  const existente = await store.lerArquivo(fileId);
  if (!existente) return { aplicado: false };
  await store.upsertArquivo(Object.assign({}, existente, {
    ativo: false,
    inativo_motivo: motivo,
    modified_time: existente.modified_time
  }));
  await store.marcarRegistrosDoArquivo(fileId, true, motivo);
  return { aplicado: true, inativo: true };
}

async function cargaInicial() {
  return comLock(async function (store) {
    const drive = getDrive();
    const raiz = cfg.raizCofreId();
    const arquivos = await indexarPastas(store, drive, raiz, '');
    let aplicados = 0;
    let ignorados = 0;
    for (let i = 0; i < arquivos.length; i++) {
      const f = arquivos[i];
      const r = await aplicarArquivo(store, drive, f, f.caminho, f.trashed ? 'lixeira' : '');
      if (r.aplicado) aplicados += 1;
      else ignorados += 1;
    }
    let token = '';
    try { token = await drive.getStartPageToken(); } catch (e) { token = ''; }
    await store.salvarEstadoSync({ page_token: token, ultima_carga_em: Date.now(), pending: false });
    return { aplicados: aplicados, ignorados: ignorados, page_token: token };
  });
}

async function puxarMudancas() {
  return comLock(async function (store) {
    const drive = getDrive();
    const estado = await store.lerEstadoSync();
    let token = estado.page_token;
    if (!token) {
      token = await drive.getStartPageToken();
    }
    let aplicadas = 0;
    let pagina = token;
    let novoStart = token;
    for (let volta = 0; volta < 20; volta++) {
      const lista = await drive.listChanges(pagina);
      const changes = lista.changes || [];
      for (let i = 0; i < changes.length; i++) {
        const ch = changes[i];
        const fileId = ch.fileId || (ch.file && ch.file.id);
        if (!fileId) continue;
        if (ch.removed || !ch.file) {
          const r = await marcarRemovido(store, fileId, 'removido');
          if (r.aplicado) aplicadas += 1;
          continue;
        }
        const file = ch.file;
        if (file.mimeType === 'application/vnd.google-apps.folder') {
          const caminhoPasta = await caminhoDoArquivo(store, drive, file, cfg.raizCofreId());
          if (caminhoPasta != null) {
            await store.salvarPasta({
              id: file.id,
              nome: file.name,
              parent_id: (file.parents && file.parents[0]) || '',
              caminho: caminhoPasta
            });
          }
          continue;
        }
        const caminho = await caminhoDoArquivo(store, drive, file, cfg.raizCofreId());
        if (caminho == null) {
          const existente = await store.lerArquivo(fileId);
          if (existente) {
            await marcarRemovido(store, fileId, 'fora-do-cofre');
            aplicadas += 1;
          }
          continue;
        }
        const motivo = file.trashed ? 'lixeira' : (md.emBackup(caminho) ? 'backup' : '');
        const r = await aplicarArquivo(store, drive, file, caminho, motivo);
        if (r.aplicado) aplicadas += 1;
      }
      if (lista.nextPageToken) {
        pagina = lista.nextPageToken;
        continue;
      }
      novoStart = lista.newStartPageToken || pagina;
      break;
    }
    await store.salvarEstadoSync({ page_token: novoStart, ultima_sync_em: Date.now() });
    return { aplicadas: aplicadas, page_token: novoStart };
  });
}

async function processarWebhook(headers) {
  const store = getStore();
  const channelId = String((headers && (headers['x-goog-channel-id'] || headers['X-Goog-Channel-ID'])) || '');
  const resourceState = String((headers && (headers['x-goog-resource-state'] || headers['X-Goog-Resource-State'])) || '');
  const messageNumber = String((headers && (headers['x-goog-message-number'] || headers['X-Goog-Message-Number'])) || '');
  const token = String((headers && (headers['x-goog-channel-token'] || headers['X-Goog-Channel-Token'])) || '');
  const esperado = cfg.chaves().webhook;
  if (!esperado || !cfg.chaveOk(token, esperado)) {
    return { ok: false, status: 401, erro: 'nao autorizado' };
  }
  const canal = await store.lerCanalAtivo();
  if (canal && canal.id && channelId && canal.id !== channelId) {
    return { ok: false, status: 401, erro: 'canal desconhecido' };
  }
  const chave = channelId + ':' + messageNumber + ':' + resourceState;
  const reg = await store.registrarWebhook(chave, { channelId: channelId, resourceState: resourceState, messageNumber: messageNumber });
  if (reg.duplicado) return { ok: true, status: 200, duplicado: true };
  if (resourceState === 'sync') return { ok: true, status: 200, sync: true };
  const puxado = await puxarMudancas();
  return { ok: true, status: 200, duplicado: false, puxado: puxado };
}

async function criarOuRenovarCanal() {
  const drive = getDrive();
  const store = getStore();
  const address = cfg.webhookUrl();
  const token = cfg.chaves().webhook;
  if (!address || !token) {
    const err = new Error('webhook nao configurado');
    err.code = 'NO_WEBHOOK';
    throw err;
  }
  let estado = await store.lerEstadoSync();
  if (!estado.page_token) {
    const carga = await cargaInicial();
    if (carga.ocupado) return carga;
    estado = await store.lerEstadoSync();
  }
  const atual = await store.lerCanalAtivo();
  if (atual && atual.id && atual.resource_id && drive.stopChannel) {
    try { await drive.stopChannel(atual); } catch (e) { /* canal antigo pode já ter expirado */ }
  }
  const id = 'sena-' + crypto.randomBytes(8).toString('hex');
  const expiration = Date.now() + cfg.canalTtlMs();
  const watch = await drive.watchChanges(estado.page_token, {
    id: id,
    address: address,
    token: token,
    expiration: expiration
  });
  await store.salvarCanal({
    id: id,
    resource_id: watch.resourceId || watch.resource_id || '',
    expiration: Number(watch.expiration) || expiration,
    page_token: estado.page_token
  });
  return { ok: true, canal_id: id, expiration: Number(watch.expiration) || expiration };
}

function chaveAviso(tipo, registroId, motivo) {
  return tipo + ':' + registroId + ':' + motivo;
}

async function conferir() {
  return comLock(async function (store) {
    const drive = getDrive();
    const raiz = cfg.raizCofreId();
    const arquivosDrive = await indexarPastas(store, drive, raiz, '');
    const noEscopo = [];
    for (let i = 0; i < arquivosDrive.length; i++) {
      const f = arquivosDrive[i];
      const classe = md.classificarArquivo(f.caminho, { nome: f.name, mimeType: f.mimeType });
      if (classe.ok) noEscopo.push({ file: f, classe: classe });
    }
    const neonArquivos = await store.listarArquivos();
    const porId = new Map();
    neonArquivos.forEach(function (a) { porId.set(a.file_id, a); });
    const abertos = [];

    for (let i = 0; i < noEscopo.length; i++) {
      const item = noEscopo[i];
      const f = item.file;
      const copia = porId.get(f.id);
      const inativoDrive = Boolean(f.trashed) || item.classe.inativo;
      if (!copia) {
        const id = chaveAviso(item.classe.tipo, f.id, 'ausente-no-neon');
        await store.gravarAviso({
          id: id,
          tipo: item.classe.tipo,
          registro_id: f.id,
          caminho: f.caminho,
          motivo: 'ausente-no-neon',
          detalhe: 'arquivo no Drive sem copia no Neon'
        });
        abertos.push(id);
        continue;
      }
      if (inativoDrive && copia.ativo) {
        const id = chaveAviso(item.classe.tipo, f.id, 'deveria-estar-inativo');
        await store.gravarAviso({
          id: id,
          tipo: item.classe.tipo,
          registro_id: f.id,
          caminho: f.caminho,
          motivo: 'deveria-estar-inativo',
          detalhe: 'Drive marca lixeira ou _backup e a copia ainda esta ativa'
        });
        abertos.push(id);
      }
      if (!inativoDrive && copia.ativo && f.md5Checksum && copia.md5 && f.md5Checksum !== copia.md5) {
        const id = chaveAviso(item.classe.tipo, f.id, 'conteudo-diferente');
        await store.gravarAviso({
          id: id,
          tipo: item.classe.tipo,
          registro_id: f.id,
          caminho: f.caminho,
          motivo: 'conteudo-diferente',
          detalhe: 'md5 do Drive difere da copia'
        });
        abertos.push(id);
      }
      if (!inativoDrive && !copia.ativo) {
        const id = chaveAviso(item.classe.tipo, f.id, 'inativo-indevido');
        await store.gravarAviso({
          id: id,
          tipo: item.classe.tipo,
          registro_id: f.id,
          caminho: f.caminho,
          motivo: 'inativo-indevido',
          detalhe: 'arquivo ativo no Drive e inativo na copia'
        });
        abertos.push(id);
      }
    }

    const idsDrive = new Set(noEscopo.map(function (x) { return x.file.id; }));
    for (let i = 0; i < neonArquivos.length; i++) {
      const a = neonArquivos[i];
      if (a.ativo && !idsDrive.has(a.file_id)) {
        let motivo = 'sumiu-do-drive';
        try {
          const f = await drive.getFile(a.file_id);
          if (f && f.trashed) motivo = 'lixeira';
          else {
            const caminho = await caminhoDoArquivo(store, drive, f, raiz);
            if (caminho && md.emBackup(caminho)) motivo = 'backup';
            else if (caminho == null) motivo = 'fora-do-cofre';
            else motivo = 'fora-do-escopo';
          }
        } catch (e) {
          motivo = 'sumiu-do-drive';
        }
        const id = chaveAviso(a.tipo, a.file_id, motivo);
        await store.gravarAviso({
          id: id,
          tipo: a.tipo,
          registro_id: a.file_id,
          caminho: a.caminho,
          motivo: motivo,
          detalhe: 'copia ativa no Neon sem correspondente ativo no Cofre'
        });
        abertos.push(id);
      }
    }

    await store.resolverAvisosExceto(abertos);
    return { avisos: abertos.length, conferido_em: Date.now() };
  });
}

module.exports = {
  cargaInicial,
  puxarMudancas,
  processarWebhook,
  criarOuRenovarCanal,
  conferir,
  aplicarArquivo,
  comLock
};
