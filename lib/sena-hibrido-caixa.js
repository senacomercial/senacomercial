// Leitura do fluxo de caixa no formato Caixa Sena.
// Células em JSON. null é vazio. __ausente__ é campo que não existia no original.
// Não classifica conta por palpite: pf, pj ou ausente ficam exatamente como vieram.

const AUSENTE = '__ausente__';

function ehFormatoCaixa(texto) {
  const src = String(texto || '');
  return /tipo:\s*financeiro\b/.test(src) || /^##\s+Cadastros\b/m.test(src);
}

function textoSemBom(texto) {
  return String(texto || '').replace(/^\uFEFF/, '').trim();
}

function extrairJsonBruto(texto) {
  const src = textoSemBom(texto);
  if (!src) return null;
  if (src.charAt(0) === '{') return src;
  const cerca = /```(?:json)?\s*(\{[\s\S]*\})\s*```/i.exec(src);
  if (cerca) return cerca[1].trim();
  return null;
}

function pareceJsonCaixa(texto) {
  const bruto = extrairJsonBruto(texto);
  if (!bruto) return false;
  return /"items"\s*:/.test(bruto) || /"ov"\s*:/.test(bruto) || /^\s*\{/.test(bruto);
}

function ehJsonCaixaValido(dados) {
  return Boolean(
    dados &&
    typeof dados === 'object' &&
    !Array.isArray(dados) &&
    Array.isArray(dados.items) &&
    dados.ov &&
    typeof dados.ov === 'object' &&
    !Array.isArray(dados.ov)
  );
}

function tentarJsonCaixa(texto) {
  const src = textoSemBom(texto);
  const bruto = extrairJsonBruto(texto);
  if (!bruto) return null;
  const arquivoInteiroJson = src.charAt(0) === '{';
  let dados;
  try {
    dados = JSON.parse(bruto);
  } catch (e) {
    if (!arquivoInteiroJson) return null;
    return { invalido: true, motivo: 'json-financeiro-invalido' };
  }
  if (!ehJsonCaixaValido(dados)) {
    if (!arquivoInteiroJson) return null;
    return { invalido: true, motivo: 'json-financeiro-incompleto' };
  }
  return { invalido: false, dados: dados };
}

function celulaJson(obj, chave) {
  if (!obj || !Object.prototype.hasOwnProperty.call(obj, chave)) return { ausente: true };
  if (obj[chave] === null) return { nulo: true, valor: null };
  return { valor: obj[chave] };
}

function camposDeObjeto(obj) {
  const campos = {};
  Object.keys(obj || {}).forEach(function (k) {
    campos[k] = celulaJson(obj, k);
  });
  return campos;
}

function parseJsonCaixa(caminho, dados) {
  const cadastros = [];
  const vistos = new Set();
  (dados.items || []).forEach(function (item) {
    if (!item || typeof item !== 'object') return;
    const id = String(item.id == null ? '' : item.id).trim();
    if (!id || vistos.has(id)) return;
    vistos.add(id);
    cadastros.push({
      id: id,
      especie: 'cadastro',
      mes_arquivo: '',
      caminho: caminho,
      formato: 'caixa',
      completo: true,
      campos: camposDeObjeto(item)
    });
  });
  const ajustes = [];
  Object.keys(dados.ov || {}).forEach(function (chave) {
    const bruto = dados.ov[chave];
    if (!chave) return;
    const campos = (bruto && typeof bruto === 'object' && !Array.isArray(bruto))
      ? camposDeObjeto(bruto)
      : { valor: { valor: bruto } };
    ajustes.push({
      id: 'ajuste:' + chave,
      chave: chave,
      especie: 'ajuste',
      mes_arquivo: '',
      caminho: caminho,
      formato: 'caixa',
      completo: true,
      campos: campos
    });
  });
  const estado = {
    id: 'estado-geral',
    especie: 'estado',
    mes_arquivo: '',
    caminho: caminho,
    formato: 'caixa',
    completo: true,
    dados: {
      v: dados.v,
      base: dados.base || {},
      settings: dados.settings || {},
      sim: dados.sim || {},
      itemCount: cadastros.length,
      ajusteCount: ajustes.length
    }
  };
  return {
    formato: 'caixa',
    origem: 'json',
    completo: true,
    mes: '',
    moeda: 'BRL',
    cabecalho: {},
    cadastros: cadastros,
    ajustes: ajustes,
    estado: estado,
    lancamentos: []
  };
}

function partirLinha(linha) {
  const src = String(linha || '').trim();
  const corpo = src.replace(/^\|/, '').replace(/\|$/, '');
  const cols = [];
  let atual = '';
  let escape = false;
  for (let i = 0; i < corpo.length; i++) {
    const ch = corpo[i];
    if (escape) {
      atual += ch;
      escape = false;
      continue;
    }
    if (ch === '\\') {
      escape = true;
      continue;
    }
    if (ch === '|') {
      cols.push(atual.trim());
      atual = '';
      continue;
    }
    atual += ch;
  }
  cols.push(atual.trim());
  return cols;
}

function lerCelula(bruto) {
  const s = String(bruto == null ? '' : bruto).trim();
  if (s === AUSENTE) return { presente: false, nulo: false, valor: undefined };
  if (s === '') return { presente: false, nulo: false, valor: undefined };
  try {
    const valor = JSON.parse(s);
    return { presente: true, nulo: valor === null, valor: valor };
  } catch (e) {
    return { presente: true, nulo: false, valor: s, invalido: true };
  }
}

function valorOu(celula, padrao) {
  if (!celula || !celula.presente || celula.nulo) return padrao;
  return celula.valor;
}

function parseTabelaSecao(corpo, titulo) {
  const linhas = String(corpo || '').split(/\r?\n/);
  let dentro = false;
  let cab = null;
  const rows = [];
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    if (/^##\s+/.test(linha)) {
      dentro = linha.toLowerCase().indexOf(titulo.toLowerCase()) !== -1;
      cab = null;
      continue;
    }
    if (!dentro) continue;
    if (!linha.trim().startsWith('|')) {
      if (cab) break;
      continue;
    }
    const cols = partirLinha(linha);
    if (!cab) {
      cab = cols.map(function (c) { return String(c).trim().toLowerCase(); });
      continue;
    }
    if (cols.every(function (c) { return /^:?-+:?$/.test(c); })) continue;
    const row = { campos: {}, extras: {} };
    cab.forEach(function (nome, idx) {
      row.campos[nome] = lerCelula(cols[idx]);
    });
    rows.push(row);
  }
  return rows;
}

