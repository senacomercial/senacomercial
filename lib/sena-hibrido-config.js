// Configuração da arquitetura híbrida SENA.
// Tudo desligado por padrão: só liga com SENA_HIBRIDO_ATIVO=1.
// IDs de pasta do Drive não são segredo; chaves e tokens vêm só de variável de ambiente.

const crypto = require('crypto');

const RAIZ_PADRAO = '1KW7IYOt79SvBP9laUWVeLrwoiSGwBNAj';
const PASTA_DRIVE_RAIZ_CONTA = '12uzM8sOiOVUD1cLrXHbSA5qVYkJ3vAAq';

function ativo() {
  return String(process.env.SENA_HIBRIDO_ATIVO || '') === '1';
}

function env(nome, padrao) {
  const v = process.env[nome];
  if (v == null || String(v).trim() === '') return padrao == null ? '' : String(padrao);
  return String(v).trim();
}

function listaEnv(nome, padrao) {
  const bruto = env(nome, '');
  if (!bruto) return padrao.slice();
  return bruto.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
}

function raizCofreId() {
  return env('SENA_COFRE_RAIZ_ID', RAIZ_PADRAO);
}

function financeiroPrefixo() {
  return env('SENA_COFRE_FINANCEIRO_PREFIXO', '00-Direcao/Financeiro').replace(/^\/+|\/+$/g, '');
}

function financeiroArquivoRegex() {
  const bruto = env('SENA_COFRE_FINANCEIRO_ARQUIVO', '^\\d{4}-\\d{2}\\.md$');
  try { return new RegExp(bruto); } catch (e) { return /^\d{4}-\d{2}\.md$/; }
}

function clientesPrefixo() {
  return env('SENA_COFRE_CLIENTES_PREFIXO', '02-Projetos').replace(/^\/+|\/+$/g, '');
}

function tarefasPrefixos() {
  return listaEnv('SENA_COFRE_TAREFAS_PREFIXOS', ['00-Direcao']);
}

function tarefasNomes() {
  return listaEnv('SENA_COFRE_TAREFAS_NOMES', [
    'Tarefas-Pendentes.md',
    'Pendencias-por-Responsavel.md',
    'Pendentes-Sem-Marca.md',
    'Delegacoes.md'
  ]);
}

function marcasIgnoradas() {
  return listaEnv('SENA_COFRE_MARCAS_IGNORADAS', [
    '_Modelo-Marca',
    '_Modelo-Oferta',
    '_Modelo-Conteudo',
    'Exemplo-Talk-Machine'
  ]);
}

function segmentosProibidos() {
  return listaEnv('SENA_COFRE_SEGMENTOS_PROIBIDOS', [
    '.claude', '.git', '.obsidian', 'mnt', 'skills', 'Skills',
    'credenciais', 'Credenciais', 'secrets', 'Secrets'
  ]);
}

function databaseUrl() {
  return env('SENA_HIBRIDO_DATABASE_URL');
}

function financeiroDatabaseUrl() {
  return env('SENA_FINANCEIRO_DATABASE_URL');
}

function conexoesDedicadasOk() {
  return Boolean(databaseUrl() && financeiroDatabaseUrl());
}

function automacaoAtiva() {
  return ativo() && env('SENA_HIBRIDO_AUTOMACAO_ATIVA') === '1';
}

function fuso() {
  return env('SENA_HIBRIDO_FUSO', 'America/Fortaleza');
}

function mesReferencia(agora) {
  const forcado = env('SENA_HIBRIDO_MES_REF');
  if (/^\d{4}-\d{2}$/.test(forcado)) return forcado;
  const d = agora ? new Date(agora) : new Date();
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso(),
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(d);
  const ano = (partes.find(function (p) { return p.type === 'year'; }) || {}).value;
  const mes = (partes.find(function (p) { return p.type === 'month'; }) || {}).value;
  return ano + '-' + mes;
}

function usarMemoria() {
  return env('SENA_HIBRIDO_PERMITIR_MEMORIA') === '1' && env('SENA_HIBRIDO_STORE') === 'memoria';
}

function chaveOk(given, expected) {
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function bearer(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  return m ? m[1].trim() : '';
}

function chaves() {
  return {
    read: env('SENA_HIBRIDO_READ_KEY'),
    write: env('SENA_HIBRIDO_WRITE_KEY'),
    financeiro: env('SENA_FINANCEIRO_READ_KEY'),
    conferencia: env('SENA_CONFERENCIA_KEY'),
    webhook: env('SENA_DRIVE_WEBHOOK_TOKEN'),
    admin: env('SENA_HIBRIDO_ADMIN_KEY'),
    cron: env('CRON_SECRET') || env('SENA_HIBRIDO_CRON_SECRET')
  };
}

function webhookUrl() {
  return env('SENA_DRIVE_WEBHOOK_URL');
}

function canalTtlMs() {
  // Hobby da Vercel só agenda cron uma vez por dia. TTL de 6 dias deixa folga
  // para a renovação diária antes do teto de 7 dias do Drive.
  const n = Number(env('SENA_DRIVE_CANAL_TTL_MS', String(6 * 24 * 3600 * 1000)));
  if (!Number.isFinite(n) || n < 60000) return 6 * 24 * 3600 * 1000;
  return Math.min(n, 7 * 24 * 3600 * 1000);
}

function lockTtlMs() {
  const n = Number(env('SENA_HIBRIDO_LOCK_MS', '55000'));
  if (!Number.isFinite(n) || n < 1000) return 55000;
  return Math.min(n, 300000);
}

function orcamentoMs() {
  const n = Number(env('SENA_HIBRIDO_ORCAMENTO_MS', '45000'));
  if (!Number.isFinite(n) || n < 200) return 45000;
  return Math.min(n, 55000);
}

function loteArquivos() {
  const n = Number(env('SENA_HIBRIDO_LOTE_ARQUIVOS', '12'));
  if (!Number.isFinite(n) || n < 1) return 12;
  return Math.min(Math.floor(n), 40);
}

function loteFinanceiro() {
  const n = Number(env('SENA_HIBRIDO_LOTE_FINANCEIRO', '80'));
  if (!Number.isFinite(n) || n < 1) return 80;
  return Math.min(Math.floor(n), 200);
}

function paralelo() {
  const n = Number(env('SENA_HIBRIDO_PARALELO', '4'));
  if (!Number.isFinite(n) || n < 1) return 4;
  return Math.min(Math.floor(n), 8);
}

function passosMax() {
  const n = Number(env('SENA_HIBRIDO_PASSOS_MAX', '0'));
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.floor(n);
}

module.exports = {
  RAIZ_PADRAO,
  PASTA_DRIVE_RAIZ_CONTA,
  ativo,
  env,
  raizCofreId,
  financeiroPrefixo,
  financeiroArquivoRegex,
  clientesPrefixo,
  tarefasPrefixos,
  tarefasNomes,
  marcasIgnoradas,
  segmentosProibidos,
  databaseUrl,
  financeiroDatabaseUrl,
  conexoesDedicadasOk,
  automacaoAtiva,
  fuso,
  mesReferencia,
  usarMemoria,
  chaveOk,
  bearer,
  chaves,
  webhookUrl,
  canalTtlMs,
  lockTtlMs,
  orcamentoMs,
  loteArquivos,
  loteFinanceiro,
  paralelo,
  passosMax
};
