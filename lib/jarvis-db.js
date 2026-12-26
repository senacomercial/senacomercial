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

let schemaTempoRealPronto = null;

async function criarTabelasTempoReal() {
  const sql = getSql();
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS jarvis_eventos (',
    '  seq BIGINT PRIMARY KEY,',
    '  evento_id TEXT NOT NULL UNIQUE,',
    '  bot_id TEXT NOT NULL,',
    '  tipo TEXT NOT NULL,',
    '  dados JSONB NOT NULL,',
    '  ts BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, 'CREATE INDEX IF NOT EXISTS jarvis_eventos_ts_idx ON jarvis_eventos (ts ASC)');
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS jarvis_bot_estado (',
    '  bot_id TEXT PRIMARY KEY,',
    '  dados JSONB NOT NULL,',
    '  atualizado_em BIGINT NOT NULL,',
    '  seq BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS jarvis_evento_seq (',
    '  id SMALLINT PRIMARY KEY,',
    '  valor BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await sql`
    INSERT INTO jarvis_evento_seq (id, valor)
    VALUES (1, 0)
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    UPDATE jarvis_evento_seq
    SET valor = GREATEST(valor, COALESCE((SELECT MAX(seq) FROM jarvis_eventos), 0))
    WHERE id = 1
  `;
  try {
    await sql.query('ALTER TABLE jarvis_eventos ALTER COLUMN seq DROP DEFAULT');
  } catch (e) {
    // Tabela antiga com BIGSERIAL: o INSERT novo informa seq explicitamente.
  }
}

async function ensureSchemaTempoReal() {
  if (!schemaTempoRealPronto) {
    schemaTempoRealPronto = criarTabelasTempoReal().catch(function (e) {
      schemaTempoRealPronto = null;
      throw e;
    });
  }
  return schemaTempoRealPronto;
}

function eventoPublico(row) {
  if (!row) return null;
  return {
    seq: Number(row.seq),
    evento_id: String(row.evento_id || ''),
    bot_id: String(row.bot_id || ''),
    tipo: String(row.tipo || ''),
    dados: asObject(row.dados) || {},
    ts: Number(row.ts)
  };
}

async function buscarEventoPorId(eventoId) {
  await ensureSchemaTempoReal();
  const sql = getSql();
  const rows = await sql`
    SELECT seq, evento_id, bot_id, tipo, dados, ts
    FROM jarvis_eventos
    WHERE evento_id = ${eventoId}
    LIMIT 1
  `;
  return rows && rows.length ? eventoPublico(rows[0]) : null;
}

async function inserirEvento(item) {
  await ensureSchemaTempoReal();
  const ja = await buscarEventoPorId(item.evento_id);
  if (ja) return { evento: ja, duplicado: true };
  const sql = getSql();
  const json = JSON.stringify(item.dados || {});
  // Seq atribuído no UPDATE da linha única: o lock fica até o commit.
  // Assim a ordem de seq coincide com a ordem de visibilidade. BIGSERIAL
  // numerava no INSERT e outra transação podia confirmar um seq maior antes.
  const rows = await sql`
    WITH proximo AS (
      UPDATE jarvis_evento_seq
      SET valor = valor + 1
      WHERE id = 1
      RETURNING valor
    )
    INSERT INTO jarvis_eventos (seq, evento_id, bot_id, tipo, dados, ts)
    SELECT proximo.valor, ${item.evento_id}, ${item.bot_id}, ${item.tipo}, ${json}::jsonb, ${item.ts}
    FROM proximo
    ON CONFLICT (evento_id) DO NOTHING
    RETURNING seq, evento_id, bot_id, tipo, dados, ts
  `;
  if (rows && rows.length) return { evento: eventoPublico(rows[0]), duplicado: false };
  const existente = await buscarEventoPorId(item.evento_id);
  return { evento: existente, duplicado: true };
}

async function salvarEstadoBot(botId, dados, atualizadoEm, seq) {
  await ensureSchemaTempoReal();
  const sql = getSql();
  const json = JSON.stringify(dados || {});
  await sql`
    INSERT INTO jarvis_bot_estado (bot_id, dados, atualizado_em, seq)
    VALUES (${botId}, ${json}::jsonb, ${atualizadoEm}, ${seq})
    ON CONFLICT (bot_id) DO UPDATE
    SET dados = EXCLUDED.dados, atualizado_em = EXCLUDED.atualizado_em, seq = EXCLUDED.seq
    WHERE jarvis_bot_estado.seq < EXCLUDED.seq
  `;
}

async function listarEventosDesde(desde, limite) {
  await ensureSchemaTempoReal();
  const sql = getSql();
  const corte = Number(desde) || 0;
  const teto = Math.min(Math.max(Number(limite) || 50, 1), 100);
  const rows = await sql`
    SELECT seq, evento_id, bot_id, tipo, dados, ts
    FROM jarvis_eventos
    WHERE seq > ${corte}
    ORDER BY seq ASC
    LIMIT ${teto}
  `;
  const eventos = [];
  for (const row of rows || []) {
    const item = eventoPublico(row);
    if (item) eventos.push(item);
  }
  return eventos;
}

async function marcaEventos() {
  await ensureSchemaTempoReal();
  const sql = getSql();
  const rows = await sql`SELECT valor FROM jarvis_evento_seq WHERE id = 1`;
  if (!rows || !rows.length) return 0;
  return Number(rows[0].valor) || 0;
}

async function ultimoSeqEventos() {
  return marcaEventos();
}

async function menorSeqEventos() {
  await ensureSchemaTempoReal();
  const sql = getSql();
  const rows = await sql`SELECT COALESCE(MIN(seq), 0) AS menor FROM jarvis_eventos`;
  if (!rows || !rows.length) return 0;
  return Number(rows[0].menor) || 0;
}

async function listarEstadosBots() {
  await ensureSchemaTempoReal();
  const sql = getSql();
  const rows = await sql`
    SELECT bot_id, dados, atualizado_em, seq
    FROM jarvis_bot_estado
    ORDER BY bot_id ASC
  `;
  const bots = {};
  for (const row of rows || []) {
    bots[String(row.bot_id)] = {
      bot_id: String(row.bot_id),
      dados: asObject(row.dados) || {},
      atualizado_em: Number(row.atualizado_em),
      seq: Number(row.seq)
    };
  }
  return bots;
}

async function limparEventosAntigos(corteTs) {
  await ensureSchemaTempoReal();
  const sql = getSql();
  await sql`DELETE FROM jarvis_eventos WHERE ts < ${corteTs}`;
}

function resetJarvisDbForTests() {
  sqlFn = null;
  sqlUrl = '';
  schemaPronto = null;
  schemaTempoRealPronto = null;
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
  ensureSchemaTempoReal,
  inserirEvento,
  buscarEventoPorId,
  salvarEstadoBot,
  listarEventosDesde,
  marcaEventos,
  ultimoSeqEventos,
  menorSeqEventos,
  listarEstadosBots,
  limparEventosAntigos,
  resetJarvisDbForTests
};
