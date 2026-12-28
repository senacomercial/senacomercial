// Rotas da arquitetura híbrida. Só respondem com SENA_HIBRIDO_ATIVO=1.
// Financeiro exige chave própria. Logs sem corpo, token ou connection string.

const crypto = require('crypto');
const cfg = require('./sena-hibrido-config');
const md = require('./sena-hibrido-md');
const { getStore } = require('./sena-hibrido-db');
const sync = require('./sena-hibrido-sync');
const { logFalhaJarvis } = require('./jarvis-log');

const MAX_TEXTO = 20000;

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  let body = req.body;
  if (body === undefined) {
    body = await new Promise(function (resolve) {
      let data = '';
      req.on('data', function (c) { data += c; if (data.length > 1e6) req.destroy(); });
      req.on('end', function () { resolve(data); });
      req.on('error', function () { resolve(''); });
    });
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try { return JSON.parse(body || '{}'); } catch (e) { return null; }
  }
  return body && typeof body === 'object' ? body : null;
}

function safeId(id) {
  return String(id || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 120);
}

function temLeitura(token) {
  const k = cfg.chaves();
  return cfg.chaveOk(token, k.read) || cfg.chaveOk(token, k.write);
}

function temEscrita(token) {
  // Só a chave de escrita deste recurso. Chaves do Jarvis (incluindo Financeiro)
  // autenticam outro canal e não gravam mensagens, disparos nem respostas daqui.
  return cfg.chaveOk(token, cfg.chaves().write);
}

function temFinanceiro(token) {
  return cfg.chaveOk(token, cfg.chaves().financeiro);
}

function temAdmin(token) {
  return cfg.chaveOk(token, cfg.chaves().admin);
}

function temConferencia(token) {
  const k = cfg.chaves();
  return cfg.chaveOk(token, k.conferencia) || cfg.chaveOk(token, k.admin);
}

function temCron(token) {
  return cfg.chaveOk(token, cfg.chaves().cron);
}

function armazenamentoOk() {
  return cfg.usarMemoria() || cfg.conexoesDedicadasOk();
}

async function postItem(req, res, tipo) {
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return send(res, 400, { ok: false, erro: 'JSON invalido' });
  const id = safeId(body.id) || crypto.randomBytes(8).toString('hex');
  const bot = String(body.bot || body.bot_id || '').slice(0, 80);
  if (!bot) return send(res, 400, { ok: false, erro: 'informe bot' });
  const texto = typeof body.texto === 'string' ? body.texto.slice(0, MAX_TEXTO) : '';
  if ((tipo === 'mensagem' || tipo === 'resposta') && !texto.trim()) {
    return send(res, 400, { ok: false, erro: 'envie texto' });
  }
  const item = {
    id: id,
    bot_id: bot,
    conversa_id: safeId(body.conversa_id || ''),
    texto: texto,
    dados: body.dados && typeof body.dados === 'object' ? body.dados : {},
    ts: Date.now()
  };
  const store = getStore();
  let r;
  if (tipo === 'mensagem') r = await store.inserirMensagem(item);
  else if (tipo === 'disparo') r = await store.inserirDisparo(item);
  else r = await store.inserirResposta(item);
  return send(res, 200, { ok: true, id: r.item.id, duplicado: r.duplicado, ts: r.item.ts });
}

async function getItens(req, res, tipo) {
  const url = new URL(req.url, 'http://x');
  const desde = Number(url.searchParams.get('desde') || 0) || 0;
  const store = getStore();
  let itens;
  if (tipo === 'mensagem') itens = await store.listarMensagens(desde);
  else if (tipo === 'disparo') itens = await store.listarDisparos(desde);
  else itens = await store.listarRespostas(desde);
  return send(res, 200, { ok: true, agora: Date.now(), itens: itens });
}

