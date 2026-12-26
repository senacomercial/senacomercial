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

async function puxarMudancasNoStore(store) {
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
}

async function drenarPendencias(store) {
  let puxadas = 0;
  for (let volta = 0; volta < 8; volta++) {
    const estado = await store.lerEstadoSync();
    if (!estado.pending) break;
    await store.salvarEstadoSync({ pending: false });
    await puxarMudancasNoStore(store);
    puxadas += 1;
  }
  return puxadas;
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
    await drenarPendencias(store);
    return Object.assign({ ok: true, ocupado: false }, resultado || {});
  } finally {
    const antes = await store.lerEstadoSync();
    await store.liberarLock(dono);
    const depois = await store.lerEstadoSync();
    if (antes.pending || depois.pending) {
      await store.salvarEstadoSync({ pending: true });
      const deNovo = await store.adquirirLock(dono, cfg.lockTtlMs());
      if (deNovo) {
        try {
          await drenarPendencias(store);
        } finally {
          await store.liberarLock(dono);
        }
      }
    }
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
    if (tipo === 'financeiro') await recomputarCaixa(store);
    return { aplicado: true, inativo: true };
  }

  if (tipo === 'cliente') {
    const cli = md.parseCliente(caminho, texto);
    cli.file_id = file.id;
    cli.inativo = false;
    await store.upsertCliente(cli);
  } else if (tipo === 'tarefa') {
    const tarefas = md.parseTarefas(caminho, texto);
    const ids = [];
    for (let i = 0; i < tarefas.length; i++) {
      const t = tarefas[i];
      t.file_id = file.id;
      t.inativo = false;
      t.inativo_motivo = '';
      ids.push(t.id);
      await store.upsertTarefa(t);
    }
    await store.inativarAusentes(file.id, 'tarefa', ids);
  } else if (tipo === 'financeiro') {
    const fin = md.parseFinanceiro(caminho, texto);
    if (fin.formato === 'caixa') {
      const ids = [];
      const grupos = [].concat(fin.cadastros || [], fin.ajustes || [], fin.estado ? [fin.estado] : []);
      for (let i = 0; i < grupos.length; i++) {
        const item = grupos[i];
        item.file_id = file.id;
        item.inativo = false;
        item.inativo_motivo = '';
        ids.push(item.id);
        await store.upsertLancamento(item);
      }
      await store.inativarAusentes(file.id, 'financeiro', ids);
      await recomputarCaixa(store);
    } else {
      const ids = [];
      for (let i = 0; i < fin.lancamentos.length; i++) {
        const l = fin.lancamentos[i];
        l.file_id = file.id;
        l.inativo = false;
        l.inativo_motivo = '';
        ids.push(l.id);
        await store.upsertLancamento(l);
        if (l.invalido) {
          await store.gravarAviso({
            id: 'financeiro:' + l.id + ':lancamento-invalido',
            tipo: 'financeiro',
            registro_id: l.id,
            caminho: caminho,
            motivo: 'lancamento-invalido',
            detalhe: (l.avisos || []).join(',')
          });
        }
      }
      await store.inativarAusentes(file.id, 'financeiro', ids);
    }
  }
  return { aplicado: true, inativo: false, tipo: tipo };
}

async function recomputarCaixa(store) {
  const caixa = require('./sena-hibrido-caixa');
  const bruto = await store.listarFinanceiroBruto({ incluirInativos: true });
  const cadastros = bruto.filter(function (x) { return x.especie === 'cadastro' && !x.inativo; });
  const ajustes = bruto.filter(function (x) { return x.especie === 'ajuste' && !x.inativo; });
  const horizonte = cfg.mesReferencia();
  const fim = (function () {
    const a = Number(horizonte.slice(0, 4));
    const m = Number(horizonte.slice(5, 7)) + 12;
    const dt = new Date(Date.UTC(a, m - 1, 1));
    return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0');
  })();
  const estados = bruto.filter(function (x) { return x.especie === 'estado' && !x.inativo; });
  const settings = (estados[0] && estados[0].dados && estados[0].dados.settings) || {};
  const ocorrencias = caixa.gerarOcorrencias(cadastros, ajustes, fim, { settings: settings, mesAtual: horizonte });
  const ids = new Set(ocorrencias.map(function (o) { return o.id; }));
  for (let i = 0; i < ocorrencias.length; i++) {
    const o = ocorrencias[i];
    o.inativo = Boolean(o.inativo);
    await store.upsertLancamento(o);
  }
  const atuais = await store.listarFinanceiroBruto({ incluirInativos: true });
  for (let i = 0; i < atuais.length; i++) {
    const item = atuais[i];
    if (item.especie === 'ocorrencia' && !ids.has(item.id) && !item.inativo) {
      item.inativo = true;
      item.inativo_motivo = 'ocorrencia-ausente';
      await store.upsertLancamento(item);
    }
  }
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
  if (existente.tipo === 'financeiro') await recomputarCaixa(store);
  return { aplicado: true, inativo: true };
}

