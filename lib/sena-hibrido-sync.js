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

function agoraMs() {
  return Date.now();
}

function orcamentoEsgotado(inicio) {
  return (agoraMs() - inicio) >= cfg.orcamentoMs();
}

const PREFIXO_RASCUNHO = '__rascunho:';

function cloneJson(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

function assinaturaFinanceira(item) {
  if (!item) return '';
  return JSON.stringify(estavelLancamento(item));
}

function estavelLancamento(item) {
  const copia = cloneJson(item) || {};
  delete copia.visto_em;
  delete copia.atualizado_em;
  return estavel(copia);
}

function financeiroIgual(a, b) {
  if (!a || !b) return false;
  return assinaturaFinanceira(a) === assinaturaFinanceira(b)
    && Boolean(a.inativo) === Boolean(b.inativo)
    && String(a.inativo_motivo || '') === String(b.inativo_motivo || '')
    && String(a.file_id || '') === String(b.file_id || '');
}

function paraRascunho(item) {
  const copia = cloneJson(item);
  copia.id = PREFIXO_RASCUNHO + item.id;
  return copia;
}

async function mapLimite(itens, limite, fn) {
  const lista = itens || [];
  const teto = Math.max(1, limite || 1);
  const out = new Array(lista.length);
  let proximo = 0;
  async function trabalhador() {
    while (proximo < lista.length) {
      const i = proximo;
      proximo += 1;
      out[i] = await fn(lista[i], i);
    }
  }
  const n = Math.min(teto, lista.length || 1);
  const jobs = [];
  for (let i = 0; i < n; i++) jobs.push(trabalhador());
  await Promise.all(jobs);
  return out;
}

function devePularPasta(nome) {
  const n = String(nome || '');
  if (!n) return true;
  if (n === '_backup') return true;
  if (cfg.segmentosProibidos().indexOf(n) !== -1) return true;
  if (md.caminhoCopiaOuHash(n) || /^[A-Fa-f0-9]{64}$/.test(n)) return true;
  return false;
}

function tituloNormalizado(titulo) {
  return String(titulo || '').trim().toLowerCase();
}

async function lerCursorPuxar(store) {
  const trabalho = await store.lerTrabalho();
  if (trabalho && trabalho.puxar_cursor && !trabalho.puxar_cursor.concluido) return trabalho.puxar_cursor;
  if (trabalho && trabalho.tipo === 'puxar' && !trabalho.concluido) return trabalho;
  return null;
}

async function salvarCursorPuxar(store, cursor) {
  const trabalho = await store.lerTrabalho();
  if (trabalho && trabalho.tipo && trabalho.tipo !== 'puxar' && !trabalho.concluido) {
    trabalho.puxar_cursor = cursor;
    await store.salvarTrabalho(trabalho);
    return;
  }
  const base = (trabalho && trabalho.tipo === 'puxar') ? trabalho : { tipo: 'puxar', fase: 'mudancas', concluido: false };
  await store.salvarTrabalho(Object.assign({}, base, cursor || {}, { tipo: 'puxar', fase: 'mudancas', concluido: false }));
}

async function puxarMudancasNoStore(store, inicioOrcamento) {
  const drive = getDrive();
  const inicio = inicioOrcamento || agoraMs();
  const estado = await store.lerEstadoSync();
  const cursor = (await lerCursorPuxar(store)) || {};
  let token = cursor.page_token || estado.page_token;
  if (!token) {
    token = await drive.getStartPageToken();
  }
  let aplicadas = Number(cursor.aplicadas) || 0;
  let pagina = cursor.pagina || token;
  let indice = Number(cursor.indice) || 0;
  let novoStart = token;
  for (let volta = 0; volta < 20; volta++) {
    if (orcamentoEsgotado(inicio)) {
      await salvarCursorPuxar(store, {
        page_token: token,
        pagina: pagina,
        indice: indice,
        aplicadas: aplicadas,
        concluido: false
      });
      return { aplicadas: aplicadas, page_token: estado.page_token, continuar: true, concluido: false };
    }
    const lista = await drive.listChanges(pagina);
    const changes = lista.changes || [];
    for (let i = indice; i < changes.length; i++) {
      if (orcamentoEsgotado(inicio)) {
        await salvarCursorPuxar(store, {
          page_token: token,
          pagina: pagina,
          indice: i,
          aplicadas: aplicadas,
          concluido: false
        });
        return { aplicadas: aplicadas, page_token: estado.page_token, continuar: true, concluido: false };
      }
      const ch = changes[i];
      const fileId = ch.fileId || (ch.file && ch.file.id);
      if (!fileId) continue;
      if (ch.removed || !ch.file) {
        const r = await marcarRemovido(store, fileId, 'removido', inicio);
        if (r && r.continuar) {
          await salvarCursorPuxar(store, {
            page_token: token,
            pagina: pagina,
            indice: i,
            aplicadas: aplicadas,
            concluido: false
          });
          return { aplicadas: aplicadas, page_token: estado.page_token, continuar: true, concluido: false };
        }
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
          const rem = await marcarRemovido(store, fileId, 'fora-do-cofre', inicio);
          if (rem && rem.continuar) {
            await salvarCursorPuxar(store, {
              page_token: token,
              pagina: pagina,
              indice: i,
              aplicadas: aplicadas,
              concluido: false
            });
            return { aplicadas: aplicadas, page_token: estado.page_token, continuar: true, concluido: false };
          }
          aplicadas += 1;
        }
        continue;
      }
      const motivo = file.trashed ? 'lixeira' : (md.emBackup(caminho) ? 'backup' : '');
      const r = await aplicarArquivo(store, drive, file, caminho, motivo, inicio);
      if (r && r.continuar) {
        await salvarCursorPuxar(store, {
          page_token: token,
          pagina: pagina,
          indice: i,
          aplicadas: aplicadas,
          concluido: false
        });
        return { aplicadas: aplicadas, page_token: estado.page_token, continuar: true, concluido: false };
      }
      if (r.aplicado) aplicadas += 1;
    }
    indice = 0;
    if (lista.nextPageToken) {
      pagina = lista.nextPageToken;
      continue;
    }
    novoStart = lista.newStartPageToken || pagina;
    break;
  }
  await store.salvarEstadoSync({ page_token: novoStart, ultima_sync_em: Date.now() });
  const trabalho = await store.lerTrabalho();
  if (trabalho && trabalho.tipo === 'puxar') {
    trabalho.concluido = true;
    trabalho.fase = 'concluido';
    trabalho.aplicadas = aplicadas;
    trabalho.page_token = novoStart;
    await store.salvarTrabalho(trabalho);
  } else if (trabalho && trabalho.puxar_cursor) {
    trabalho.puxar_cursor = { concluido: true, aplicadas: aplicadas, page_token: novoStart };
    await store.salvarTrabalho(trabalho);
  }
  return { aplicadas: aplicadas, page_token: novoStart, continuar: false, concluido: true };
}

async function drenarPendencias(store, inicio) {
  let puxadas = 0;
  for (let volta = 0; volta < 8; volta++) {
    const estado = await store.lerEstadoSync();
    if (!estado.pending) break;
    if (inicio && orcamentoEsgotado(inicio)) break;
    await store.salvarEstadoSync({ pending: false });
    const puxado = await puxarMudancasNoStore(store, inicio);
    puxadas += 1;
    if (puxado && puxado.continuar) {
      await store.salvarEstadoSync({ pending: true });
      break;
    }
  }
  return puxadas;
}