function parseEstado(corpo) {
  const m = /##\s+Estado geral[\s\S]*?```json\s*([\s\S]*?)```/i.exec(String(corpo || ''));
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (e) {
    return { invalido: true, bruto: m[1] };
  }
}

function serializarCampos(campos) {
  const out = {};
  Object.keys(campos || {}).forEach(function (k) {
    const c = campos[k];
    if (!c || !c.presente) out[k] = { ausente: true };
    else if (c.nulo) out[k] = { nulo: true, valor: null };
    else out[k] = { valor: c.valor };
  });
  return out;
}

function parseArquivoCaixa(caminho, texto, meta, corpo) {
  const nome = String(caminho || '').split('/').pop() || '';
  const mes = (meta && meta.mes) || (/^(\d{4}-\d{2})\.md$/.exec(nome) || [])[1] || '';
  const cadastros = parseTabelaSecao(corpo, 'Cadastros').map(function (row) {
    const id = String(valorOu(row.campos.id, '') || '');
    return {
      id: id,
      especie: 'cadastro',
      mes_arquivo: mes,
      caminho: caminho,
      campos: serializarCampos(row.campos)
    };
  }).filter(function (c) { return c.id; });
  const ajustes = parseTabelaSecao(corpo, 'Ajustes').map(function (row) {
    const chave = String(valorOu(row.campos.chave, '') || '');
    return {
      id: 'ajuste:' + chave,
      chave: chave,
      especie: 'ajuste',
      mes_arquivo: mes,
      caminho: caminho,
      campos: serializarCampos(row.campos)
    };
  }).filter(function (a) { return a.id; });
  const estadoBruto = parseEstado(corpo);
  const estado = estadoBruto ? {
    id: 'estado-geral',
    especie: 'estado',
    mes_arquivo: mes,
    caminho: caminho,
    dados: estadoBruto
  } : null;
  return {
    formato: 'caixa',
    origem: 'markdown',
    completo: false,
    mes: mes,
    moeda: (meta && meta.moeda) || 'BRL',
    cabecalho: meta || {},
    cadastros: cadastros,
    ajustes: ajustes,
    estado: estado,
    lancamentos: []
  };
}

function campo(reg, nome) {
  const c = reg && reg.campos && reg.campos[nome];
  if (!c || c.ausente) return { ausente: true, valor: undefined };
  if (c.nulo) return { ausente: false, nulo: true, valor: null };
  return { ausente: false, nulo: false, valor: c.valor };
}

function mesDeData(iso) {
  const m = /^(\d{4}-\d{2})/.exec(String(iso || ''));
  return m ? m[1] : '';
}