async function cargaInicialNoStore(store) {
  const drive = getDrive();
  const raiz = cfg.raizCofreId();
  // Token ANTES da listagem: mudança no meio da carga entra no pull seguinte.
  let tokenAntes = '';
  try { tokenAntes = await drive.getStartPageToken(); } catch (e) { tokenAntes = ''; }
  const arquivos = await indexarPastas(store, drive, raiz, '');
  let aplicados = 0;
  let ignorados = 0;
  for (let i = 0; i < arquivos.length; i++) {
    const f = arquivos[i];
    const r = await aplicarArquivo(store, drive, f, f.caminho, f.trashed ? 'lixeira' : '');
    if (r.aplicado) aplicados += 1;
    else ignorados += 1;
  }
  await store.salvarEstadoSync({ page_token: tokenAntes, ultima_carga_em: Date.now() });
  const puxado = await puxarMudancasNoStore(store);
  return { aplicados: aplicados, ignorados: ignorados, page_token: puxado.page_token };
}

async function cargaInicial() {
  return comLock(cargaInicialNoStore);
}

async function puxarMudancas() {
  return comLock(puxarMudancasNoStore);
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
  if (resourceState === 'sync') return { ok: true, status: 200, sync: true, duplicado: Boolean(reg.duplicado) };
  if (reg.duplicado) {
    const estado = await store.lerEstadoSync();
    if (!estado.pending) return { ok: true, status: 200, duplicado: true };
  }
  const puxado = await puxarMudancas();
  if (puxado && puxado.ocupado) {
    await store.salvarEstadoSync({ pending: true });
  }
  return { ok: true, status: 200, duplicado: Boolean(reg.duplicado), puxado: puxado };
}

