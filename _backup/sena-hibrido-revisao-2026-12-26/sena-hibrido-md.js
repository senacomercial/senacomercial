// Leitura de Markdown do Cofre: tarefas, clientes e fluxo de caixa.
// Não grava no Drive. Lançamento cancelado permanece no arquivo, só muda o status.

const crypto = require('crypto');
const cfg = require('./sena-hibrido-config');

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

function parseTarefas(caminho, texto) {
  const { meta, corpo } = parseFrontmatter(texto);
  const tarefas = [];
  if (meta.tipo === 'tarefa' && (meta.id || meta.titulo)) {
    tarefas.push({
      id: meta.id || ('tar-' + hashId(caminho + ':' + (meta.titulo || ''))),
      titulo: meta.titulo || meta.id,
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
  if (!tarefas.length && (meta.tipo === 'tarefas-pendentes' || /tarefa/i.test(caminho))) {
    tarefas.push({
      id: 'tar-' + hashId(caminho),
      titulo: meta.projeto || caminho,
      status: 'registro',
      responsavel: '',
      prazo: '',
      marca: meta.marca || '',
      projeto: meta.projeto || '',
      caminho: caminho
    });
  }
  return tarefas;
}

function numero(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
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
  const tipo = String(row.tipo || '').trim().toLowerCase();
  return {
    id: String(row.id).trim(),
    data: String(row.data || '').trim(),
    descricao: String(row.descricao || row['descrição'] || '').trim(),
    cliente_fornecedor: String(row.cliente_fornecedor || row.cliente || row.fornecedor || '').trim(),
    categoria: String(row.categoria || '').trim(),
    tipo: tipo === 'saida' || tipo === 'saída' ? 'saida' : 'entrada',
    valor: numero(row.valor),
    vencimento: String(row.vencimento || '').trim(),
    data_pagamento: String(row.data_pagamento || '').trim(),
    status: status,
    recorrencia: String(row.recorrencia || '').trim().toLowerCase(),
    mes: mesArquivo || '',
    caminho: caminho
  };
}

function parseFinanceiro(caminho, texto) {
  const { meta, corpo } = parseFrontmatter(texto);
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
  return { mes: mes, moeda: meta.moeda || 'BRL', lancamentos: lancamentos };
}

function hojeISO(agora) {
  const d = agora ? new Date(agora) : new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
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

function calcularFinanceiro(lancamentos, agora) {
  const hoje = hojeISO(agora);
  let mrr = 0;
  let aReceber = 0;
  let aPagar = 0;
  const atrasadas = [];
  (lancamentos || []).forEach(function (l) {
    if (!l || l.status === 'cancelado' || l.inativo) return;
    if (l.tipo === 'entrada' && (l.recorrencia === 'mensal' || l.recorrencia === 'anual' || l.recorrencia === 'semanal' || l.recorrencia === 'trimestral' || l.recorrencia === 'mes' || l.recorrencia === 'mês')) {
      if (l.status !== 'cancelado') mrr += mensalizar(l.valor, l.recorrencia);
    }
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
    hoje: hoje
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
  if (partes[0] === cliPref && partes.length === 3 && partes[2] === 'CLAUDE.md') {
    const marca = partes[1];
    if (cfg.marcasIgnoradas().indexOf(marca) !== -1 || ehHashPasta(marca) || marca.charAt(0) === '_') {
      return { ok: false, motivo: 'marca-ignorada' };
    }
    return { ok: true, tipo: 'cliente', inativo: backup };
  }

  const nomesTar = cfg.tarefasNomes();
  const prefsTar = cfg.tarefasPrefixos();
  const nomeTarefa = nomesTar.indexOf(nome) !== -1 || /^Tarefas.*\.md$/i.test(nome) || /^Pendenc.*\.md$/i.test(nome);
  const emPrefixo = prefsTar.some(function (p) { return rel === p + '/' + nome || rel.indexOf(p + '/') === 0; });
  const emProjetoDirecao = partes[0] === cliPref && partes.indexOf('00-Direcao') !== -1 && nomeTarefa;
  if ((emPrefixo && (nomeTarefa || partes[0] === '00-Direcao')) || emProjetoDirecao) {
    if (nome === 'Estrutura-Operacao.md') return { ok: false, motivo: 'fora-do-escopo' };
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
  classificarArquivo,
  caminhoRelativo,
  emBackup,
  slugTarefa,
  hojeISO
};