function ultimoDia(ano, mes) {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

function dataNoMes(ano, mes, dia) {
  const teto = ultimoDia(ano, mes);
  const d = Math.min(Math.max(Number(dia) || 1, 1), teto);
  return String(ano) + '-' + String(mes).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

function addMes(mes, n) {
  const a = Number(mes.slice(0, 4));
  const m = Number(mes.slice(5, 7)) - 1 + n;
  const dt = new Date(Date.UTC(a, m, 1));
  return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0');
}

function mesesEntre(inicio, fim) {
  const out = [];
  let atual = inicio;
  let guarda = 0;
  while (atual && fim && atual <= fim && guarda < 240) {
    out.push(atual);
    atual = addMes(atual, 1);
    guarda += 1;
  }
  return out;
}

function sextaEmOuDepois(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return String(iso || '');
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dia = dt.getUTCDay();
  const avanco = (5 - dia + 7) % 7;
  dt.setUTCDate(dt.getUTCDate() + avanco);
  return dt.toISOString().slice(0, 10);
}

function primeiroDiaMesSeguinte(mes) {
  return addMes(mes, 1) + '-01';
}

function numeroSetting(settings, nome) {
  if (!settings || settings[nome] == null || settings[nome] === '') return 0;
  const n = Number(settings[nome]);
  return Number.isFinite(n) ? n : 0;
}

function dataEfetiva(dataOriginal, ajuste, raissa) {
  if (ajuste) {
    const dateAj = campo(ajuste, 'date');
    if (!dateAj.ausente && !dateAj.nulo && dateAj.valor) return String(dateAj.valor);
  }
  if (raissa) return sextaEmOuDepois(dataOriginal);
  return dataOriginal;
}

function aplicarAjuste(base, aj) {
  let amount = base.amount;
  let data = base.data;
  let status = base.status;
  if (!aj) return { amount: amount, data: data, status: status };
  const amountAj = campo(aj, 'amount');
  const dateAj = campo(aj, 'date');
  const statusAj = campo(aj, 'status');
  if (!amountAj.ausente && !amountAj.nulo && amountAj.valor != null) amount = amountAj.valor;
  if (!dateAj.ausente && !dateAj.nulo && dateAj.valor) data = String(dateAj.valor);
  if (!statusAj.ausente && !statusAj.nulo && statusAj.valor) status = String(statusAj.valor);
  return { amount: amount, data: data, status: status };
}

function gerarOcorrencias(cadastros, ajustes, mesHorizonte, opcoes) {
  const porChave = new Map();
  (ajustes || []).forEach(function (a) {
    const chave = a && (a.chave || String(a.id || '').replace(/^ajuste:/, ''));
    if (chave && !a.inativo) porChave.set(chave, a);
  });
  const horizonte = mesHorizonte || addMes(new Date().toISOString().slice(0, 7), 12);
  const out = [];
  (cadastros || []).forEach(function (cad) {
    if (!cad || cad.inativo) return;
    const id = cad.id;
    const rec = campo(cad, 'rec');
    const from = campo(cad, 'from');
    const to = campo(cad, 'to');
    const day = campo(cad, 'day');
    const fromVal = from.ausente || from.nulo ? '' : String(from.valor || '');
    if (!fromVal) return;
    const datas = [];
    if (rec.valor === true) {
      const mesIni = mesDeData(fromVal);
      let mesFim = horizonte;
      if (!to.ausente && !to.nulo && to.valor) {
        const mesTo = mesDeData(String(to.valor));
        if (mesTo && mesTo < mesFim) mesFim = mesTo;
      }
      mesesEntre(mesIni, mesFim).forEach(function (mes) {
        const dia = (!day.ausente && !day.nulo && day.valor != null) ? day.valor : Number(fromVal.slice(8, 10));
        let data = dataNoMes(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), dia);
        if (mes === mesIni && fromVal > data) data = fromVal;
        if (!to.ausente && !to.nulo && to.valor && data > String(to.valor)) return;
        datas.push(data);
      });
    } else {
      datas.push(fromVal);
    }
    datas.forEach(function (dataOriginal) {
      const chave = id + '@' + dataOriginal;
      const aj = porChave.get(chave);
      const amountCad = campo(cad, 'amount');
      const tipoCad = campo(cad, 'tipo');
      const raissaCad = campo(cad, 'raissa');
      const raissa = raissaCad.valor === true;
      const amountBase = amountCad.ausente || amountCad.nulo ? null : amountCad.valor;
      const efetivaBase = dataEfetiva(dataOriginal, null, raissa);
      const ajustado = aplicarAjuste({ amount: amountBase, data: efetivaBase, status: 'open' }, aj);
      const amount = ajustado.amount;
      const data = ajustado.data;
      const status = ajustado.status;
      const conta = campo(cad, 'conta');
      const active = campo(cad, 'active');
      const offbook = campo(cad, 'offbook');
      const cat = campo(cad, 'cat');
      const desc = campo(cad, 'desc');
      const client = campo(cad, 'client');
      out.push({
        id: chave,
        especie: 'ocorrencia',
        cadastro_id: id,
        data_original: dataOriginal,
        data: data,
        vencimento: data,
        valor: typeof amount === 'number' ? amount : (amount == null ? null : Number(amount)),
        tipo: tipoCad.valor === 'out' ? 'saida' : (tipoCad.valor === 'in' ? 'entrada' : ''),
        tipo_caixa: tipoCad.ausente ? null : tipoCad.valor,
        status: status,
        status_caixa: status,
        recorrencia: rec.valor === true ? 'mensal' : 'nenhuma',
        rec: rec.ausente ? null : rec.valor,
        categoria: cat.ausente || cat.nulo ? '' : String(cat.valor || ''),
        descricao: desc.ausente || desc.nulo ? '' : String(desc.valor || ''),
        cliente_fornecedor: client.ausente || client.nulo ? '' : String(client.valor || ''),
        conta: conta.ausente ? null : (conta.nulo ? null : conta.valor),
        conta_ausente: Boolean(conta.ausente),
        active: active.ausente ? null : active.valor,
        offbook: offbook.ausente ? null : offbook.valor,
        mes: mesDeData(data),
        raissa: raissa,
        from: fromVal,
        to: to.ausente || to.nulo ? null : to.valor,
        day: day.ausente || day.nulo ? null : day.valor,
        ajuste: aj ? aj.campos : null,
        campos_cadastro: cad.campos,
        caminho: cad.caminho,
        file_id: cad.file_id,
        formato: 'caixa',
        invalido: amount == null || (tipoCad.valor !== 'in' && tipoCad.valor !== 'out'),
        inativo: active.valor === false
      });
    });
  });
  const settings = (opcoes && opcoes.settings) || {};
  const mesAtual = (opcoes && opcoes.mesAtual) || '';
  const complementos = gerarComplementosRaissa(out, ajustes, settings, mesAtual);
  return out.concat(complementos);
}

function gerarComplementosRaissa(ocorrencias, ajustes, settings, mesAtual) {
  const minimo = numeroSetting(settings, 'minRaissa');
  if (!(minimo > 0) || !mesAtual) return [];
  const porChave = new Map();
  (ajustes || []).forEach(function (a) {
    const chave = a && (a.chave || String(a.id || '').replace(/^ajuste:/, ''));
    if (chave && !a.inativo) porChave.set(chave, a);
  });
  const fim = '2027-12';
  const meses = mesesEntre(mesAtual, fim);
  const saida = [];
  meses.forEach(function (mes) {
    let soma = 0;
    (ocorrencias || []).forEach(function (o) {
      if (!o || !o.raissa || o.inativo || o.active === false) return;
      if (String(o.status_caixa || o.status || '').toLowerCase() === 'cancelado') return;
      if (mesDeData(o.data) !== mes) return;
      soma += Number(o.valor) || 0;
    });
    if (mes === '2026-11') soma += numeroSetting(settings, 'raissaPagoNov');
    const falta = minimo - soma;
    if (!(falta > 0.004)) return;
    const chave = 'topup@' + mes;
    const dataBase = primeiroDiaMesSeguinte(mes);
    const ajustado = aplicarAjuste({ amount: falta, data: dataBase, status: 'open' }, porChave.get(chave));
    const amount = typeof ajustado.amount === 'number' ? ajustado.amount : Number(ajustado.amount);
    saida.push({
      id: chave,
      especie: 'ocorrencia',
      cadastro_id: 'topup',
      data_original: dataBase,
      data: ajustado.data,
      vencimento: ajustado.data,
      valor: Number.isFinite(amount) ? amount : null,
      tipo: 'saida',
      tipo_caixa: 'out',
      status: ajustado.status,
      status_caixa: ajustado.status,
      recorrencia: 'nenhuma',
      rec: false,
      categoria: 'equipe',
      descricao: 'Complemento do mínimo da Raíssa',
      cliente_fornecedor: 'Raíssa',
      conta: null,
      conta_ausente: true,
      active: true,
      offbook: null,
      mes: mesDeData(ajustado.data),
      raissa: false,
      from: dataBase,
      to: null,
      day: 1,
      ajuste: porChave.get(chave) ? porChave.get(chave).campos : null,
      campos_cadastro: null,
      caminho: '',
      file_id: '',
      formato: 'caixa',
      invalido: !Number.isFinite(amount),
      inativo: false
    });
  });
  return saida;
}

function bucketConta(item) {
  if (!item || item.conta_ausente || item.conta == null || item.conta === '') return 'sem_conta';
  if (item.conta === 'pf') return 'pf';
  if (item.conta === 'pj') return 'pj';
  return 'sem_conta';
}

function vigenteNoMes(item, mes) {
  const fromMes = mesDeData(item.from);
  if (fromMes && fromMes > mes) return false;
  if (item.to) {
    const toMes = mesDeData(item.to);
    if (toMes && toMes < mes) return false;
  }
  return true;
}

function categoriaMrr(cat) {
  const c = String(cat || '').trim().toLowerCase();
  return c === 'clientes' || c === 'mensalidade';
}

function calcularCaixa(ocorrencias, agora, mesRef, hoje) {
  const mes = mesRef;
  let mrr = 0;
  const futuras = [];
  const avisosConta = [];
  const totais = {
    a_receber: { geral: 0, pf: 0, pj: 0, sem_conta: 0 },
    a_pagar: { geral: 0, pf: 0, pj: 0, sem_conta: 0 }
  };
  const atrasadas = [];
  (ocorrencias || []).forEach(function (l) {
    if (!l || l.inativo || l.active === false || l.offbook === true) return;
    if (l.invalido || l.valor == null || !l.tipo) return;
    if (String(l.status_caixa || l.status || '').toLowerCase() === 'cancelado') return;
    const pago = String(l.status_caixa || l.status || '').toLowerCase() === 'paid' || String(l.status || '').toLowerCase() === 'pago';
    const b = bucketConta(l);
    if (!pago && l.mes === mes) {
      if (l.tipo === 'entrada') {
        totais.a_receber.geral += Number(l.valor) || 0;
        totais.a_receber[b] += Number(l.valor) || 0;
      }
      if (l.tipo === 'saida') {
        totais.a_pagar.geral += Number(l.valor) || 0;
        totais.a_pagar[b] += Number(l.valor) || 0;
      }
    }
    if (!pago && l.vencimento && l.vencimento < hoje && l.mes === mes) {
      atrasadas.push({
        id: l.id,
        tipo: l.tipo,
        valor: l.valor,
        vencimento: l.vencimento,
        conta: l.conta_ausente ? null : l.conta,
        conta_ausente: Boolean(l.conta_ausente),
        cliente_fornecedor: l.cliente_fornecedor,
        status: l.status_caixa || l.status
      });
    }
    const recorrente = l.rec === true || l.recorrencia === 'mensal';
    if (l.tipo === 'entrada' && recorrente && categoriaMrr(l.categoria) && l.conta !== 'pf') {
      if (l.conta_ausente) avisosConta.push(l.cadastro_id || l.id);
      const mesVencimento = mesDeData(l.data_original || l.from);
      if (vigenteNoMes(l, mes) && mesVencimento === mes) mrr += Number(l.valor) || 0;
      if (mesDeData(l.from) > mes) {
        futuras.push({ id: l.cadastro_id, from: l.from, valor: l.valor, conta: l.conta_ausente ? null : l.conta, conta_ausente: Boolean(l.conta_ausente) });
      }
    }
  });
  function arred(n) { return Math.round(n * 100) / 100; }
  return {
    mrr: arred(mrr),
    a_receber: arred(totais.a_receber.geral),
    a_pagar: arred(totais.a_pagar.geral),
    a_receber_por_conta: {
      pf: arred(totais.a_receber.pf),
      pj: arred(totais.a_receber.pj),
      sem_conta: arred(totais.a_receber.sem_conta),
      geral: arred(totais.a_receber.geral)
    },
    a_pagar_por_conta: {
      pf: arred(totais.a_pagar.pf),
      pj: arred(totais.a_pagar.pj),
      sem_conta: arred(totais.a_pagar.sem_conta),
      geral: arred(totais.a_pagar.geral)
    },
    atrasadas: atrasadas,
    recorrencias_futuras: futuras,
    contas_ausentes_no_mrr: Array.from(new Set(avisosConta)),
    mes: mes,
    hoje: hoje
  };
}

module.exports = {
  AUSENTE,
  ehFormatoCaixa,
  pareceJsonCaixa,
  tentarJsonCaixa,
  parseJsonCaixa,
  partirLinha,
  lerCelula,
  parseArquivoCaixa,
  gerarOcorrencias,
  gerarComplementosRaissa,
  calcularCaixa,
  sextaEmOuDepois,
  campo
};