async function handle(req, res, acao) {
  const method = req.method || 'GET';
  if (method === 'OPTIONS') { res.statusCode = 204; return res.end(); }

  if (!cfg.ativo()) {
    return send(res, 404, { ok: false, erro: 'rota inexistente' });
  }

  const token = cfg.bearer(req);

  try {
    if (acao === 'saude' && method === 'GET') {
      return send(res, 200, {
        ok: true,
        ativo: true,
        armazenamento: armazenamentoOk(),
        drive: Boolean(cfg.env('GOOGLE_DRIVE_ACCESS_TOKEN') || (cfg.env('GOOGLE_SERVICE_ACCOUNT_EMAIL') && cfg.env('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY')) || global.__senaDriveMock)
      });
    }

    if (acao === 'drive-webhook' && (method === 'POST' || method === 'GET')) {
      const r = await sync.processarWebhook(req.headers || {});
      if (!r.ok) return send(res, r.status || 401, { ok: false, erro: r.erro || 'nao autorizado' });
      return send(res, r.status || 200, { ok: true, duplicado: Boolean(r.duplicado), continuar: Boolean(r.continuar) });
    }

    if ((acao === 'cron-canal' || acao === 'cron-conferencia') && (method === 'GET' || method === 'POST')) {
      if (!temCron(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const continuacao = String((req.headers && (req.headers['x-sena-continuacao'] || req.headers['X-Sena-Continuacao'])) || '') === '1';
      if (!cfg.automacaoAtiva() && !(acao === 'cron-conferencia' && continuacao)) {
        return send(res, 200, { ok: true, executado: false, motivo: 'automacao-desligada' });
      }
      if (!armazenamentoOk()) return send(res, 503, { ok: false, erro: 'armazenamento nao configurado' });
      if (acao === 'cron-conferencia' && continuacao) {
        send(res, 202, { ok: true, aceito: true });
        const fundo = (async function () {
          if (typeof global.__senaAntesTrabalhoCron === 'function') await global.__senaAntesTrabalhoCron();
          const r = await sync.executarAutomacao(cfg.automacaoAtiva() ? 'conferencia' : 'retomar');
          if (r && r.continuar && !r.ocupado) {
            await sync.agendarContinuacaoConferencia(cfg.automacaoAtiva() ? undefined : { mesmoSemAutomacao: true });
          }
          return r;
        })();
        sync.registrarCronPendente(fundo);
        return;
      }
      if (acao === 'cron-conferencia') await sync.reiniciarContadorCron();
      const r = await sync.executarAutomacao(acao === 'cron-canal' ? 'canal' : 'conferencia');
      if (acao === 'cron-conferencia' && r && r.continuar && !r.ocupado) {
        const seguimento = await sync.agendarContinuacaoConferencia();
        r.continuacao_agendada = Boolean(seguimento && seguimento.agendado);
      }
      return send(res, 200, r);
    }

    if (!armazenamentoOk()) {
      return send(res, 503, { ok: false, erro: 'armazenamento nao configurado' });
    }

    if (acao === 'mensagens' && method === 'POST') {
      if (!temEscrita(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await postItem(req, res, 'mensagem');
    }
    if (acao === 'mensagens' && method === 'GET') {
      if (!temLeitura(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await getItens(req, res, 'mensagem');
    }
    if (acao === 'disparos' && method === 'POST') {
      if (!temEscrita(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await postItem(req, res, 'disparo');
    }
    if (acao === 'disparos' && method === 'GET') {
      if (!temLeitura(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await getItens(req, res, 'disparo');
    }
    if (acao === 'respostas' && method === 'POST') {
      if (!temEscrita(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await postItem(req, res, 'resposta');
    }
    if (acao === 'respostas' && method === 'GET') {
      if (!temLeitura(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      return await getItens(req, res, 'resposta');
    }

    if (acao === 'tarefas' && method === 'GET') {
      if (!temLeitura(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const itens = await getStore().listarTarefas();
      return send(res, 200, { ok: true, tarefas: itens });
    }
    if (acao === 'clientes' && method === 'GET') {
      if (!temLeitura(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const itens = await getStore().listarClientes();
      return send(res, 200, { ok: true, clientes: itens });
    }
    if (acao === 'financeiro' && method === 'GET') {
      if (!temFinanceiro(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const store = getStore();
      const itens = await store.listarLancamentos({ incluirInativos: true });
      const bruto = store.listarFinanceiroBruto ? await store.listarFinanceiroBruto({ incluirInativos: true }) : itens;
      return send(res, 200, {
        ok: true,
        lancamentos: itens,
        cadastros: bruto.filter(function (x) { return x.especie === 'cadastro'; }),
        ajustes: bruto.filter(function (x) { return x.especie === 'ajuste'; }),
        estado: bruto.filter(function (x) { return x.especie === 'estado'; })
      });
    }
    if (acao === 'resumo-financeiro' && method === 'GET') {
      if (!temFinanceiro(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const url = new URL(req.url, 'http://x');
      const mes = url.searchParams.get('mes') || '';
      const itens = await getStore().listarLancamentos();
      return send(res, 200, { ok: true, resumo: md.calcularFinanceiro(itens, Date.now(), mes || undefined) });
    }
    if (acao === 'dessincronias' && method === 'GET') {
      if (!temLeitura(token) && !temConferencia(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const avisos = await getStore().listarAvisos();
      const publicos = avisos.filter(function (a) { return a.tipo !== 'financeiro'; });
      return send(res, 200, { ok: true, avisos: publicos });
    }
    if (acao === 'dessincronias-financeiro' && method === 'GET') {
      if (!temFinanceiro(token) && !temConferencia(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const avisos = await getStore().listarAvisos();
      return send(res, 200, { ok: true, avisos: avisos.filter(function (a) { return a.tipo === 'financeiro'; }) });
    }

    if (acao === 'carga' && method === 'POST') {
      if (!temAdmin(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const r = await sync.cargaInicial();
      if (r.ocupado) return send(res, 409, { ok: false, erro: 'sincronizacao em andamento' });
      return send(res, r.continuar ? 202 : 200, r);
    }
    if (acao === 'corrigir' && method === 'POST') {
      if (!temAdmin(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const r = await sync.corrigirDados();
      if (r.ocupado) return send(res, 409, { ok: false, erro: 'sincronizacao em andamento' });
      return send(res, r.continuar ? 202 : 200, r);
    }
    if (acao === 'canal' && method === 'POST') {
      if (!temAdmin(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const r = await sync.criarOuRenovarCanal();
      if (r.ocupado) return send(res, 409, { ok: false, erro: 'sincronizacao em andamento' });
      if (r.carga_incompleta || r.continuar) return send(res, 202, r);
      return send(res, 200, r);
    }
    if (acao === 'conferencia' && method === 'POST') {
      if (!temConferencia(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const r = await sync.conferir();
      if (r.ocupado) return send(res, 409, { ok: false, erro: 'sincronizacao em andamento' });
      return send(res, r.continuar ? 202 : 200, r);
    }
    if (acao === 'puxar' && method === 'POST') {
      if (!temAdmin(token)) return send(res, 401, { ok: false, erro: 'nao autorizado' });
      const r = await sync.puxarMudancas();
      if (r.ocupado) return send(res, 409, { ok: false, erro: 'sincronizacao em andamento' });
      return send(res, r.continuar ? 202 : 200, r);
    }

    return send(res, 404, { ok: false, erro: 'rota inexistente' });
  } catch (e) {
    logFalhaJarvis('sena-hibrido ' + (acao || ''), e);
    return send(res, 500, { ok: false, erro: 'falha interna' });
  }
}

module.exports = { handle, ativo: cfg.ativo };
