/**
 * Webhook da planilha "Leads VSL MaVIS".
 * Implantar como Aplicativo da Web (Executar como: Eu; Quem pode acessar: Qualquer pessoa).
 * A URL da implantação vai só na variável de ambiente MAVIS_LEADS_WEBHOOK_URL da Vercel.
 * Não publicar essa URL no repositório (é público).
 *
 * doPost recebe o JSON da página (via /api/mavis-lead): data/hora, respostas e UTMs.
 * lead_completo com o mesmo chave_whatsapp atualiza a linha do lead_parcial.
 */

var ABA = 'Leads';
var CABECALHO = [
  'recebido_em', 'tipo', 'teste', 'nome', 'primeiro_nome', 'whatsapp', 'whatsapp_formatado',
  'imobiliaria', 'cidade', 'papel', 'corretores', 'faturamento_mensal', 'investimento_anuncios',
  'vendas_fechadas_pessoalmente', 'melhor_horario', 'utm_source', 'utm_medium', 'utm_campaign',
  'utm_content', 'utm_term', 'ad_id', 'adset_id', 'campaign_id', 'fbclid', 'pagina_url',
  'chave_whatsapp', 'minuto_clique_botao', 'obs'
];

function doGet() {
  return ContentService.createTextOutput('ok');
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var data = JSON.parse(raw);
    if (!data || typeof data !== 'object') throw new Error('json');
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ABA);
    if (!sh) throw new Error('aba');
    var row = montaLinha(data);
    var chave = String(data.chave_whatsapp || data.whatsapp || '');
    var tipo = String(data.tipo || '');
    var atualizou = false;
    if (chave && tipo === 'lead_completo') {
      var valores = sh.getDataRange().getValues();
      var colChave = CABECALHO.indexOf('chave_whatsapp');
      for (var i = 1; i < valores.length; i++) {
        if (String(valores[i][colChave]) === chave) {
          sh.getRange(i + 1, 1, 1, CABECALHO.length).setValues([row]);
          atualizou = true;
          break;
        }
      }
    }
    if (!atualizou) sh.appendRow(row);
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function montaLinha(d) {
  var nome = String(d.nome || '');
  var primeiro = nome.trim().split(/\s+/)[0] || '';
  var teste = '';
  var blob = (nome + ' ' + String(d.imobiliaria || '') + ' ' + String(d.obs || '')).toUpperCase();
  if (blob.indexOf('TESTE') !== -1) teste = 'TESTE';
  return [
    d.enviado_em || dataBrasilia(),
    d.tipo || '',
    teste,
    nome,
    primeiro,
    d.whatsapp || '',
    d.whatsapp_formatado || '',
    d.imobiliaria || '',
    d.cidade || '',
    d.papel || '',
    d.corretores || '',
    d.faturamento_mensal || '',
    d.investimento_anuncios || '',
    d.vendas_fechadas_pessoalmente || '',
    d.melhor_horario || '',
    d.utm_source || '',
    d.utm_medium || '',
    d.utm_campaign || '',
    d.utm_content || '',
    d.utm_term || '',
    d.ad_id || '',
    d.adset_id || '',
    d.campaign_id || '',
    d.fbclid || '',
    d.pagina_url || d.event_source_url || '',
    d.chave_whatsapp || d.whatsapp || '',
    d.minuto_clique_botao || '',
    d.obs || ''
  ];
}

function dataBrasilia() {
  return Utilities.formatDate(new Date(), 'America/Sao_Paulo', "yyyy-MM-dd'T'HH:mm:ssXXX");
}
