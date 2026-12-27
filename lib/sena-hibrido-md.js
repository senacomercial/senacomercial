// Leitura de Markdown do Cofre: tarefas, clientes e fluxo de caixa.
// Não grava no Drive. Lançamento cancelado permanece no arquivo, só muda o status.

const crypto = require('crypto');
const cfg = require('./sena-hibrido-config');
const caixa = require('./sena-hibrido-caixa');

function hashId(texto) {
  return crypto.createHash('sha256').update(String(texto)).digest('hex').slice(0, 16);
}

function parseFrontmatter(texto) {
  const src = String(texto || '').replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { meta: {}, corpo: src };
  const meta = {};
  m[1].split(/\r?\n/).forEach(function (linha) {
    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(linha);
    if (!kv) return;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    meta[kv[1]] = v;
  });
  return { meta: meta, corpo: src.slice(m[0].length) };
}

function normalizarStatusCliente(valor) {
  const s = String(valor || '').trim().toLowerCase();
  if (!s) return '';
  if (/^(inativo|inativa|encerrado|encerrada|cancelado|cancelada|pausado|pausada)$/.test(s)) return 'inativo';
  if (/^(ativo|ativa)$/.test(s)) return 'ativo';
  if (/\binativ/.test(s)) return 'inativo';
  if (/\bativ/.test(s)) return 'ativo';
  return '';
}

function parseCliente(caminho, texto) {
  const { meta, corpo } = parseFrontmatter(texto);
  const partes = String(caminho || '').split('/');
  const marca = meta.marca || (partes.length >= 2 ? partes[1] : '');
  let status = normalizarStatusCliente(meta.cliente_status || meta.status_cliente);
  if (!status) status = normalizarStatusCliente(meta.status);
  const projetos = [];
  const linhas = corpo.split(/\r?\n/);
  let naTabela = false;
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    if (/^\|\s*Projeto\s*\|/i.test(linha)) { naTabela = true; continue; }
    if (naTabela && /^\|\s*-+/.test(linha)) continue;
    if (naTabela && /^\|/.test(linha)) {
      const cols = linha.split('|').slice(1, -1).map(function (c) { return c.trim(); });
      if (cols.length >= 4) {
        projetos.push({
          projeto: cols[0],
          tipo: cols[1],
          objetivo: cols[2],
          status: cols[3]
        });
      }
      continue;
    }
    if (naTabela && !/^\|/.test(linha)) naTabela = false;
  }
  if (!status && projetos.length) {
    const algumAtivo = projetos.some(function (p) { return /\bativo\b/i.test(p.status) && !/\binativ/i.test(p.status); });
    const todosInativos = projetos.every(function (p) { return /\binativ/i.test(p.status) || /encerrad|cancelad|pausad/i.test(p.status); });
    if (algumAtivo) status = 'ativo';
    else if (todosInativos) status = 'inativo';
  }
  if (!status) status = 'desconhecido';
  return {
    id: 'cli-' + hashId(marca || caminho),
    marca: marca,
    status: status,
    tipo_doc: meta.tipo || 'marca',
    atualizado: meta.atualizado || '',
    projetos: projetos,
    caminho: caminho
  };
}