async function criarOuRenovarCanalNoStore(store) {
  const drive = getDrive();
  const address = cfg.webhookUrl();
  const token = cfg.chaves().webhook;
  if (!address || !token) {
    const err = new Error('webhook nao configurado');
    err.code = 'NO_WEBHOOK';
    throw err;
  }
  let estado = await store.lerEstadoSync();
  if (!estado.page_token) {
    await cargaInicialNoStore(store);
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

async function criarOuRenovarCanal() {
  return comLock(criarOuRenovarCanalNoStore);
}

function chaveAviso(tipo, registroId, motivo) {
  return tipo + ':' + registroId + ':' + motivo;
}

function estavel(valor) {
  if (valor == null) return null;
  if (Array.isArray(valor)) return valor.map(estavel);
  if (typeof valor !== 'object') return valor;
  const out = {};
  Object.keys(valor).sort().forEach(function (k) {
    if (k === 'file_id' || k === 'caminho' || k === 'visto_em' || k === 'atualizado_em') return;
    out[k] = estavel(valor[k]);
  });
  return out;
}

function assinaturaRegistro(tipo, item) {
  if (!item) return '';
  if (tipo === 'tarefa') {
    return JSON.stringify(estavel({
      titulo: item.titulo || '',
      status: item.status || '',
      responsavel: item.responsavel || '',
      prazo: item.prazo || '',
      marca: item.marca || '',
      projeto: item.projeto || ''
    }));
  }
  if (tipo === 'cliente') {
    return JSON.stringify(estavel({
      marca: item.marca || '',
      status: item.status || '',
      projetos: item.projetos || []
    }));
  }
  if (item.especie === 'cadastro' || item.especie === 'ajuste') {
    return JSON.stringify(estavel(item.campos || {}));
  }
  if (item.especie === 'estado') {
    return JSON.stringify(estavel(item.dados || {}));
  }
  if (item.especie === 'ocorrencia') {
    return JSON.stringify(estavel({
      valor: item.valor,
      data: item.data || '',
      vencimento: item.vencimento || '',
      status: item.status_caixa || item.status || '',
      tipo: item.tipo || ''
    }));
  }
  return JSON.stringify(estavel({
    valor: item.valor,
    status: item.status || '',
    tipo: item.tipo || '',
    vencimento: item.vencimento || '',
    data: item.data || '',
    data_pagamento: item.data_pagamento || '',
    descricao: item.descricao || ''
  }));
}

async function conferirNoStore(store) {
    const drivePre = getDrive();
    const raizPre = cfg.raizCofreId();
    const arquivosPre = await indexarPastas(store, drivePre, raizPre, '');
    const avisosNeon = [];
    for (let pi = 0; pi < arquivosPre.length; pi++) {
      const f = arquivosPre[pi];
      const classe = md.classificarArquivo(f.caminho, { nome: f.name, mimeType: f.mimeType });
      if (!classe.ok || f.trashed || classe.inativo) continue;
      const copia = await store.lerArquivo(f.id);
      if (!copia || !copia.ativo) continue;
      let textoDrive = '';
      try {
        textoDrive = f.conteudo != null ? String(f.conteudo) : await drivePre.downloadText(f.id);
      } catch (e) {
        textoDrive = '';
      }
      if (!textoDrive) continue;
      const hashDrive = hashTexto(textoDrive);
      const driveIgual = Boolean(copia.conteudo_hash && hashDrive === copia.conteudo_hash);
      if (!driveIgual) continue;
      const esperados = [];
      if (classe.tipo === 'tarefa') {
        md.parseTarefas(f.caminho, textoDrive).forEach(function (t) { esperados.push(t); });
        const noNeon = (await store.listarTarefas({ incluirInativos: true })).filter(function (t) { return t.file_id === f.id && !t.inativo; });
        const porId = new Map(noNeon.map(function (t) { return [t.id, t]; }));
        esperados.forEach(function (t) {
          const atual = porId.get(t.id);
          if (atual && assinaturaRegistro('tarefa', atual) !== assinaturaRegistro('tarefa', t)) {
            avisosNeon.push({ tipo: 'tarefa', registro_id: t.id, caminho: f.caminho });
          }
        });
      } else if (classe.tipo === 'cliente') {
        const cli = md.parseCliente(f.caminho, textoDrive);
        const noNeon = (await store.listarClientes({ incluirInativos: true })).find(function (c) { return c.file_id === f.id && !c.inativo; });
        if (noNeon && assinaturaRegistro('cliente', noNeon) !== assinaturaRegistro('cliente', cli)) {
          avisosNeon.push({ tipo: 'cliente', registro_id: cli.id, caminho: f.caminho });
        }
      } else if (classe.tipo === 'financeiro') {
        const parsedFin = md.parseFinanceiro(f.caminho, textoDrive);
        const brutoNeon = store.listarFinanceiroBruto
          ? await store.listarFinanceiroBruto({ incluirInativos: true })
          : await store.listarLancamentos({ incluirInativos: true });
        const noNeon = brutoNeon.filter(function (t) { return t.file_id === f.id && !t.inativo; });
        const porId = new Map(noNeon.map(function (t) { return [t.id, t]; }));
        const base = parsedFin.formato === 'caixa'
          ? [].concat(parsedFin.cadastros || [], parsedFin.ajustes || [], parsedFin.estado ? [parsedFin.estado] : [])
          : parsedFin.lancamentos;
        base.forEach(function (t) {
          const atual = porId.get(t.id);
          if (atual && assinaturaRegistro('financeiro', atual) !== assinaturaRegistro('financeiro', t)) {
            avisosNeon.push({ tipo: 'financeiro', registro_id: t.id, caminho: f.caminho });
          }
        });
        if (parsedFin.formato === 'caixa') {
          const caixaLib = require('./sena-hibrido-caixa');
          const todos = await store.listarFinanceiroBruto({ incluirInativos: true });
          const cadastros = todos.filter(function (x) { return x.especie === 'cadastro' && !x.inativo; });
          const ajustes = todos.filter(function (x) { return x.especie === 'ajuste' && !x.inativo; });
          const estados = todos.filter(function (x) { return x.especie === 'estado' && !x.inativo; });
          const settings = (estados[0] && estados[0].dados && estados[0].dados.settings) || {};
          const mesAtual = cfg.mesReferencia();
          const fimOc = (function () {
            const a = Number(mesAtual.slice(0, 4));
            const m = Number(mesAtual.slice(5, 7)) + 12;
            const dt = new Date(Date.UTC(a, m - 1, 1));
            return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0');
          })();
          const esperadas = caixaLib.gerarOcorrencias(cadastros, ajustes, fimOc, { settings: settings, mesAtual: mesAtual });
          const ocsNeon = todos.filter(function (t) { return t.especie === 'ocorrencia' && !t.inativo; });
          const ocPorId = new Map(ocsNeon.map(function (t) { return [t.id, t]; }));
          esperadas.forEach(function (t) {
            if (t.file_id && t.file_id !== f.id) return;
            const atual = ocPorId.get(t.id);
            if (atual && assinaturaRegistro('financeiro', atual) !== assinaturaRegistro('financeiro', Object.assign({}, t, { file_id: atual.file_id }))) {
              avisosNeon.push({ tipo: 'financeiro', registro_id: t.id, caminho: f.caminho });
            }
          });
        }
      }
    }

    await puxarMudancasNoStore(store);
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
      let textoDrive = '';
      if (!inativoDrive) {
        try {
          textoDrive = f.conteudo != null ? String(f.conteudo) : await drive.downloadText(f.id);
        } catch (e) {
          textoDrive = '';
        }
      }
      const hashDrive = textoDrive ? hashTexto(textoDrive) : '';
      const md5Diferente = Boolean(f.md5Checksum && copia.md5 && f.md5Checksum !== copia.md5);
      const hashDiferente = Boolean(hashDrive && copia.conteudo_hash && hashDrive !== copia.conteudo_hash);
      if (!inativoDrive && copia.ativo && (md5Diferente || hashDiferente)) {
        const id = chaveAviso(item.classe.tipo, f.id, 'conteudo-diferente');
        await store.gravarAviso({
          id: id,
          tipo: item.classe.tipo,
          registro_id: f.id,
          caminho: f.caminho,
          motivo: 'conteudo-diferente',
          detalhe: 'conteudo do Drive difere da copia no Neon'
        });
        abertos.push(id);
      }
      if (!inativoDrive && copia.ativo && textoDrive) {
        if (item.classe.tipo === 'tarefa') {
          const noDrive = md.parseTarefas(f.caminho, textoDrive);
          const noNeon = (await store.listarTarefas({ incluirInativos: true })).filter(function (t) { return t.file_id === f.id && !t.inativo; });
          const idsDriveTar = new Set(noDrive.map(function (t) { return t.id; }));
          for (let ti = 0; ti < noNeon.length; ti++) {
            const t = noNeon[ti];
            if (!idsDriveTar.has(t.id)) {
              const id = chaveAviso('tarefa', t.id, 'ausente-no-arquivo');
              await store.gravarAviso({
                id: id,
                tipo: 'tarefa',
                registro_id: t.id,
                caminho: f.caminho,
                motivo: 'ausente-no-arquivo',
                detalhe: 'tarefa ativa na copia e ausente no arquivo do Drive'
              });
              abertos.push(id);
            }
          }
        }
        if (item.classe.tipo === 'financeiro') {
          const parsedFin = md.parseFinanceiro(f.caminho, textoDrive);
          const noDrive = parsedFin.formato === 'caixa'
            ? [].concat(parsedFin.cadastros || [], parsedFin.ajustes || [], parsedFin.estado ? [parsedFin.estado] : [])
            : parsedFin.lancamentos;
          const brutoNeon = store.listarFinanceiroBruto
            ? await store.listarFinanceiroBruto({ incluirInativos: true })
            : await store.listarLancamentos({ incluirInativos: true });
          const noNeon = brutoNeon.filter(function (t) {
            if (t.file_id !== f.id || t.inativo) return false;
            if (parsedFin.formato === 'caixa') return t.especie && t.especie !== 'ocorrencia';
            return !t.especie || t.especie === 'ocorrencia';
          });
          const idsDriveFin = new Set(noDrive.map(function (t) { return t.id; }));
          for (let fi = 0; fi < noNeon.length; fi++) {
            const t = noNeon[fi];
            if (!idsDriveFin.has(t.id)) {
              const id = chaveAviso('financeiro', t.id, 'ausente-no-arquivo');
              await store.gravarAviso({
                id: id,
                tipo: 'financeiro',
                registro_id: t.id,
                caminho: f.caminho,
                motivo: 'ausente-no-arquivo',
                detalhe: 'lancamento ativo na copia e ausente no arquivo do Drive'
              });
              abertos.push(id);
            }
          }
        }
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

    for (let ni = 0; ni < avisosNeon.length; ni++) {
      const av = avisosNeon[ni];
      const id = chaveAviso(av.tipo, av.registro_id, 'alterado-somente-no-neon');
      await store.gravarAviso({
        id: id,
        tipo: av.tipo,
        registro_id: av.registro_id,
        caminho: av.caminho,
        motivo: 'alterado-somente-no-neon',
        detalhe: 'a copia no Neon difere do Drive sem mudanca no arquivo do Cofre'
      });
      abertos.push(id);
    }

    const formatos = { legado: 0, caixa: 0 };
    for (let fi = 0; fi < noEscopo.length; fi++) {
      const item = noEscopo[fi];
      if (item.classe.tipo !== 'financeiro' || item.file.trashed || item.classe.inativo) continue;
      let texto = '';
      try {
        texto = item.file.conteudo != null ? String(item.file.conteudo) : await drive.downloadText(item.file.id);
      } catch (e) {
        texto = '';
      }
      if (!texto) continue;
      const parsed = md.parseFinanceiro(item.file.caminho, texto);
      if (parsed.formato === 'caixa') formatos.caixa += 1;
      else formatos.legado += 1;
    }
    if (formatos.caixa && formatos.legado) {
      const id = chaveAviso('financeiro', 'formatos', 'formatos-misturados');
      await store.gravarAviso({
        id: id,
        tipo: 'financeiro',
        registro_id: 'formatos',
        caminho: '00-Direcao/Financeiro',
        motivo: 'formatos-misturados',
        detalhe: 'há arquivos ativos do formato financeiro anterior e do Caixa Sena ao mesmo tempo'
      });
      abertos.push(id);
    }

    const estado = await store.lerEstadoSync();
    if (estado.pending) {
      const id = chaveAviso('sync', 'pending', 'sync-pendente');
      await store.gravarAviso({
        id: id,
        tipo: 'sync',
        registro_id: 'pending',
        caminho: '',
        motivo: 'sync-pendente',
        detalhe: 'havia sincronizacao pendente entre Drive e Neon'
      });
      abertos.push(id);
    }

    await store.resolverAvisosExceto(abertos);
    return { avisos: abertos.length, conferido_em: Date.now() };
}

async function conferir() {
  return comLock(conferirNoStore);
}

async function renovarCanalSePreciso() {
  const store = getStore();
  const canal = await store.lerCanalAtivo();
  const margem = 36 * 3600 * 1000;
  if (canal && Number(canal.expiration) > Date.now() + margem) {
    return { ok: true, renovado: false, canal_id: canal.id, expiration: Number(canal.expiration) };
  }
  const r = await criarOuRenovarCanal();
  return Object.assign({ renovado: true }, r);
}

async function executarAutomacao(tipo) {
  if (!cfg.automacaoAtiva()) {
    return { ok: true, executado: false, motivo: 'automacao-desligada' };
  }
  if (tipo === 'canal') return renovarCanalSePreciso();
  if (tipo === 'conferencia') {
    return conferir();
  }
  return { ok: false, erro: 'tipo invalido' };
}

module.exports = {
  cargaInicial,
  puxarMudancas,
  processarWebhook,
  criarOuRenovarCanal,
  conferir,
  aplicarArquivo,
  comLock,
  renovarCanalSePreciso,
  executarAutomacao
};