async function comLock(fn) {
  const store = getStore();
  const dono = donoLock();
  const inicio = agoraMs();
  const ok = await store.adquirirLock(dono, cfg.lockTtlMs());
  if (!ok) {
    await store.salvarEstadoSync({ pending: true });
    return { ok: false, ocupado: true };
  }
  try {
    const resultado = await fn(store, inicio);
    await drenarPendencias(store, inicio);
    const estado = await store.lerEstadoSync();
    const extra = {};
    if (estado.pending || (resultado && resultado.continuar)) extra.continuar = true;
    return Object.assign({ ok: true, ocupado: false }, resultado || {}, extra);
  } finally {
    const antes = await store.lerEstadoSync();
    await store.liberarLock(dono);
    const depois = await store.lerEstadoSync();
    if (antes.pending || depois.pending) {
      await store.salvarEstadoSync({ pending: true });
      const deNovo = await store.adquirirLock(dono, cfg.lockTtlMs());
      if (deNovo) {
        try {
          await drenarPendencias(store, agoraMs());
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
  const arquivos = [];
  const fila = [{ id: folderId, caminho: caminho || '' }];
  await store.salvarPasta({
    id: folderId,
    nome: (caminho || '').split('/').pop() || 'raiz',
    parent_id: '',
    caminho: caminho || ''
  });
  while (fila.length) {
    const fatia = fila.splice(0, cfg.paralelo());
    const listas = await mapLimite(fatia, cfg.paralelo(), async function (pasta) {
      const filhos = await drive.listChildren(pasta.id);
      return { pasta: pasta, filhos: filhos || [] };
    });
    for (let i = 0; i < listas.length; i++) {
      const item = listas[i];
      for (let j = 0; j < item.filhos.length; j++) {
        const f = item.filhos[j];
        const rel = item.pasta.caminho ? (item.pasta.caminho + '/' + f.name) : f.name;
        if (f.mimeType === 'application/vnd.google-apps.folder') {
          if (devePularPasta(f.name)) continue;
          await store.salvarPasta({
            id: f.id,
            nome: f.name,
            parent_id: item.pasta.id,
            caminho: rel
          });
          fila.push({ id: f.id, caminho: rel });
        } else {
          f.caminho = rel;
          arquivos.push(f);
        }
      }
    }
  }
  return arquivos;
}

async function publicarFinanceiroDesejado(store, desejados, inicio, trabalho) {
  const publicados = await store.listarFinanceiroBruto({ incluirInativos: true });
  const porId = new Map();
  publicados.forEach(function (item) { porId.set(item.id, item); });
  const idsDesejados = [];
  const mudancas = [];
  (desejados || []).forEach(function (item) {
    if (!item || !item.id) return;
    idsDesejados.push(item.id);
    const atual = porId.get(item.id);
    if (!financeiroIgual(atual, item)) mudancas.push(item);
  });
  publicados.forEach(function (item) {
    if (!item || item.inativo) return;
    if (idsDesejados.indexOf(item.id) === -1) {
      mudancas.push(Object.assign({}, item, {
        inativo: true,
        inativo_motivo: item.inativo_motivo || 'ausente-no-espelho'
      }));
      idsDesejados.push(item.id);
    }
  });
  if (!mudancas.length) {
    if (trabalho) {
      trabalho.fin_indice = 0;
      trabalho.fin_hash = '';
      trabalho.fin_fase = '';
    }
    return { concluido: true, alterados: 0 };
  }
  const hash = hashTexto(mudancas.map(function (m) { return m.id + ':' + assinaturaFinanceira(m); }).join('|'));
  let indice = 0;
  if (trabalho && trabalho.fin_hash === hash) indice = Number(trabalho.fin_indice) || 0;
  if (trabalho) {
    trabalho.fin_hash = hash;
    trabalho.fin_fase = 'rascunho';
    trabalho.fin_ids = idsDesejados;
  }
  let fezLote = false;
  while (indice < mudancas.length) {
    if (inicio && orcamentoEsgotado(inicio) && fezLote) {
      if (trabalho) {
        trabalho.fin_indice = indice;
        await store.salvarTrabalho(trabalho);
      }
      return { concluido: false, continuar: true, alterados: indice };
    }
    const fim = Math.min(mudancas.length, indice + cfg.loteFinanceiro());
    const lote = mudancas.slice(indice, fim).map(paraRascunho);
    await store.upsertLancamentosLote(lote);
    if (typeof global.__senaAposLoteFinanceiro === 'function') await global.__senaAposLoteFinanceiro();
    indice = fim;
    fezLote = true;
    if (trabalho) {
      trabalho.fin_indice = indice;
      await store.salvarTrabalho(trabalho);
    }
    if (inicio && orcamentoEsgotado(inicio) && indice < mudancas.length) {
      return { concluido: false, continuar: true, alterados: indice };
    }
  }
  const idsKeep = (desejados || []).map(function (item) { return item.id; }).filter(Boolean);
  await store.publicarFinanceiroRascunhos(idsKeep);
  if (trabalho) {
    trabalho.fin_indice = 0;
    trabalho.fin_hash = '';
    trabalho.fin_fase = '';
    trabalho.fin_ids = [];
    await store.salvarTrabalho(trabalho);
  }
  return { concluido: true, alterados: mudancas.length };
}

function horizonteCaixa() {
  const horizonte = cfg.mesReferencia();
  const a = Number(horizonte.slice(0, 4));
  const m = Number(horizonte.slice(5, 7)) + 12;
  const dt = new Date(Date.UTC(a, m - 1, 1));
  return {
    mesAtual: horizonte,
    fim: dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0')
  };
}

function recomputarOcorrenciasEmMemoria(registros) {
  const caixa = require('./sena-hibrido-caixa');
  const cadastros = registros.filter(function (x) { return x.especie === 'cadastro' && !x.inativo; });
  const ajustes = registros.filter(function (x) { return x.especie === 'ajuste' && !x.inativo; });
  const estados = registros.filter(function (x) { return x.especie === 'estado' && !x.inativo; });
  const settings = (estados[0] && estados[0].dados && estados[0].dados.settings) || {};
  const h = horizonteCaixa();
  const ocorrencias = caixa.gerarOcorrencias(cadastros, ajustes, h.fim, { settings: settings, mesAtual: h.mesAtual });
  const ids = new Set(ocorrencias.map(function (o) { return o.id; }));
  const mapa = new Map();
  registros.forEach(function (item) { mapa.set(item.id, item); });
  ocorrencias.forEach(function (o) {
    o.inativo = Boolean(o.inativo);
    o.inativo_motivo = o.inativo ? (o.inativo_motivo || 'inativo') : '';
    mapa.set(o.id, o);
  });
  mapa.forEach(function (item, id) {
    if (item.especie === 'ocorrencia' && !ids.has(id) && !item.inativo) {
      mapa.set(id, Object.assign({}, item, { inativo: true, inativo_motivo: 'ocorrencia-ausente' }));
    }
  });
  return Array.from(mapa.values());
}

async function aplicarFinanceiroNoEspelho(store, file, caminho, fin, inicio) {
  const atuais = await store.listarFinanceiroBruto({ incluirInativos: true });
  const mapa = new Map();
  atuais.forEach(function (item) { mapa.set(item.id, cloneJson(item)); });
  if (fin.formato === 'caixa') {
    const ids = [];
    const grupos = [].concat(fin.cadastros || [], fin.ajustes || [], fin.estado ? [fin.estado] : []);
    grupos.forEach(function (item) {
      const copia = cloneJson(item);
      copia.file_id = file.id;
      copia.caminho = caminho;
      copia.inativo = false;
      copia.inativo_motivo = '';
      ids.push(copia.id);
      mapa.set(copia.id, copia);
    });
    mapa.forEach(function (item, id) {
      if (item.especie === 'ocorrencia') return;
      if (item.file_id === file.id && ids.indexOf(id) === -1 && !item.inativo) {
        mapa.set(id, Object.assign({}, item, { inativo: true, inativo_motivo: 'ausente-no-arquivo' }));
      }
    });
  } else {
    const ids = [];
    (fin.lancamentos || []).forEach(function (l) {
      const copia = cloneJson(l);
      copia.file_id = file.id;
      copia.inativo = false;
      copia.inativo_motivo = '';
      ids.push(copia.id);
      mapa.set(copia.id, copia);
    });
    mapa.forEach(function (item, id) {
      if (item.especie === 'cadastro' || item.especie === 'ajuste' || item.especie === 'estado') return;
      if (item.file_id === file.id && ids.indexOf(id) === -1 && !item.inativo) {
        mapa.set(id, Object.assign({}, item, { inativo: true, inativo_motivo: 'ausente-no-arquivo' }));
      }
    });
  }
  let desejados = Array.from(mapa.values());
  if (fin.formato === 'caixa') desejados = recomputarOcorrenciasEmMemoria(desejados);
  const trabalho = await store.lerTrabalho();
  return publicarFinanceiroDesejado(store, desejados, inicio, trabalho && !trabalho.concluido ? trabalho : null);
}

async function aplicarArquivo(store, drive, file, caminho, motivoInativo, inicio) {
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
      if (existente.tipo === 'financeiro') {
        const recFora = await inativarFinanceiroDoArquivo(store, file.id, 'fora-do-escopo', inicio);
        if (recFora && recFora.continuar) return { aplicado: false, continuar: true };
      } else {
        await store.marcarRegistrosDoArquivo(file.id, true, 'fora-do-escopo');
      }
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
  const existenteOrdem = await store.lerArquivo(file.id);
  if (existenteOrdem && existenteOrdem.modified_time && file.modifiedTime && String(file.modifiedTime) < String(existenteOrdem.modified_time)) {
    return { aplicado: false, foraDeOrdem: true };
  }
  if (inativo) {
    if (tipo === 'financeiro') {
      const rec = await inativarFinanceiroDoArquivo(store, file.id, motivoInativo || (file.trashed ? 'lixeira' : 'backup'), inicio);
      if (rec && rec.continuar) return { aplicado: false, continuar: true };
    } else {
      await store.marcarRegistrosDoArquivo(file.id, true, motivoInativo || (file.trashed ? 'lixeira' : 'backup'));
    }
    const gravacaoInativa = await store.upsertArquivo({
      file_id: file.id,
      caminho: caminho,
      tipo: tipo,
      nome: file.name || '',
      md5: file.md5Checksum || '',
      modified_time: file.modifiedTime || '',
      ativo: false,
      inativo_motivo: motivoInativo || (file.trashed ? 'lixeira' : (md.emBackup(caminho) ? 'backup' : 'inativo')),
      conteudo_hash: ''
    });
    if (gravacaoInativa.ignorado) return { aplicado: false, foraDeOrdem: true };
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
    if (fin.formato === 'invalido') {
      await store.gravarAviso({
        id: 'financeiro:' + file.id + ':formato-financeiro-invalido',
        tipo: 'financeiro',
        registro_id: file.id,
        caminho: caminho,
        motivo: 'formato-financeiro-invalido',
        detalhe: fin.motivo || 'formato financeiro desconhecido ou invalido; dados anteriores preservados'
      });
      await store.upsertArquivo({
        file_id: file.id,
        caminho: caminho,
        tipo: tipo,
        nome: file.name || '',
        md5: file.md5Checksum || '',
        modified_time: file.modifiedTime || '',
        ativo: true,
        inativo_motivo: '',
        conteudo_hash: texto ? hashTexto(texto) : ''
      });
      return { aplicado: true, preservado: true, tipo: tipo, formato: 'invalido' };
    }
    if (fin.formato === 'caixa' && !fin.completo && await caixaJsonAtivo(store, file.id)) {
      await store.gravarAviso({
        id: 'financeiro:' + file.id + ':caixa-markdown-substituido',
        tipo: 'financeiro',
        registro_id: file.id,
        caminho: caminho,
        motivo: 'caixa-markdown-substituido',
        detalhe: 'JSON completo do Caixa Sena prevalece; fatia mensal nao foi mesclada'
      });
      await store.upsertArquivo({
        file_id: file.id,
        caminho: caminho,
        tipo: tipo,
        nome: file.name || '',
        md5: file.md5Checksum || '',
        modified_time: file.modifiedTime || '',
        ativo: true,
        inativo_motivo: '',
        conteudo_hash: texto ? hashTexto(texto) : ''
      });
      return { aplicado: true, substituido: true, tipo: tipo };
    }
    const publicado = await aplicarFinanceiroNoEspelho(store, file, caminho, fin, inicio);
    if (publicado && publicado.continuar) return { aplicado: false, continuar: true };
    if (fin.formato !== 'caixa') {
      for (let i = 0; i < (fin.lancamentos || []).length; i++) {
        const l = fin.lancamentos[i];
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
    }
  }
  const gravacao = await store.upsertArquivo({
    file_id: file.id,
    caminho: caminho,
    tipo: tipo,
    nome: file.name || '',
    md5: file.md5Checksum || '',
    modified_time: file.modifiedTime || '',
    ativo: true,
    inativo_motivo: '',
    conteudo_hash: texto ? hashTexto(texto) : ''
  });
  if (gravacao.ignorado) return { aplicado: false, foraDeOrdem: true };
  return { aplicado: true, inativo: false, tipo: tipo };
}

async function caixaJsonAtivo(store, ignorarFileId) {
  const bruto = await store.listarFinanceiroBruto({ incluirInativos: true });
  return bruto.some(function (x) {
    return x && x.especie === 'cadastro' && x.completo && !x.inativo && x.file_id !== ignorarFileId;
  });
}

async function reconciliarFinanceiro(store, drive, inicio) {
  const arquivos = (await store.listarArquivos()).filter(function (a) {
    return a && a.tipo === 'financeiro' && a.ativo;
  });
  const lidos = [];
  for (let i = 0; i < arquivos.length; i++) {
    if (inicio && orcamentoEsgotado(inicio) && i > 0) {
      return { continuar: true, json: false };
    }
    const a = arquivos[i];
    let texto = '';
    try { texto = await drive.downloadText(a.file_id); } catch (e) { texto = ''; }
    if (!texto) continue;
    lidos.push({ arquivo: a, parsed: md.parseFinanceiro(a.caminho, texto) });
  }
  const jsons = lidos.filter(function (x) { return x.parsed && x.parsed.formato === 'caixa' && x.parsed.completo; });
  jsons.sort(function (a, b) {
    const da = (a.parsed.cadastros || []).length;
    const db = (b.parsed.cadastros || []).length;
    if (db !== da) return db - da;
    return String(b.arquivo.modified_time || '').localeCompare(String(a.arquivo.modified_time || ''));
  });
  if (!jsons.length) {
    const rec = await recomputarCaixa(store, inicio);
    if (rec && rec.continuar) return { continuar: true, json: false };
    return { json: false };
  }
  const escolhido = jsons[0];
  const atuais = await store.listarFinanceiroBruto({ incluirInativos: true });
  const mapa = new Map();
  atuais.forEach(function (item) { mapa.set(item.id, cloneJson(item)); });
  const ids = [];
  const grupos = [].concat(escolhido.parsed.cadastros || [], escolhido.parsed.ajustes || [], escolhido.parsed.estado ? [escolhido.parsed.estado] : []);
  grupos.forEach(function (item) {
    const copia = cloneJson(item);
    copia.file_id = escolhido.arquivo.file_id;
    copia.caminho = escolhido.arquivo.caminho;
    copia.inativo = false;
    copia.inativo_motivo = '';
    ids.push(copia.id);
    mapa.set(copia.id, copia);
  });
  mapa.forEach(function (item, id) {
    if (!item || item.inativo) return;
    if (item.especie !== 'cadastro' && item.especie !== 'ajuste' && item.especie !== 'estado') return;
    if (item.file_id === escolhido.arquivo.file_id && ids.indexOf(id) !== -1) return;
    mapa.set(id, Object.assign({}, item, {
      inativo: true,
      inativo_motivo: item.file_id === escolhido.arquivo.file_id ? 'ausente-no-arquivo' : 'substituido-por-caixa-json'
    }));
  });
  if (lidos.some(function (x) { return x.parsed && x.parsed.formato === 'legado'; })) {
    await store.gravarAviso({
      id: 'financeiro:formatos:formatos-coexistentes',
      tipo: 'financeiro',
      registro_id: 'formatos',
      caminho: '00-Direcao/Financeiro',
      motivo: 'formatos-coexistentes',
      detalhe: 'JSON completo do Caixa Sena prevalece; arquivos mensais do formato anterior permanecem gravados e fora das somas'
    });
  }
  const desejados = recomputarOcorrenciasEmMemoria(Array.from(mapa.values()));
  const trabalho = await store.lerTrabalho();
  const pub = await publicarFinanceiroDesejado(store, desejados, inicio, trabalho && !trabalho.concluido ? trabalho : null);
  if (pub && pub.continuar) return { continuar: true, json: true };
  return { json: true, file_id: escolhido.arquivo.file_id, cadastros: (escolhido.parsed.cadastros || []).length };
}

async function corrigirRegistrosGravados(store) {
  const arquivos = await store.listarArquivos();
  let inativados = 0;
  for (let i = 0; i < arquivos.length; i++) {
    const a = arquivos[i];
    if (!a || !a.ativo) continue;
    const classe = md.classificarArquivo(a.caminho, { nome: a.nome, mimeType: 'text/markdown' });
    if (classe.ok && !classe.inativo && !md.emBackup(a.caminho) && !md.caminhoCopiaOuHash(a.caminho)) continue;
    const motivo = md.emBackup(a.caminho) ? 'backup' : (md.caminhoCopiaOuHash(a.caminho) ? 'copia-ou-hash' : (classe.motivo || 'fora-do-escopo'));
    await store.upsertArquivo(Object.assign({}, a, {
      ativo: false,
      inativo_motivo: motivo
    }));
    await store.marcarRegistrosDoArquivo(a.file_id, true, motivo);
    inativados += 1;
  }
  const tarefas = await store.listarTarefas({ incluirInativos: true });
  let duplicatas = 0;
  for (let i = 0; i < tarefas.length; i++) {
    const t = tarefas[i];
    if (!t || t.inativo) continue;
    if (!md.caminhoCopiaOuHash(t.caminho) && !md.emBackup(t.caminho)) continue;
    t.inativo = true;
    t.inativo_motivo = md.emBackup(t.caminho) ? 'backup' : 'copia-ou-hash';
    await store.upsertTarefa(t);
    duplicatas += 1;
  }
  return { inativados: inativados, duplicatas: duplicatas };
}

async function aplicarRegraIndicePendencias(store) {
  const tarefas = await store.listarTarefas({ incluirInativos: true });
  const originais = new Set();
  tarefas.forEach(function (t) {
    if (!t || t.inativo || md.ehIndicePendencias(t.caminho)) return;
    const chave = tituloNormalizado(t.titulo);
    if (chave) originais.add(chave);
  });
  let repetidas = 0;
  for (let i = 0; i < tarefas.length; i++) {
    const t = tarefas[i];
    if (!t || !md.ehIndicePendencias(t.caminho)) continue;
    const chave = tituloNormalizado(t.titulo);
    if (chave && originais.has(chave)) {
      if (!t.inativo || t.inativo_motivo !== 'repeticao-no-indice') {
        t.inativo = true;
        t.inativo_motivo = 'repeticao-no-indice';
        await store.upsertTarefa(t);
        repetidas += 1;
      }
    }
  }
  return repetidas;
}

async function recomputarCaixa(store, inicio) {
  const bruto = await store.listarFinanceiroBruto({ incluirInativos: true });
  const desejados = recomputarOcorrenciasEmMemoria(bruto.map(cloneJson));
  const trabalho = await store.lerTrabalho();
  return publicarFinanceiroDesejado(store, desejados, inicio, trabalho && !trabalho.concluido ? trabalho : null);
}

async function inativarFinanceiroDoArquivo(store, fileId, motivo, inicio) {
  const atuais = await store.listarFinanceiroBruto({ incluirInativos: true });
  const mapa = atuais.map(function (item) {
    const copia = cloneJson(item);
    if (copia.file_id === fileId && !copia.inativo) {
      copia.inativo = true;
      copia.inativo_motivo = motivo || 'inativo';
    }
    return copia;
  });
  const desejados = recomputarOcorrenciasEmMemoria(mapa);
  const trabalho = await store.lerTrabalho();
  return publicarFinanceiroDesejado(store, desejados, inicio, trabalho && !trabalho.concluido ? trabalho : null);
}

async function marcarRemovido(store, fileId, motivo, inicio) {
  const existente = await store.lerArquivo(fileId);
  if (!existente) return { aplicado: false };
  if (existente.tipo === 'financeiro') {
    const rec = await inativarFinanceiroDoArquivo(store, fileId, motivo, inicio);
    if (rec && rec.continuar) return { aplicado: false, continuar: true };
  } else {
    await store.marcarRegistrosDoArquivo(fileId, true, motivo);
  }
  await store.upsertArquivo(Object.assign({}, existente, {
    ativo: false,
    inativo_motivo: motivo,
    modified_time: existente.modified_time
  }));
  return { aplicado: true, inativo: true };
}

async function iniciarTrabalhoCarga(store, drive) {
  let tokenAntes = '';
  try { tokenAntes = await drive.getStartPageToken(); } catch (e) { tokenAntes = ''; }
  const trabalho = {
    tipo: 'carga',
    fase: 'indexar',
    fila: [{ id: cfg.raizCofreId(), caminho: '' }],
    arquivos: [],
    indice: 0,
    aplicados: 0,
    ignorados: 0,
    pastas: 0,
    token_antes: tokenAntes,
    concluido: false,
    iniciado_em: agoraMs()
  };
  await store.salvarPasta({ id: cfg.raizCofreId(), nome: 'raiz', parent_id: '', caminho: '' });
  await store.salvarTrabalho(trabalho);
  return trabalho;
}

async function avancarIndexacao(store, drive, trabalho, inicio) {
  while (trabalho.fila.length && !orcamentoEsgotado(inicio)) {
    const fatia = trabalho.fila.splice(0, cfg.paralelo());
    const listas = await mapLimite(fatia, cfg.paralelo(), async function (pasta) {
      const filhos = await drive.listChildren(pasta.id);
      return { pasta: pasta, filhos: filhos || [] };
    });
    for (let i = 0; i < listas.length; i++) {
      const item = listas[i];
      trabalho.pastas = (Number(trabalho.pastas) || 0) + 1;
      for (let j = 0; j < item.filhos.length; j++) {
        const f = item.filhos[j];
        const rel = item.pasta.caminho ? (item.pasta.caminho + '/' + f.name) : f.name;
        if (f.mimeType === 'application/vnd.google-apps.folder') {
          if (devePularPasta(f.name)) continue;
          await store.salvarPasta({
            id: f.id,
            nome: f.name,
            parent_id: item.pasta.id,
            caminho: rel
          });
          trabalho.fila.push({ id: f.id, caminho: rel });
        } else {
          const metaArq = { nome: f.name, mimeType: f.mimeType };
          const classeArq = md.classificarArquivo(rel, metaArq);
          if (!classeArq.ok && !f.trashed) {
            if (typeof trabalho.ignorados === 'number') trabalho.ignorados += 1;
            continue;
          }
          trabalho.arquivos.push({
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            parents: f.parents || [],
            trashed: Boolean(f.trashed),
            md5Checksum: f.md5Checksum || '',
            modifiedTime: f.modifiedTime || '',
            caminho: rel
          });
        }
      }
    }
    await store.salvarTrabalho(trabalho);
  }
  if (!trabalho.fila.length) {
    trabalho.fase = 'aplicar';
    trabalho.indice = 0;
  }
  await store.salvarTrabalho(trabalho);
  return trabalho;
}

async function avancarAplicacao(store, drive, trabalho, inicio) {
  while (trabalho.indice < trabalho.arquivos.length && !orcamentoEsgotado(inicio)) {
    const fim = Math.min(trabalho.arquivos.length, trabalho.indice + cfg.loteArquivos());
    const fatia = trabalho.arquivos.slice(trabalho.indice, fim);
    await mapLimite(fatia, cfg.paralelo(), async function (f) {
      const classe = md.classificarArquivo(f.caminho, { nome: f.name, mimeType: f.mimeType });
      if (classe.ok && !classe.inativo && !f.trashed && f.conteudo == null) {
        try { f.conteudo = await drive.downloadText(f.id); } catch (e) { f.conteudo = ''; }
      }
      return f;
    });
    for (let i = 0; i < fatia.length; i++) {
      const f = fatia[i];
      const r = await aplicarArquivo(store, drive, f, f.caminho, f.trashed ? 'lixeira' : '', inicio);
      if (r && r.continuar) {
        await store.salvarTrabalho(trabalho);
        return trabalho;
      }
      if (r && r.aplicado) trabalho.aplicados += 1;
      else trabalho.ignorados += 1;
      delete f.conteudo;
    }
    trabalho.indice = fim;
    await store.salvarTrabalho(trabalho);
  }
  if (trabalho.indice >= trabalho.arquivos.length) trabalho.fase = 'corrigir';
  await store.salvarTrabalho(trabalho);
  return trabalho;
}

async function cargaInicialNoStore(store) {
  const drive = getDrive();
  const inicio = agoraMs();
  let trabalho = await store.lerTrabalho();
  if (!trabalho || trabalho.tipo !== 'carga' || trabalho.concluido) {
    trabalho = await iniciarTrabalhoCarga(store, drive);
  }
  let passos = 0;
  const tetoPassos = cfg.passosMax();
  while (!trabalho.concluido && !orcamentoEsgotado(inicio) && (!tetoPassos || passos < tetoPassos)) {
    passos += 1;
    if (trabalho.fase === 'indexar') {
      trabalho = await avancarIndexacao(store, drive, trabalho, inicio);
      continue;
    }
    if (trabalho.fase === 'aplicar') {
      trabalho = await avancarAplicacao(store, drive, trabalho, inicio);
      continue;
    }
    if (trabalho.fase === 'corrigir') {
      await corrigirRegistrosGravados(store);
      await aplicarRegraIndicePendencias(store);
      const fin = await reconciliarFinanceiro(store, drive, inicio);
      if (fin && fin.continuar) {
        await store.salvarTrabalho(trabalho);
        break;
      }
      trabalho.fase = 'puxar';
      await store.salvarTrabalho(trabalho);
      continue;
    }
    if (trabalho.fase === 'puxar') {
      await store.salvarEstadoSync({ page_token: trabalho.token_antes, ultima_carga_em: Date.now() });
      const puxado = await puxarMudancasNoStore(store, inicio);
      if (puxado && puxado.continuar) {
        await store.salvarTrabalho(trabalho);
        break;
      }
      trabalho.concluido = true;
      trabalho.page_token = puxado.page_token;
      trabalho.fase = 'concluido';
      await store.salvarTrabalho(trabalho);
      return {
        concluido: true,
        aplicados: trabalho.aplicados,
        ignorados: trabalho.ignorados,
        pastas: trabalho.pastas,
        page_token: puxado.page_token
      };
    }
    break;
  }
  await store.salvarTrabalho(trabalho);
  return {
    concluido: Boolean(trabalho.concluido),
    continuar: !trabalho.concluido,
    fase: trabalho.fase,
    aplicados: trabalho.aplicados,
    ignorados: trabalho.ignorados,
    pastas: trabalho.pastas,
    indice: trabalho.indice,
    arquivos: (trabalho.arquivos || []).length
  };
}

async function corrigirDadosNoStore(store) {
  const drive = getDrive();
  const inicio = agoraMs();
  let trabalho = await store.lerTrabalho();
  if (trabalho && trabalho.tipo === 'carga' && !trabalho.concluido) {
    return { concluido: false, continuar: true, fase: trabalho.fase, motivo: 'carga-incompleta' };
  }
  if (!trabalho || trabalho.tipo !== 'corrigir' || trabalho.concluido) {
    const arquivos = (await store.listarArquivos()).filter(function (a) {
      return a && a.tipo === 'tarefa';
    });
    trabalho = {
      tipo: 'corrigir',
      fase: 'copias',
      arquivos: arquivos.map(function (a) {
        return {
          file_id: a.file_id,
          caminho: a.caminho,
          nome: a.nome,
          md5: a.md5,
          modified_time: a.modified_time,
          ativo: Boolean(a.ativo)
        };
      }),
      indice: 0,
      inativados: 0,
      duplicatas: 0,
      concluidos_arquivos: 0,
      concluido: false,
      iniciado_em: inicio
    };
    await store.salvarTrabalho(trabalho);
  }
  let passos = 0;
  const tetoPassos = cfg.passosMax();
  while (!trabalho.concluido && !orcamentoEsgotado(inicio) && (!tetoPassos || passos < tetoPassos)) {
    passos += 1;
    if (trabalho.fase === 'copias') {
      const corr = await corrigirRegistrosGravados(store);
      trabalho.inativados += corr.inativados || 0;
      trabalho.duplicatas += corr.duplicatas || 0;
      trabalho.fase = 'reler';
      trabalho.indice = 0;
      await store.salvarTrabalho(trabalho);
      continue;
    }
    if (trabalho.fase === 'reler') {
      while (trabalho.indice < trabalho.arquivos.length && !orcamentoEsgotado(inicio)) {
        const a = trabalho.arquivos[trabalho.indice];
        trabalho.indice += 1;
        const classe = md.classificarArquivo(a.caminho, { nome: a.nome, mimeType: 'text/markdown' });
        if (!classe.ok || classe.inativo || md.caminhoCopiaOuHash(a.caminho) || md.emBackup(a.caminho)) continue;
        let texto = '';
        try { texto = await drive.downloadText(a.file_id); } catch (e) { continue; }
        const aplicado = await aplicarArquivo(store, drive, {
          id: a.file_id,
          name: a.nome,
          mimeType: 'text/markdown',
          md5Checksum: a.md5,
          modifiedTime: a.modified_time,
          conteudo: texto
        }, a.caminho, '', inicio);
        if (aplicado && aplicado.continuar) {
          trabalho.indice -= 1;
          await store.salvarTrabalho(trabalho);
          break;
        }
        trabalho.concluidos_arquivos += 1;
        if (trabalho.indice % cfg.loteArquivos() === 0) await store.salvarTrabalho(trabalho);
      }
      if (trabalho.indice >= trabalho.arquivos.length) trabalho.fase = 'indice';
      await store.salvarTrabalho(trabalho);
      continue;
    }
    if (trabalho.fase === 'indice') {
      trabalho.duplicatas += await aplicarRegraIndicePendencias(store);
      const corr2 = await corrigirRegistrosGravados(store);
      trabalho.inativados += corr2.inativados || 0;
      trabalho.duplicatas += corr2.duplicatas || 0;
      trabalho.fase = 'financeiro';
      await store.salvarTrabalho(trabalho);
      continue;
    }
    if (trabalho.fase === 'financeiro') {
      const fin = await reconciliarFinanceiro(store, drive, inicio);
      if (fin && fin.continuar) {
        await store.salvarTrabalho(trabalho);
        break;
      }
      trabalho.financeiro = fin;
      trabalho.concluido = true;
      trabalho.fase = 'concluido';
      await store.salvarTrabalho(trabalho);
      return {
        concluido: true,
        inativados: trabalho.inativados,
        duplicatas: trabalho.duplicatas,
        arquivos_relidos: trabalho.concluidos_arquivos,
        financeiro: fin
      };
    }
    break;
  }
  await store.salvarTrabalho(trabalho);
  return {
    concluido: Boolean(trabalho.concluido),
    continuar: !trabalho.concluido,
    fase: trabalho.fase,
    indice: trabalho.indice,
    arquivos: (trabalho.arquivos || []).length,
    inativados: trabalho.inativados,
    duplicatas: trabalho.duplicatas
  };
}

async function corrigirDados() {
  return comLock(corrigirDadosNoStore);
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
    const cursor = await lerCursorPuxar(store);
    if (!estado.pending && !(cursor && !cursor.concluido)) {
      return { ok: true, status: 200, duplicado: true };
    }
  }
  await store.salvarEstadoSync({ pending: true });
  const puxado = await puxarMudancas();
  if (puxado && puxado.ocupado) {
    await store.salvarEstadoSync({ pending: true });
    return { ok: true, status: 200, duplicado: Boolean(reg.duplicado), puxado: puxado, continuar: true };
  }
  if (puxado && puxado.continuar) {
    await store.salvarEstadoSync({ pending: true });
    const seguimento = await agendarContinuacaoConferencia({ mesmoSemAutomacao: true });
    return {
      ok: true,
      status: 202,
      duplicado: Boolean(reg.duplicado),
      puxado: puxado,
      continuar: true,
      continuacao_agendada: Boolean(seguimento && seguimento.agendado)
    };
  }
  await store.salvarEstadoSync({ pending: false });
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
    const carga = await cargaInicialNoStore(store);
    if (!carga.concluido) {
      return Object.assign({ ok: false, carga_incompleta: true }, carga);
    }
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

async function conferirNoStore(store, inicioOrcamento) {
  const inicio = inicioOrcamento || agoraMs();
  let trabalho = await store.lerTrabalho();
  if (trabalho && trabalho.tipo === 'carga' && !trabalho.concluido) {
    return { concluido: false, continuar: true, fase: trabalho.fase, motivo: 'carga-incompleta' };
  }
  if (trabalho && trabalho.tipo === 'puxar' && !trabalho.concluido) {
    const puxadoPendente = await puxarMudancasNoStore(store, inicio);
    if (puxadoPendente && puxadoPendente.continuar) {
      return { concluido: false, continuar: true, fase: 'puxar', motivo: 'sync-pendente' };
    }
    trabalho = await store.lerTrabalho();
  }
  if (!trabalho || trabalho.tipo !== 'conferencia' || trabalho.concluido) {
    const continuacoes = Number(trabalho && trabalho.continuacoes) || 0;
    trabalho = {
      tipo: 'conferencia',
      fase: 'puxar',
      continuacoes: continuacoes,
      fila: [{ id: cfg.raizCofreId(), caminho: '' }],
      arquivos: [],
      indice: 0,
      pastas: 0,
      ignorados: 0,
      fechar_indice: 0,
      avisosNeon: [],
      abertos: [],
      formatos: { legado: 0, caixa: 0, json: 0, invalido: 0 },
      concluido: false,
      iniciado_em: inicio
    };
    await store.salvarPasta({ id: cfg.raizCofreId(), nome: 'raiz', parent_id: '', caminho: '' });
    await store.salvarTrabalho(trabalho);
  }
  const drive = getDrive();
  const raiz = cfg.raizCofreId();
  let passos = 0;
  const tetoPassos = cfg.passosMax();

  if (trabalho.fase === 'puxar') {
    const puxado = await puxarMudancasNoStore(store, inicio);
    if (puxado && puxado.continuar) {
      await store.salvarTrabalho(trabalho);
      return {
        concluido: false,
        continuar: true,
        fase: trabalho.fase,
        indice: trabalho.indice,
        arquivos: (trabalho.arquivos || []).length,
        avisos: (trabalho.abertos || []).length
      };
    }
    trabalho.fase = 'indexar';
    await store.salvarTrabalho(trabalho);
  }

  while (trabalho.fase === 'indexar' && !orcamentoEsgotado(inicio) && (!tetoPassos || passos < tetoPassos)) {
    passos += 1;
    trabalho = await avancarIndexacao(store, drive, trabalho, inicio);
    if (trabalho.fase === 'aplicar') {
      trabalho.fase = 'comparar';
      trabalho.indice = 0;
      await store.salvarTrabalho(trabalho);
    }
  }

  if (trabalho.fase === 'comparar') {
    const neonArquivos = await store.listarArquivos();
    const porId = new Map();
    neonArquivos.forEach(function (a) { porId.set(a.file_id, a); });
    while (trabalho.indice < trabalho.arquivos.length && !orcamentoEsgotado(inicio) && (!tetoPassos || passos < tetoPassos)) {
      passos += 1;
      const f = trabalho.arquivos[trabalho.indice];
      trabalho.indice += 1;
      const classe = md.classificarArquivo(f.caminho, { nome: f.name, mimeType: f.mimeType });
      if (!classe.ok) continue;
      const copia = porId.get(f.id);
      const inativoDrive = Boolean(f.trashed) || classe.inativo;
      if (!copia) {
        const id = chaveAviso(classe.tipo, f.id, 'ausente-no-neon');
        await store.gravarAviso({
          id: id, tipo: classe.tipo, registro_id: f.id, caminho: f.caminho,
          motivo: 'ausente-no-neon', detalhe: 'arquivo no Drive sem copia no Neon'
        });
        trabalho.abertos.push(id);
        continue;
      }
      if (inativoDrive && copia.ativo) {
        const id = chaveAviso(classe.tipo, f.id, 'deveria-estar-inativo');
        await store.gravarAviso({
          id: id, tipo: classe.tipo, registro_id: f.id, caminho: f.caminho,
          motivo: 'deveria-estar-inativo', detalhe: 'Drive marca lixeira ou _backup e a copia ainda esta ativa'
        });
        trabalho.abertos.push(id);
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
        const id = chaveAviso(classe.tipo, f.id, 'conteudo-diferente');
        await store.gravarAviso({
          id: id, tipo: classe.tipo, registro_id: f.id, caminho: f.caminho,
          motivo: 'conteudo-diferente', detalhe: 'conteudo do Drive difere da copia no Neon'
        });
        trabalho.abertos.push(id);
      }
      if (!inativoDrive && copia.ativo && textoDrive && hashDrive === copia.conteudo_hash) {
        if (classe.tipo === 'tarefa') {
          const esperados = md.parseTarefas(f.caminho, textoDrive);
          const noNeon = (await store.listarTarefas({ incluirInativos: true })).filter(function (t) { return t.file_id === f.id && !t.inativo; });
          const mapa = new Map(noNeon.map(function (t) { return [t.id, t]; }));
          esperados.forEach(function (t) {
            const atual = mapa.get(t.id);
            if (atual && assinaturaRegistro('tarefa', atual) !== assinaturaRegistro('tarefa', t)) {
              trabalho.avisosNeon.push({ tipo: 'tarefa', registro_id: t.id, caminho: f.caminho });
            }
          });
        } else if (classe.tipo === 'cliente') {
          const cli = md.parseCliente(f.caminho, textoDrive);
          const noNeon = (await store.listarClientes({ incluirInativos: true })).find(function (c) { return c.file_id === f.id && !c.inativo; });
          if (noNeon && assinaturaRegistro('cliente', noNeon) !== assinaturaRegistro('cliente', cli)) {
            trabalho.avisosNeon.push({ tipo: 'cliente', registro_id: cli.id, caminho: f.caminho });
          }
        } else if (classe.tipo === 'financeiro') {
          const parsedFin = md.parseFinanceiro(f.caminho, textoDrive);
          if (parsedFin.formato !== 'invalido') {
            const brutoNeon = await store.listarFinanceiroBruto({ incluirInativos: true });
            const noNeon = brutoNeon.filter(function (t) { return t.file_id === f.id && !t.inativo; });
            const mapa = new Map(noNeon.map(function (t) { return [t.id, t]; }));
            const base = parsedFin.formato === 'caixa'
              ? [].concat(parsedFin.cadastros || [], parsedFin.ajustes || [], parsedFin.estado ? [parsedFin.estado] : [])
              : parsedFin.lancamentos;
            base.forEach(function (t) {
              const atual = mapa.get(t.id);
              if (atual && assinaturaRegistro('financeiro', atual) !== assinaturaRegistro('financeiro', t)) {
                trabalho.avisosNeon.push({ tipo: 'financeiro', registro_id: t.id, caminho: f.caminho });
              }
            });
          }
        }
      }
      if (!inativoDrive && copia.ativo && textoDrive) {
        if (classe.tipo === 'tarefa') {
          const noDrive = md.parseTarefas(f.caminho, textoDrive);
          const noNeon = (await store.listarTarefas({ incluirInativos: true })).filter(function (t) { return t.file_id === f.id && !t.inativo; });
          const idsDriveTar = new Set(noDrive.map(function (t) { return t.id; }));
          for (let ti = 0; ti < noNeon.length; ti++) {
            const t = noNeon[ti];
            if (!idsDriveTar.has(t.id)) {
              const id = chaveAviso('tarefa', t.id, 'ausente-no-arquivo');
              await store.gravarAviso({
                id: id, tipo: 'tarefa', registro_id: t.id, caminho: f.caminho,
                motivo: 'ausente-no-arquivo', detalhe: 'tarefa ativa na copia e ausente no arquivo do Drive'
              });
              trabalho.abertos.push(id);
            }
          }
        }
        if (classe.tipo === 'financeiro') {
          const parsedFin = md.parseFinanceiro(f.caminho, textoDrive);
          if (parsedFin.formato === 'invalido') {
            trabalho.formatos.invalido += 1;
            const id = chaveAviso('financeiro', f.id, 'formato-financeiro-invalido');
            await store.gravarAviso({
              id: id, tipo: 'financeiro', registro_id: f.id, caminho: f.caminho,
              motivo: 'formato-financeiro-invalido',
              detalhe: parsedFin.motivo || 'formato financeiro desconhecido ou invalido; dados anteriores preservados'
            });
            trabalho.abertos.push(id);
          } else {
            if (parsedFin.formato === 'caixa' && parsedFin.completo) trabalho.formatos.json += 1;
            else if (parsedFin.formato === 'caixa') trabalho.formatos.caixa += 1;
            else trabalho.formatos.legado += 1;
            const noDrive = parsedFin.formato === 'caixa'
              ? [].concat(parsedFin.cadastros || [], parsedFin.ajustes || [], parsedFin.estado ? [parsedFin.estado] : [])
              : parsedFin.lancamentos;
            const brutoNeon = await store.listarFinanceiroBruto({ incluirInativos: true });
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
                  id: id, tipo: 'financeiro', registro_id: t.id, caminho: f.caminho,
                  motivo: 'ausente-no-arquivo', detalhe: 'lancamento ativo na copia e ausente no arquivo do Drive'
                });
                trabalho.abertos.push(id);
              }
            }
          }
        }
      }
      if (!inativoDrive && !copia.ativo) {
        const id = chaveAviso(classe.tipo, f.id, 'inativo-indevido');
        await store.gravarAviso({
          id: id, tipo: classe.tipo, registro_id: f.id, caminho: f.caminho,
          motivo: 'inativo-indevido', detalhe: 'arquivo ativo no Drive e inativo na copia'
        });
        trabalho.abertos.push(id);
      }
      if (trabalho.indice % cfg.loteArquivos() === 0) await store.salvarTrabalho(trabalho);
    }
    if (trabalho.indice >= trabalho.arquivos.length) {
      trabalho.fase = 'fechar';
      await store.salvarTrabalho(trabalho);
    }
  }

  if (trabalho.fase === 'fechar' && !orcamentoEsgotado(inicio)) {
    const noEscopoIds = new Set();
    trabalho.arquivos.forEach(function (f) {
      const classe = md.classificarArquivo(f.caminho, { nome: f.name, mimeType: f.mimeType });
      if (classe.ok) noEscopoIds.add(f.id);
    });
    const neonArquivos = await store.listarArquivos();
    let fecharIndice = Number(trabalho.fechar_indice) || 0;
    for (let i = fecharIndice; i < neonArquivos.length; i++) {
      if (orcamentoEsgotado(inicio)) {
        trabalho.fechar_indice = i;
        await store.salvarTrabalho(trabalho);
        return {
          concluido: false,
          continuar: true,
          fase: trabalho.fase,
          indice: trabalho.indice,
          arquivos: (trabalho.arquivos || []).length,
          avisos: (trabalho.abertos || []).length
        };
      }
      trabalho.fechar_indice = i + 1;
      const a = neonArquivos[i];
      if (a.ativo && !noEscopoIds.has(a.file_id)) {
        let motivo = 'sumiu-do-drive';
        try {
          const f = await drive.getFile(a.file_id);
          if (f && f.trashed) motivo = 'lixeira';
          else {
            const caminho = await caminhoDoArquivo(store, drive, f, raiz);
            if (caminho && md.emBackup(caminho)) motivo = 'backup';
            else if (caminho && md.caminhoCopiaOuHash(caminho)) motivo = 'copia-ou-hash';
            else if (caminho == null) motivo = 'fora-do-cofre';
            else motivo = 'fora-do-escopo';
          }
        } catch (e) {
          motivo = 'sumiu-do-drive';
        }
        const id = chaveAviso(a.tipo, a.file_id, motivo);
        await store.gravarAviso({
          id: id, tipo: a.tipo, registro_id: a.file_id, caminho: a.caminho,
          motivo: motivo, detalhe: 'copia ativa no Neon sem correspondente ativo no Cofre'
        });
        trabalho.abertos.push(id);
      }
    }
    for (let ni = 0; ni < trabalho.avisosNeon.length; ni++) {
      const av = trabalho.avisosNeon[ni];
      const id = chaveAviso(av.tipo, av.registro_id, 'alterado-somente-no-neon');
      await store.gravarAviso({
        id: id, tipo: av.tipo, registro_id: av.registro_id, caminho: av.caminho,
        motivo: 'alterado-somente-no-neon',
        detalhe: 'a copia no Neon difere do Drive sem mudanca no arquivo do Cofre'
      });
      trabalho.abertos.push(id);
    }
    if (trabalho.formatos.json && trabalho.formatos.legado) {
      const id = chaveAviso('financeiro', 'formatos', 'formatos-coexistentes');
      await store.gravarAviso({
        id: id, tipo: 'financeiro', registro_id: 'formatos', caminho: '00-Direcao/Financeiro',
        motivo: 'formatos-coexistentes',
        detalhe: 'JSON completo do Caixa Sena prevalece; arquivos mensais do formato anterior permanecem gravados'
      });
      trabalho.abertos.push(id);
    } else if (trabalho.formatos.caixa && trabalho.formatos.legado) {
      const id = chaveAviso('financeiro', 'formatos', 'formatos-misturados');
      await store.gravarAviso({
        id: id, tipo: 'financeiro', registro_id: 'formatos', caminho: '00-Direcao/Financeiro',
        motivo: 'formatos-misturados',
        detalhe: 'há arquivos ativos do formato financeiro anterior e do Caixa Sena ao mesmo tempo'
      });
      trabalho.abertos.push(id);
    }
    const estado = await store.lerEstadoSync();
    if (estado.pending) {
      const id = chaveAviso('sync', 'pending', 'sync-pendente');
      await store.gravarAviso({
        id: id, tipo: 'sync', registro_id: 'pending', caminho: '',
        motivo: 'sync-pendente', detalhe: 'havia sincronizacao pendente entre Drive e Neon'
      });
      trabalho.abertos.push(id);
    }
    const abertosUnicos = Array.from(new Set(trabalho.abertos));
    await store.resolverAvisosExceto(abertosUnicos);
    trabalho.concluido = true;
    trabalho.fase = 'concluido';
    await store.salvarTrabalho(trabalho);
    return { concluido: true, avisos: abertosUnicos.length, conferido_em: Date.now() };
  }

  await store.salvarTrabalho(trabalho);
  return {
    concluido: false,
    continuar: true,
    fase: trabalho.fase,
    indice: trabalho.indice,
    arquivos: (trabalho.arquivos || []).length,
    avisos: (trabalho.abertos || []).length
  };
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
  if (tipo !== 'retomar' && !cfg.automacaoAtiva()) {
    return { ok: true, executado: false, motivo: 'automacao-desligada' };
  }
  if (tipo === 'canal') return renovarCanalSePreciso();
  if (tipo === 'conferencia' || tipo === 'retomar') {
    const store = getStore();
    const estado = await store.lerEstadoSync();
    const trabalho = await store.lerTrabalho();
    if (estado.pending || (trabalho && trabalho.tipo === 'puxar' && !trabalho.concluido) || (trabalho && trabalho.puxar_cursor && !trabalho.puxar_cursor.concluido)) {
      const puxado = await puxarMudancas();
      if (puxado && puxado.ocupado) return puxado;
      if (puxado && puxado.continuar) {
        return Object.assign({ ok: true, concluido: false, continuar: true, motivo: 'sync-pendente' }, puxado);
      }
    }
    if (tipo === 'retomar' && trabalho && trabalho.tipo === 'corrigir' && !trabalho.concluido) {
      return corrigirDados();
    }
    if (trabalho && trabalho.tipo === 'carga' && !trabalho.concluido) {
      const carga = await cargaInicial();
      if (carga && carga.ocupado) return carga;
      if (!carga || !carga.concluido) {
        return Object.assign({ ok: true, concluido: false, continuar: true, motivo: 'carga-em-curso' }, carga || {});
      }
    }
    if (tipo === 'retomar' && !(trabalho && trabalho.tipo === 'conferencia' && !trabalho.concluido) && !cfg.automacaoAtiva()) {
      return { ok: true, concluido: true, retomado: true };
    }
    return conferir();
  }
  return { ok: false, erro: 'tipo invalido' };
}

function hostInformado(valor) {
  return String(valor || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
}

function hostConfiavel(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  if (host === 'exemplo.teste' && cfg.usarMemoria()) return true;
  if (host === 'senacomercial.com' || host === 'www.senacomercial.com') return true;
  const prod = hostInformado(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (prod && host === prod) return true;
  const proprio = hostInformado(process.env.VERCEL_URL);
  if (proprio && host === proprio) return true;
  return false;
}

function normalizarUrlCron(bruto) {
  const texto = String(bruto || '').trim();
  if (!texto) return '';
  let url;
  try {
    url = new URL(texto.indexOf('://') === -1 ? ('https://' + texto) : texto);
  } catch (e) {
    return '';
  }
  if (url.username || url.password) return '';
  const memoria = cfg.usarMemoria();
  if (url.protocol !== 'https:' && !(memoria && url.protocol === 'http:')) return '';
  if (!hostConfiavel(url.hostname) && !(memoria && url.hostname === 'exemplo.teste')) return '';
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/api/sena/cron-conferencia';
  return url.toString();
}

function urlContinuacaoConferencia() {
  const candidatos = [
    cfg.env('SENA_HIBRIDO_CRON_CONFERENCIA_URL'),
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.VERCEL_URL
  ];
  for (let i = 0; i < candidatos.length; i++) {
    const url = normalizarUrlCron(candidatos[i]);
    if (url) return url;
  }
  return '';
}

function progressoTrabalho(trabalho) {
  if (!trabalho) return '';
  const fila = Array.isArray(trabalho.fila) ? trabalho.fila.length : '';
  const arquivos = Array.isArray(trabalho.arquivos) ? trabalho.arquivos.length : '';
  const abertos = Array.isArray(trabalho.abertos) ? trabalho.abertos.length : '';
  const avisosNeon = Array.isArray(trabalho.avisosNeon) ? trabalho.avisosNeon.length : '';
  const puxar = trabalho.puxar_cursor || (trabalho.tipo === 'puxar' ? trabalho : null) || {};
  return [
    trabalho.tipo || '',
    trabalho.fase || '',
    trabalho.indice == null ? '' : trabalho.indice,
    trabalho.aplicados == null ? '' : trabalho.aplicados,
    trabalho.concluidos_arquivos == null ? '' : trabalho.concluidos_arquivos,
    trabalho.concluido ? '1' : '0',
    trabalho.pastas == null ? '' : trabalho.pastas,
    fila,
    arquivos,
    trabalho.ignorados == null ? '' : trabalho.ignorados,
    abertos,
    avisosNeon,
    trabalho.inativados == null ? '' : trabalho.inativados,
    trabalho.duplicatas == null ? '' : trabalho.duplicatas,
    trabalho.fechar_indice == null ? '' : trabalho.fechar_indice,
    trabalho.fin_indice == null ? '' : trabalho.fin_indice,
    trabalho.fin_fase || '',
    puxar.pagina || puxar.page_token || '',
    puxar.indice == null ? '' : puxar.indice,
    puxar.aplicadas == null ? '' : puxar.aplicadas
  ].join('|');
}

function manterVivo(promessa) {
  try {
    const vercel = require('@vercel/functions');
    if (vercel && typeof vercel.waitUntil === 'function') vercel.waitUntil(promessa);
  } catch (e) { /* ambiente local sem waitUntil */ }
  if (typeof global.waitUntil === 'function') global.waitUntil(promessa);
}

async function avisarContinuacao(store, motivo, detalhe) {
  await store.gravarAviso({
    id: 'sync:cron-conferencia:' + motivo,
    tipo: 'sync',
    registro_id: 'cron-conferencia',
    caminho: '',
    motivo: motivo,
    detalhe: detalhe
  });
}

async function agendarContinuacaoConferencia(opts) {
  const mesmoSemAutomacao = Boolean(opts && opts.mesmoSemAutomacao);
  if (!cfg.automacaoAtiva() && !mesmoSemAutomacao) return { agendado: false, motivo: 'automacao-desligada' };
  if (!cfg.ativo()) return { agendado: false, motivo: 'hibrido-desligado' };
  const token = cfg.chaves().cron;
  if (!token) return { agendado: false, motivo: 'cron-secret-ausente' };
  const url = urlContinuacaoConferencia();
  if (!url) return { agendado: false, motivo: 'url-ausente' };
  const store = getStore();
  const trabalho = (await store.lerTrabalho()) || {};
  const progresso = progressoTrabalho(trabalho);
  const n = Number(trabalho.continuacoes) || 0;
  if (n >= 80) {
    await avisarContinuacao(store, 'continuacao-limite', 'a continuacao do cron atingiu o limite global');
    return { agendado: false, motivo: 'limite-continuacoes' };
  }
  if (trabalho.ultimo_progresso && trabalho.ultimo_progresso === progresso && n > 0) {
    await avisarContinuacao(store, 'continuacao-sem-progresso', 'a continuacao do cron nao avancou o trabalho');
    return { agendado: false, motivo: 'sem-progresso' };
  }
  trabalho.continuacoes = n + 1;
  trabalho.ultimo_progresso = progresso;
  await store.salvarTrabalho(trabalho);
  const pedido = fetch(url, {
    method: 'GET',
    redirect: 'manual',
    headers: {
      Authorization: 'Bearer ' + token,
      'X-Sena-Continuacao': '1'
    }
  }).then(function (resp) {
    if (resp && resp.status >= 300 && resp.status < 400) {
      return { ok: false, redirecionado: true };
    }
    return resp;
  });
  manterVivo(pedido);
  const resp = await pedido;
  if (resp && resp.redirecionado) return { agendado: false, motivo: 'redirecionamento-recusado' };
  return { agendado: true, aceito: Boolean(resp && (resp.status === 202 || resp.status === 200 || resp.ok)) };
}

async function reiniciarContadorCron() {
  const store = getStore();
  const trabalho = await store.lerTrabalho();
  if (!trabalho) return;
  trabalho.continuacoes = 0;
  trabalho.ultimo_progresso = '';
  await store.salvarTrabalho(trabalho);
}

let cronPendente = Promise.resolve();

function registrarCronPendente(promessa) {
  cronPendente = Promise.resolve(promessa).catch(function () { return null; });
  manterVivo(cronPendente);
  return cronPendente;
}

async function aguardarCronPendente() {
  await cronPendente;
}

module.exports = {
  cargaInicial,
  puxarMudancas,
  processarWebhook,
  criarOuRenovarCanal,
  conferir,
  corrigirDados,
  aplicarArquivo,
  comLock,
  renovarCanalSePreciso,
  executarAutomacao,
  agendarContinuacaoConferencia,
  reiniciarContadorCron,
  registrarCronPendente,
  aguardarCronPendente,
  manterVivo,
  progressoTrabalho
};