function slugTarefa(titulo) {
  return String(titulo || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

function tituloNaoEhTarefa(titulo) {
  const t = String(titulo || '').trim();
  if (!t) return true;
  if (/:$/.test(t)) return true;
  const n = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /^(retorno|texto completo enviado|microtarefas registradas)\b/.test(n);
}

function parseTarefas(caminho, texto) {
  const { meta, corpo } = parseFrontmatter(texto);
  const tarefas = [];
  if (meta.tipo === 'tarefa' && (meta.id || meta.titulo)) {
    const tituloMeta = meta.titulo || meta.id;
    if (tituloNaoEhTarefa(tituloMeta)) return tarefas;
    tarefas.push({
      id: meta.id || ('tar-' + hashId(caminho + ':' + (meta.titulo || ''))),
      titulo: tituloMeta,
      status: meta.status || 'aberta',
      responsavel: meta.responsavel || '',
      prazo: meta.prazo || '',
      marca: meta.marca || '',
      projeto: meta.projeto || '',
      caminho: caminho
    });
    return tarefas;
  }

  const linhas = corpo.split(/\r?\n/);
  let secao = '';
  let atual = null;
  function fechar() {
    if (atual) tarefas.push(atual);
    atual = null;
  }
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    const h = /^(#{2,4})\s+(.*)$/.exec(linha);
    if (h) {
      fechar();
      secao = h[2].trim();
      continue;
    }
    const item = /^-\s+\*\*(.+?)\*\*\s*$/.exec(linha);
    if (item) {
      fechar();
      const titulo = item[1].trim();
      if (tituloNaoEhTarefa(titulo)) continue;
      atual = {
        id: 'tar-' + hashId(caminho + ':' + titulo),
        titulo: titulo,
        status: 'aberta',
        responsavel: secao,
        prazo: '',
        marca: meta.marca || '',
        projeto: meta.projeto || '',
        caminho: caminho,
        proxima_etapa: '',
        origem: ''
      };
      continue;
    }
    if (atual) {
      const prazo = /^\s+-\s+prazo:\s*(.*)$/i.exec(linha);
      if (prazo) atual.prazo = prazo[1].trim();
      const prox = /^\s+-\s+pr[oó]xima etapa:\s*(.*)$/i.exec(linha);
      if (prox) atual.proxima_etapa = prox[1].trim();
      const orig = /^\s+-\s+origem:\s*(.*)$/i.exec(linha);
      if (orig) atual.origem = orig[1].trim();
      const st = /^\s+-\s+status:\s*(.*)$/i.exec(linha);
      if (st) atual.status = st[1].trim() || atual.status;
    }
    const check = /^-\s+\[([ xX])\]\s+(.*)$/.exec(linha);
    if (check) {
      fechar();
      const titulo = check[2].trim();
      if (tituloNaoEhTarefa(titulo)) continue;
      tarefas.push({
        id: 'tar-' + hashId(caminho + ':' + titulo),
        titulo: titulo,
        status: check[1] === ' ' ? 'aberta' : 'concluida',
        responsavel: secao,
        prazo: '',
        marca: meta.marca || '',
        projeto: meta.projeto || '',
        caminho: caminho
      });
    }
  }
  fechar();
  return tarefas;
}

function numero(v) {
  if (v == null || v === '') return { ok: false, valor: null, motivo: 'valor-ausente' };
  let s = String(v).trim().replace(/\s/g, '').replace(/^R\$/i, '');
  if (!s) return { ok: false, valor: null, motivo: 'valor-ausente' };
  if (/^-?\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s) || /^-?\d+,\d{1,2}$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  } else if (/^-?\d+(\.\d+)?$/.test(s)) {
    // ponto decimal já normalizado
  } else {
    return { ok: false, valor: null, motivo: 'valor-invalido' };
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false, valor: null, motivo: 'valor-invalido' };
  return { ok: true, valor: n, motivo: '' };
}

function normalizarTipo(v) {
  const t = String(v || '').trim().toLowerCase();
  if (t === 'saida' || t === 'saída') return { ok: true, tipo: 'saida' };
  if (t === 'entrada') return { ok: true, tipo: 'entrada' };
  return { ok: false, tipo: '', motivo: t ? 'tipo-invalido' : 'tipo-ausente' };
}

function parseTabelaFinanceiro(corpo) {
  const linhas = String(corpo || '').split(/\r?\n/);
  let cab = null;
  const out = [];
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i].trim();
    if (!linha.startsWith('|')) {
      if (cab) break;
      continue;
    }
    const cols = linha.split('|').slice(1, -1).map(function (c) { return c.trim(); });
    if (!cab) {
      cab = cols.map(function (c) { return c.toLowerCase(); });
      continue;
    }
    if (cols.every(function (c) { return /^:?-+:?$/.test(c); })) continue;
    const row = {};
    cab.forEach(function (nome, idx) { row[nome] = cols[idx] || ''; });
    if (row.id) out.push(row);
  }
  return out;
}

function parseBlocosFinanceiro(corpo) {
  const linhas = String(corpo || '').split(/\r?\n/);
  const out = [];
  let atual = null;
  function fechar() {
    if (atual && atual.id) out.push(atual);
    atual = null;
  }
  for (let i = 0; i < linhas.length; i++) {
    const h = /^###\s+(\S+)\s*$/.exec(linhas[i]);
    if (h) {
      fechar();
      atual = { id: h[1].trim() };
      continue;
    }
    if (!atual) continue;
    const kv = /^-\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(linhas[i]);
    if (kv) atual[kv[1]] = kv[2].trim();
  }
  fechar();
  return out;
}

