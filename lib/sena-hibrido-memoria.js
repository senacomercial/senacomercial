// Store em memória só para teste local. Não usar em produção.

function agoraMs() { return Date.now(); }

function createMemoryStore() {
  const state = {
    arquivos: new Map(),
    tarefas: new Map(),
    clientes: new Map(),
    financeiro: new Map(),
    mensagens: new Map(),
    disparos: new Map(),
    respostas: new Map(),
    webhooks: new Map(),
    avisos: new Map(),
    canais: [],
    sync: { page_token: '', pending: false, ultima_carga_em: 0, ultima_sync_em: 0 },
    trabalho: null,
    lock: null,
    pastas: new Map(),
    escritasLancamento: 0,
    lotesLancamento: 0
  };

  const PREFIXO_RASCUNHO = '__rascunho:';
  const PREFIXO_META = '__finmeta:';

  function internoFinanceiro(id) {
    const s = String(id || '');
    return s.indexOf(PREFIXO_RASCUNHO) === 0 || s.indexOf(PREFIXO_META) === 0;
  }

  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

  return {
    kind: 'memoria',
    state: state,
    async ensureSchema() { return true; },
    async adquirirLock(dono, ttlMs) {
      const agora = agoraMs();
      if (state.lock && state.lock.ate > agora && state.lock.dono !== dono) return false;
      state.lock = { dono: dono, ate: agora + ttlMs };
      return true;
    },
    async liberarLock(dono) {
      if (state.lock && state.lock.dono === dono) state.lock = null;
    },
    async lerEstadoSync() { return clone(state.sync); },
    async salvarEstadoSync(parcial) {
      state.sync = Object.assign({}, state.sync, parcial || {});
      return clone(state.sync);
    },
    async lerTrabalho() { return clone(state.trabalho); },
    async salvarTrabalho(trabalho) {
      state.trabalho = clone(trabalho);
      return clone(state.trabalho);
    },
    async registrarWebhook(chave, dados) {
      if (state.webhooks.has(chave)) return { duplicado: true };
      state.webhooks.set(chave, Object.assign({ chave: chave, recebido_em: agoraMs() }, dados || {}));
      return { duplicado: false };
    },
    async upsertArquivo(arq) {
      const atual = state.arquivos.get(arq.file_id);
      if (atual && atual.modified_time && arq.modified_time && String(arq.modified_time) < String(atual.modified_time)) {
        return { ignorado: true, motivo: 'fora-de-ordem' };
      }
      state.arquivos.set(arq.file_id, Object.assign({}, atual || {}, arq, { visto_em: agoraMs() }));
      return { ignorado: false };
    },
    async lerArquivo(fileId) { return clone(state.arquivos.get(fileId) || null); },
    async listarArquivos() { return Array.from(state.arquivos.values()).map(clone); },
    async upsertTarefa(item) { state.tarefas.set(item.id, Object.assign({}, item)); },
    async upsertCliente(item) { state.clientes.set(item.id, Object.assign({}, item)); },
    async upsertLancamento(item) {
      state.escritasLancamento += 1;
      state.financeiro.set(item.id, Object.assign({}, item));
    },
    async upsertLancamentosLote(itens) {
      const lista = itens || [];
      if (!lista.length) return { gravados: 0 };
      state.lotesLancamento += 1;
      for (let i = 0; i < lista.length; i++) {
        const item = lista[i];
        state.escritasLancamento += 1;
        state.financeiro.set(item.id, Object.assign({}, item));
      }
      return { gravados: lista.length };
    },
    async publicarFinanceiroRascunhos(idsPublicados) {
      const keep = new Set(idsPublicados || []);
      const agora = agoraMs();
      state.financeiro.forEach(function (item, id) {
        if (String(id).indexOf(PREFIXO_RASCUNHO) !== 0 || item.inativo_motivo === 'rascunho-publicado') return;
        const publicadoId = String(id).slice(PREFIXO_RASCUNHO.length);
        const publicado = Object.assign({}, item, { id: publicadoId, atualizado_em: agora });
        state.financeiro.set(publicadoId, publicado);
        state.financeiro.set(id, Object.assign({}, item, {
          inativo: true,
          inativo_motivo: 'rascunho-publicado',
          atualizado_em: agora
        }));
      });
      state.financeiro.forEach(function (item, id) {
        if (internoFinanceiro(id)) return;
        if (!keep.has(id) && !item.inativo) {
          state.financeiro.set(id, Object.assign({}, item, {
            inativo: true,
            inativo_motivo: item.inativo_motivo || 'ausente-no-espelho',
            atualizado_em: agora
          }));
        }
      });
      return { publicado: true };
    },
    contadoresFinanceiro() {
      return { escritas: state.escritasLancamento, lotes: state.lotesLancamento };
    },
    async inativarAusentes(fileId, tipo, idsPresentes) {
      const keep = idsPresentes instanceof Set ? idsPresentes : new Set(idsPresentes || []);
      const mapa = tipo === 'tarefa' ? state.tarefas : (tipo === 'financeiro' ? state.financeiro : state.clientes);
      mapa.forEach(function (item, id) {
        if (tipo === 'financeiro' && item.especie === 'ocorrencia') return;
        if (item.file_id === fileId && !keep.has(id) && !item.inativo) {
          mapa.set(id, Object.assign({}, item, { inativo: true, inativo_motivo: 'ausente-no-arquivo' }));
        }
      });
    },
    async marcarRegistrosDoArquivo(fileId, inativo, motivo) {
      function marcar(mapa) {
        mapa.forEach(function (item, id) {
          if (item.file_id === fileId && !internoFinanceiro(id)) {
            mapa.set(id, Object.assign({}, item, { inativo: Boolean(inativo), inativo_motivo: inativo ? motivo : '' }));
          }
        });
      }
      marcar(state.tarefas);
      marcar(state.clientes);
      marcar(state.financeiro);
    },
    async listarTarefas(opts) {
      const soAtivos = !opts || opts.incluirInativos !== true;
      return Array.from(state.tarefas.values()).filter(function (t) { return soAtivos ? !t.inativo : true; }).map(clone);
    },
    async listarClientes(opts) {
      const soAtivos = !opts || opts.incluirInativos !== true;
      return Array.from(state.clientes.values()).filter(function (t) { return soAtivos ? !t.inativo : true; }).map(clone);
    },
    async listarLancamentos(opts) {
      const soAtivos = !opts || opts.incluirInativos !== true;
      return Array.from(state.financeiro.values()).filter(function (t) {
        if (internoFinanceiro(t.id)) return false;
        if (t.especie && t.especie !== 'ocorrencia') return false;
        return soAtivos ? !t.inativo : true;
      }).map(clone);
    },
    async listarFinanceiroBruto(opts) {
      const soAtivos = !opts || opts.incluirInativos !== true;
      return Array.from(state.financeiro.values()).filter(function (t) {
        if (internoFinanceiro(t.id)) return false;
        return soAtivos ? !t.inativo : true;
      }).map(clone);
    },
    async inserirMensagem(item) {
      if (state.mensagens.has(item.id)) return { duplicado: true, item: clone(state.mensagens.get(item.id)) };
      state.mensagens.set(item.id, Object.assign({}, item));
      return { duplicado: false, item: clone(item) };
    },
    async listarMensagens(desde) {
      const corte = Number(desde) || 0;
      return Array.from(state.mensagens.values()).filter(function (m) { return m.ts > corte; }).sort(function (a, b) { return a.ts - b.ts; }).map(clone);
    },
    async inserirDisparo(item) {
      if (state.disparos.has(item.id)) return { duplicado: true, item: clone(state.disparos.get(item.id)) };
      state.disparos.set(item.id, Object.assign({}, item));
      return { duplicado: false, item: clone(item) };
    },
    async listarDisparos(desde) {
      const corte = Number(desde) || 0;
      return Array.from(state.disparos.values()).filter(function (m) { return m.ts > corte; }).sort(function (a, b) { return a.ts - b.ts; }).map(clone);
    },
    async inserirResposta(item) {
      if (state.respostas.has(item.id)) return { duplicado: true, item: clone(state.respostas.get(item.id)) };
      state.respostas.set(item.id, Object.assign({}, item));
      return { duplicado: false, item: clone(item) };
    },
    async listarRespostas(desde) {
      const corte = Number(desde) || 0;
      return Array.from(state.respostas.values()).filter(function (m) { return m.ts > corte; }).sort(function (a, b) { return a.ts - b.ts; }).map(clone);
    },
    async salvarCanal(canal) {
      state.canais.forEach(function (c) { if (c.ativo) c.ativo = false; });
      state.canais.push(Object.assign({ ativo: true }, canal));
    },
    async lerCanalAtivo() {
      const ativos = state.canais.filter(function (c) { return c.ativo; });
      return clone(ativos.length ? ativos[ativos.length - 1] : null);
    },
    async gravarAviso(aviso) {
      const id = aviso.id;
      const atual = state.avisos.get(id);
      if (atual && !atual.resolvido_em) {
        state.avisos.set(id, Object.assign({}, atual, { visto_em: agoraMs(), motivo: aviso.motivo, detalhe: aviso.detalhe || atual.detalhe }));
        return;
      }
      state.avisos.set(id, Object.assign({ desde: agoraMs(), visto_em: agoraMs(), resolvido_em: null }, aviso));
    },
    async listarAvisos(opts) {
      const soAbertos = !opts || opts.incluirResolvidos !== true;
      return Array.from(state.avisos.values()).filter(function (a) { return soAbertos ? !a.resolvido_em : true; }).map(clone);
    },
    async resolverAvisosExceto(idsAbertos) {
      const keep = new Set(idsAbertos || []);
      state.avisos.forEach(function (a, id) {
        if (!a.resolvido_em && !keep.has(id)) {
          state.avisos.set(id, Object.assign({}, a, { resolvido_em: agoraMs() }));
        }
      });
    },
    async salvarPasta(pasta) { state.pastas.set(pasta.id, Object.assign({}, pasta)); },
    async lerPasta(id) { return clone(state.pastas.get(id) || null); },
    reset() {
      state.arquivos.clear();
      state.tarefas.clear();
      state.clientes.clear();
      state.financeiro.clear();
      state.mensagens.clear();
      state.disparos.clear();
      state.respostas.clear();
      state.webhooks.clear();
      state.avisos.clear();
      state.canais = [];
      state.sync = { page_token: '', pending: false, ultima_carga_em: 0, ultima_sync_em: 0 };
      state.trabalho = null;
      state.lock = null;
      state.pastas.clear();
      state.escritasLancamento = 0;
      state.lotesLancamento = 0;
    }
  };
}

let singleton = null;
function getMemoryStore() {
  if (!singleton) singleton = createMemoryStore();
  return singleton;
}

module.exports = { createMemoryStore, getMemoryStore };
