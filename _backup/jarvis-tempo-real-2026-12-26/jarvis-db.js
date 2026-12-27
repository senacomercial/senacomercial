// Persistencia do Jarvis SENA em Neon Postgres.
// Connection string: JARVIS_DATABASE_URL, com fallback para DATABASE_URL.
// Tabelas prefixadas com jarvis_ para nao colidir com o restante do banco.
// CREATE TABLE IF NOT EXISTS na inicializacao, com retry para corrida entre isolates.

const MAX_RESPOSTAS = 25;

let sqlFn = null;
let sqlUrl = '';
let schemaPronto = null;

function databaseUrl() {
  return String(process.env.JARVIS_DATABASE_URL || process.env.DATABASE_URL || '').trim();
}

function armazenamentoConfigurado() {
  return Boolean(databaseUrl());
}

function getSql() {
  const url = databaseUrl();
  if (!url) {
    const err = new Error('database nao configurado');
    err.code = 'NO_DATABASE';
    throw err;
  }
  if (sqlFn && sqlUrl === url) return sqlFn;
  const { neon } = require('@neondatabase/serverless');
  sqlUrl = url;
  sqlFn = neon(url);
  return sqlFn;
}

function asObject(v) {
  if (v == null) return null;
  if (typeof v === 'string') {
    try {
      const obj = JSON.parse(v);
      return obj && typeof obj === 'object' ? obj : null;
    } catch (e) {
      return null;
    }
  }
  return typeof v === 'object' ? v : null;
}

function codigoErro(e) {
  if (!e) return '';
  return String(e.code || (e.sourceError && e.sourceError.code) || '');
}

function jaExiste(e) {
  const code = codigoErro(e);
  const msg = String((e && e.message) || '');
  return code === '42P07' || code === '42710' || code === '23505' || /already exists/i.test(msg);
}

async function ddl(sql, text) {
  let ultimo = null;
  for (let i = 0; i < 3; i++) {
    try {
      await sql.query(text);
      return;
    } catch (e) {
      if (jaExiste(e)) return;
      ultimo = e;
    }
  }
  throw ultimo;
}

async function criarTabelas() {
  const sql = getSql();
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS jarvis_paineis (',
    '  aba TEXT PRIMARY KEY,',
    '  dados JSONB NOT NULL,',
    '  atualizado_em BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS jarvis_respostas (',
    '  seq BIGSERIAL PRIMARY KEY,',
    '  id TEXT NOT NULL,',
    '  ts BIGINT NOT NULL,',
    '  dados JSONB NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, 'CREATE INDEX IF NOT EXISTS jarvis_respostas_ts_seq_idx ON jarvis_respostas (ts ASC, seq ASC)');
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS jarvis_status (',
    '  id SMALLINT PRIMARY KEY,',
    '  dados JSONB NOT NULL,',
    '  atualizado_em BIGINT NOT NULL',
    ')'
  ].join('\n'));
}

async function ensureSchema() {
  if (!schemaPronto) {
    schemaPronto = criarTabelas().catch(function (e) {
      schemaPronto = null;
      throw e;
    });
  }
  return schemaPronto;
}

async function salvarResposta(item) {
  await ensureSchema();
  const sql = getSql();
  await sql`INSERT INTO jarvis_respostas (id, ts, dados) VALUES (${item.id}, ${item.ts}, ${JSON.stringify(item)}::jsonb)`;
}

async function listarRespostas(desde) {
  await ensureSchema();
  const sql = getSql();
  const corte = Number(desde) || 0;
  const rows = await sql`
    SELECT dados
    FROM jarvis_respostas
    WHERE ts > ${corte}
    ORDER BY ts ASC, seq ASC
    LIMIT ${MAX_RESPOSTAS}
  `;
  const respostas = [];
  for (const row of rows || []) {
    const item = asObject(row && row.dados);
    if (item) respostas.push(item);
  }
  return respostas;
}

async function limparRespostasAntigas(corteTs) {
  await ensureSchema();
  const sql = getSql();
  await sql`DELETE FROM jarvis_respostas WHERE ts < ${corteTs}`;
}

async function salvarStatus(obj, atualizadoEm) {
  await ensureSchema();
  const sql = getSql();
  const json = JSON.stringify(obj);
  await sql`
    INSERT INTO jarvis_status (id, dados, atualizado_em)
    VALUES (1, ${json}::jsonb, ${atualizadoEm})
    ON CONFLICT (id) DO UPDATE
    SET dados = EXCLUDED.dados, atualizado_em = EXCLUDED.atualizado_em
  `;
}

async function lerStatus() {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT dados FROM jarvis_status WHERE id = 1`;
  if (!rows || !rows.length) return null;
  return asObject(rows[0].dados);
}

async function salvarPainel(aba, registro, atualizadoEm) {
  await ensureSchema();
  const sql = getSql();
  const json = JSON.stringify(registro);
  await sql`
    INSERT INTO jarvis_paineis (aba, dados, atualizado_em)
    VALUES (${aba}, ${json}::jsonb, ${atualizadoEm})
    ON CONFLICT (aba) DO UPDATE
    SET dados = EXCLUDED.dados, atualizado_em = EXCLUDED.atualizado_em
  `;
}

async function lerPainel(aba) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT dados FROM jarvis_paineis WHERE aba = ${aba}`;
  if (!rows || !rows.length) return null;
  return asObject(rows[0].dados);
}

function resetJarvisDbForTests() {
  sqlFn = null;
  sqlUrl = '';
  schemaPronto = null;
}

module.exports = {
  MAX_RESPOSTAS,
  databaseUrl,
  armazenamentoConfigurado,
  ensureSchema,
  salvarResposta,
  listarRespostas,
  limparRespostasAntigas,
  salvarStatus,
  lerStatus,
  salvarPainel,
  lerPainel,
  resetJarvisDbForTests
};