function normalizarLancamento(row, caminho, mesArquivo) {
  const status = String(row.status || '').trim().toLowerCase() || 'previsto';
  const tipoN = normalizarTipo(row.tipo);
  const valorN = numero(row.valor);
  const avisos = [];
  if (!tipoN.ok) avisos.push(tipoN.motivo);
  if (!valorN.ok) avisos.push(valorN.motivo);
  return {
    id: String(row.id).trim(),
    data: String(row.data || '').trim(),
    descricao: String(row.descricao || row['descrição'] || '').trim(),
    cliente_fornecedor: String(row.cliente_fornecedor || row.cliente || row.fornecedor || '').trim(),
    categoria: String(row.categoria || '').trim(),
    tipo: tipoN.ok ? tipoN.tipo : '',
    valor: valorN.ok ? valorN.valor : null,
    vencimento: String(row.vencimento || '').trim(),
    data_pagamento: String(row.data_pagamento || '').trim(),
    status: status,
    recorrencia: String(row.recorrencia || '').trim().toLowerCase(),
    mes: mesArquivo || '',
    caminho: caminho,
    invalido: avisos.length > 0,
    avisos: avisos
  };
}

function pareceLegado(texto, meta, corpo) {
  if (meta && (meta.tipo === 'fluxo-caixa' || meta.tipo === 'financeiro-legado')) return true;
  if (/^\|\s*id\s*\|/im.test(String(corpo || texto || ''))) return true;
  if (/^###\s+\S+/m.test(String(corpo || ''))) return true;
  return false;
}

function financeiroInvalido(motivo) {
  return {
    formato: 'invalido',
    motivo: motivo || 'formato-financeiro-desconhecido',
    mes: '',
    moeda: 'BRL',
    lancamentos: [],
    cadastros: [],
    ajustes: [],
    estado: null
  };
}

function parseFinanceiro(caminho, texto) {
  const json = caixa.tentarJsonCaixa(texto);
  if (json) {
    if (json.invalido) return financeiroInvalido(json.motivo);
    return caixa.parseJsonCaixa(caminho, json.dados);
  }
  const { meta, corpo } = parseFrontmatter(texto);
  if (caixa.ehFormatoCaixa(texto)) {
    const parsed = caixa.parseArquivoCaixa(caminho, texto, meta, corpo);
    if (!(parsed.cadastros || []).length && !(parsed.ajustes || []).length && !parsed.estado) {
      return financeiroInvalido('caixa-markdown-sem-registros');
    }
    return parsed;
  }
  if (!pareceLegado(texto, meta, corpo)) {
    return financeiroInvalido('formato-financeiro-desconhecido');
  }
  const nome = String(caminho || '').split('/').pop() || '';
  const mes = meta.mes || (/^(\d{4}-\d{2})\.md$/.exec(nome) || [])[1] || '';
  let rows = parseTabelaFinanceiro(corpo);
  if (!rows.length) rows = parseBlocosFinanceiro(corpo);
  const vistos = new Set();
  const lancamentos = [];
  rows.forEach(function (row) {
    const item = normalizarLancamento(row, caminho, mes);
    if (!item.id || vistos.has(item.id)) return;
    vistos.add(item.id);
    lancamentos.push(item);
  });
  return { formato: 'legado', origem: 'markdown', completo: false, mes: mes, moeda: meta.moeda || 'BRL', lancamentos: lancamentos };
}

function partesFuso(agora) {
  const d = agora ? new Date(agora) : new Date();
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: cfg.fuso(),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(d);
  const mapa = {};
  partes.forEach(function (p) { mapa[p.type] = p.value; });
  return mapa;
}

function hojeISO(agora) {
  const p = partesFuso(agora);
  return p.year + '-' + p.month + '-' + p.day;
}

function mesDe(lancamento) {
  if (lancamento && lancamento.mes) return String(lancamento.mes);
  const data = String((lancamento && (lancamento.data || lancamento.vencimento)) || '');
  const m = /^(\d{4}-\d{2})/.exec(data);
  return m ? m[1] : '';
}

function recorrenciaAtivaNoMes(lancamento, mesRef) {
  if (!lancamento || lancamento.status === 'cancelado' || lancamento.inativo || lancamento.invalido) return false;
  if (lancamento.tipo !== 'entrada') return false;
  const rec = String(lancamento.recorrencia || '').toLowerCase();
  if (!rec || rec === 'nenhuma' || rec === 'nao' || rec === 'não') return false;
  return mesDe(lancamento) === mesRef;
}

function mensalizar(valor, recorrencia) {
  const v = Number(valor) || 0;
  const r = String(recorrencia || '').toLowerCase();
  if (r === 'anual' || r === 'ano') return v / 12;
  if (r === 'semanal' || r === 'semana') return v * (52 / 12);
  if (r === 'trimestral') return v / 3;
  if (r === 'mensal' || r === 'mes' || r === 'mês') return v;
  return 0;
}

function calcularFinanceiro(lancamentos, agora, mesRef) {
  const hoje = hojeISO(agora);
  const mes = mesRef || cfg.mesReferencia(agora);
  const lista = lancamentos || [];
  const caixaItens = lista.filter(function (l) { return l && (l.formato === 'caixa' || l.especie === 'ocorrencia'); });
  const legado = lista.filter(function (l) { return l && l.formato !== 'caixa' && l.especie !== 'ocorrencia' && l.especie !== 'cadastro' && l.especie !== 'ajuste' && l.especie !== 'estado'; });
  if (caixaItens.length) {
    const resumo = caixa.calcularCaixa(caixaItens, agora, mes, hoje);
    if (legado.length) {
      resumo.coexistencia_legado = true;
      resumo.aviso = 'O caixa completo do Caixa Sena prevalece nas somas. Os lançamentos do formato anterior permanecem gravados e ficam fora do resumo, para não duplicar.';
    }
    return resumo;
  }
  let mrr = 0;
  let aReceber = 0;
  let aPagar = 0;
  const atrasadas = [];
  const invalidos = [];
  (lancamentos || []).forEach(function (l) {
    if (!l || l.inativo) return;
    if (l.invalido || l.valor == null || !l.tipo) {
      invalidos.push({ id: l.id, avisos: l.avisos || ['lancamento-invalido'] });
      return;
    }
    if (l.status === 'cancelado') return;
    if (recorrenciaAtivaNoMes(l, mes)) mrr += mensalizar(l.valor, l.recorrencia);
    const pago = Boolean(l.data_pagamento) || l.status === 'pago';
    if (!pago && l.tipo === 'entrada') aReceber += Number(l.valor) || 0;
    if (!pago && l.tipo === 'saida') aPagar += Number(l.valor) || 0;
    if (!pago && l.vencimento && l.vencimento < hoje) {
      atrasadas.push({
        id: l.id,
        tipo: l.tipo,
        valor: l.valor,
        vencimento: l.vencimento,
        cliente_fornecedor: l.cliente_fornecedor,
        status: l.status
      });
    }
  });
  return {
    mrr: Math.round(mrr * 100) / 100,
    a_receber: Math.round(aReceber * 100) / 100,
    a_pagar: Math.round(aPagar * 100) / 100,
    atrasadas: atrasadas,
    invalidos: invalidos,
    hoje: hoje,
    mes: mes,
    fuso: cfg.fuso()
  };
}

function caminhoRelativo(caminho) {
  return String(caminho || '').replace(/^\/+/, '').replace(/\\/g, '/');
}

function segmentos(caminho) {
  return caminhoRelativo(caminho).split('/').filter(Boolean);
}

function emBackup(caminho) {
  return segmentos(caminho).indexOf('_backup') !== -1;
}

function segmentoProibido(caminho) {
  const proib = cfg.segmentosProibidos();
  return segmentos(caminho).some(function (s) {
    if (proib.indexOf(s) !== -1) return true;
    if (/^\.env/i.test(s)) return true;
    if (/credenc|secret|token|senha|password/i.test(s) && s !== 'Pendencias-por-Responsavel.md') return true;
    return false;
  });
}

function ehHashPasta(nome) {
  return /^[A-Fa-f0-9]{64}$/.test(String(nome || ''));
}

function marcaIgnorada(nome) {
  const marca = String(nome || '');
  if (!marca) return true;
  if (cfg.marcasIgnoradas().indexOf(marca) !== -1) return true;
  if (ehHashPasta(marca) || marca.charAt(0) === '_') return true;
  return false;
}

function caminhoCopiaOuHash(caminho) {
  const partes = segmentos(caminho);
  if (partes.some(ehHashPasta)) return true;
  const cliPref = cfg.clientesPrefixo();
  if (partes.filter(function (s) { return s === cliPref; }).length > 1) return true;
  if (partes[0] === cliPref) {
    for (let i = 2; i < partes.length; i++) {
      if (partes[i] && partes[i] === partes[i - 1]) return true;
    }
  }
  return false;
}

function ehIndicePendencias(caminho) {
  return caminhoRelativo(caminho) === '00-Direcao/Pendencias-por-Responsavel.md';
}

function profundidadeTarefaProjetoOk(partes) {
  // 02-Projetos/<marca>/00-Direcao/<arquivo>
  // 02-Projetos/<marca>/<projeto>/00-Direcao/<arquivo>
  if (partes.length !== 4 && partes.length !== 5) return false;
  if (partes[partes.length - 2] !== '00-Direcao') return false;
  return true;
}

function semBackup(caminho) {
  return segmentos(caminho).filter(function (s) { return s !== '_backup'; }).join('/');
}

function classificarArquivo(caminho, meta) {
  const original = caminhoRelativo(caminho);
  const backup = emBackup(original);
  const rel = backup ? semBackup(original) : original;
  const nome = (meta && meta.nome) || original.split('/').pop() || '';
  const mime = (meta && meta.mimeType) || '';
  if (!original) return { ok: false, motivo: 'fora-do-cofre' };
  if (segmentoProibido(original) || segmentoProibido(rel)) return { ok: false, motivo: 'fora-do-escopo' };
  const md = /\.md$/i.test(nome) || mime === 'text/markdown' || mime === 'text/x-markdown';
  if (!md) return { ok: false, motivo: 'tipo-nao-markdown' };

  const partes = segmentos(rel);
  const finPref = cfg.financeiroPrefixo();
  if (rel === finPref + '/' + nome || rel.indexOf(finPref + '/') === 0) {
    if (cfg.financeiroArquivoRegex().test(nome) || (meta && meta.forcarFinanceiro)) {
      return { ok: true, tipo: 'financeiro', inativo: backup };
    }
  }

  const cliPref = cfg.clientesPrefixo();
  if (caminhoCopiaOuHash(rel) || caminhoCopiaOuHash(original)) {
    return { ok: false, motivo: 'copia-ou-hash' };
  }
  if (partes[0] === cliPref && partes.length === 3 && partes[2] === 'CLAUDE.md') {
    const marca = partes[1];
    if (marcaIgnorada(marca)) {
      return { ok: false, motivo: 'marca-ignorada' };
    }
    return { ok: true, tipo: 'cliente', inativo: backup };
  }

  const nomesTar = cfg.tarefasNomes();
  const prefsTar = cfg.tarefasPrefixos();
  const nomeTarefa = nomesTar.indexOf(nome) !== -1 || /^Tarefas.*\.md$/i.test(nome) || /^Pendenc.*\.md$/i.test(nome);
  const emPrefixo = prefsTar.some(function (p) { return rel === p + '/' + nome || rel.indexOf(p + '/') === 0; });
  const emProjetoDirecao = partes[0] === cliPref && profundidadeTarefaProjetoOk(partes) && nomeTarefa && !marcaIgnorada(partes[1]);
  if ((emPrefixo && (nomeTarefa || partes[0] === '00-Direcao')) || emProjetoDirecao) {
    if (nome === 'Estrutura-Operacao.md') return { ok: false, motivo: 'fora-do-escopo' };
    if (partes[0] === cliPref && marcaIgnorada(partes[1])) return { ok: false, motivo: 'marca-ignorada' };
    if (nomeTarefa || /tarefa|pendenc|delegac/i.test(nome)) {
      return { ok: true, tipo: 'tarefa', inativo: backup };
    }
  }

  return { ok: false, motivo: 'fora-do-escopo' };
}

module.exports = {
  hashId,
  parseFrontmatter,
  parseCliente,
  parseTarefas,
  parseFinanceiro,
  calcularFinanceiro,
  gerarOcorrenciasCaixa: caixa.gerarOcorrencias,
  classificarArquivo,
  caminhoRelativo,
  emBackup,
  caminhoCopiaOuHash,
  ehIndicePendencias,
  tituloNaoEhTarefa,
  slugTarefa,
  hojeISO,
  numero,
  normalizarTipo
};
