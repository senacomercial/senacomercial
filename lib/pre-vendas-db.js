// Persistência aditiva da ponte Pré-vendas no Neon Postgres.
// Tabelas prefixadas com pv_ para não colidir com jarvis_*.
// CREATE TABLE IF NOT EXISTS. Nunca DROP, nunca DELETE de conversas.

const { BOTS_INICIAIS } = require('./pre-vendas-bots');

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

function asBool(v) {
  return v === true || v === 't' || v === 'true' || v === 1;
}

function mapBot(r) {
  if (!r) return null;
  return {
    id: r.id,
    nome: r.nome,
    curto: r.curto,
    iniciais: r.iniciais,
    cor: r.cor,
    instancia: r.instancia,
    suspenso: asBool(r.suspenso),
    canal: r.canal,
    nota: r.nota || '',
    estado_conexao: r.estado_conexao || 'desconhecido',
    criado_em: Number(r.criado_em) || 0
  };
}

function mapConversa(r) {
  if (!r) return null;
  return {
    id: r.id,
    bot_id: r.bot_id,
    jid: r.jid,
    lid: r.lid || '',
    telefone: r.telefone || '',
    nome: r.nome || '',
    empresa: r.empresa || '',
    controle: r.controle || 'ia',
    versao: Number(r.versao) || 1,
    assumido_em: r.assumido_em == null ? null : Number(r.assumido_em),
    envio_ia_chave: r.envio_ia_chave || null,
    envio_ia_ate: r.envio_ia_ate == null ? null : Number(r.envio_ia_ate),
    agendado: asBool(r.agendado),
    interessado: asBool(r.interessado),
    pediu_humano: asBool(r.pediu_humano),
    nao_lidas: Number(r.nao_lidas) || 0,
    ultima_msg: r.ultima_msg || '',
    ultima_hora: r.ultima_hora || '',
    criado_em: Number(r.criado_em) || 0,
    atualizado_em: Number(r.atualizado_em) || 0
  };
}

function mapMsg(r) {
  if (!r) return null;
  return {
    seq: Number(r.seq) || 0,
    bot_id: r.bot_id,
    conversa_id: r.conversa_id,
    id_externo: r.id_externo || '',
    de: r.de_quem,
    texto: r.texto || '',
    ts: Number(r.ts) || 0,
    status: r.status || '',
    origem: r.origem || ''
  };
}

async function criarTabelas() {
  const sql = getSql();
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_bots (',
    '  id TEXT PRIMARY KEY,',
    '  nome TEXT NOT NULL,',
    '  curto TEXT NOT NULL,',
    '  iniciais TEXT NOT NULL,',
    '  cor TEXT NOT NULL,',
    '  instancia TEXT NOT NULL UNIQUE,',
    '  suspenso BOOLEAN NOT NULL DEFAULT FALSE,',
    '  canal TEXT NOT NULL,',
    '  nota TEXT,',
    '  estado_conexao TEXT NOT NULL DEFAULT \'desconhecido\',',
    '  criado_em BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_conversas (',
    '  bot_id TEXT NOT NULL,',
    '  id TEXT NOT NULL,',
    '  jid TEXT NOT NULL,',
    '  lid TEXT,',
    '  telefone TEXT,',
    '  nome TEXT,',
    '  empresa TEXT,',
    '  controle TEXT NOT NULL DEFAULT \'ia\',',
    '  versao INTEGER NOT NULL DEFAULT 1,',
    '  assumido_em BIGINT,',
    '  envio_ia_chave TEXT,',
    '  envio_ia_ate BIGINT,',
    '  agendado BOOLEAN NOT NULL DEFAULT FALSE,',
    '  interessado BOOLEAN NOT NULL DEFAULT FALSE,',
    '  pediu_humano BOOLEAN NOT NULL DEFAULT FALSE,',
    '  nao_lidas INTEGER NOT NULL DEFAULT 0,',
    '  ultima_msg TEXT,',
    '  ultima_hora TEXT,',
    '  criado_em BIGINT NOT NULL,',
    '  atualizado_em BIGINT NOT NULL,',
    '  PRIMARY KEY (bot_id, id)',
    ')'
  ].join('\n'));
  await ddl(sql, 'CREATE UNIQUE INDEX IF NOT EXISTS pv_conversas_bot_jid_idx ON pv_conversas (bot_id, jid)');
  await ddl(sql, 'ALTER TABLE pv_conversas ADD COLUMN IF NOT EXISTS lid TEXT');
  await ddl(sql, 'ALTER TABLE pv_conversas ADD COLUMN IF NOT EXISTS envio_ia_chave TEXT');
  await ddl(sql, 'ALTER TABLE pv_conversas ADD COLUMN IF NOT EXISTS envio_ia_ate BIGINT');
  await ddl(sql, 'CREATE INDEX IF NOT EXISTS pv_conversas_bot_lid_idx ON pv_conversas (bot_id, lid)');
  await ddl(sql, 'CREATE INDEX IF NOT EXISTS pv_conversas_bot_tel_idx ON pv_conversas (bot_id, telefone)');
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_identidades (',
    '  bot_id TEXT NOT NULL,',
    '  lid TEXT NOT NULL,',
    '  telefone TEXT NOT NULL,',
    '  atualizado_em BIGINT NOT NULL,',
    '  PRIMARY KEY (bot_id, lid)',
    ')'
  ].join('\n'));
  await ddl(sql, 'CREATE UNIQUE INDEX IF NOT EXISTS pv_identidades_bot_tel_idx ON pv_identidades (bot_id, telefone)');
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_mensagens (',
    '  seq BIGSERIAL PRIMARY KEY,',
    '  bot_id TEXT NOT NULL,',
    '  conversa_id TEXT NOT NULL,',
    '  id_externo TEXT,',
    '  de_quem TEXT NOT NULL,',
    '  texto TEXT NOT NULL,',
    '  ts BIGINT NOT NULL,',
    '  status TEXT,',
    '  origem TEXT',
    ')'
  ].join('\n'));
  await ddl(sql, 'CREATE UNIQUE INDEX IF NOT EXISTS pv_mensagens_bot_ext_idx ON pv_mensagens (bot_id, id_externo) WHERE id_externo IS NOT NULL AND id_externo <> \'\'');
  await ddl(sql, 'CREATE INDEX IF NOT EXISTS pv_mensagens_conv_idx ON pv_mensagens (bot_id, conversa_id, ts)');
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_alertas (',
    '  seq BIGSERIAL PRIMARY KEY,',
    '  bot_id TEXT NOT NULL,',
    '  tipo TEXT NOT NULL,',
    '  titulo TEXT NOT NULL,',
    '  detalhe TEXT,',
    '  ts BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_envios (',
    '  chave TEXT PRIMARY KEY,',
    '  bot_id TEXT NOT NULL,',
    '  conversa_id TEXT NOT NULL,',
    '  dados JSONB NOT NULL,',
    '  criado_em BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_conexoes (',
    '  bot_id TEXT PRIMARY KEY,',
    '  estado TEXT,',
    '  qr_base64 TEXT,',
    '  qr_code TEXT,',
    '  atualizado_em BIGINT NOT NULL',
    ')'
  ].join('\n'));
  await ddl(sql, [
    'CREATE TABLE IF NOT EXISTS pv_config (',
    '  id SMALLINT PRIMARY KEY,',
    '  desligada BOOLEAN NOT NULL DEFAULT FALSE,',
    '  atualizado_em BIGINT NOT NULL',
    ')'
  ].join('\n'));

  const agora = Date.now();
  for (const b of BOTS_INICIAIS) {
    await sql`
      INSERT INTO pv_bots (id, nome, curto, iniciais, cor, instancia, suspenso, canal, nota, estado_conexao, criado_em)
      VALUES (${b.id}, ${b.nome}, ${b.curto}, ${b.iniciais}, ${b.cor}, ${b.instancia}, ${b.suspenso}, ${b.canal}, ${b.nota}, ${'desconhecido'}, ${agora})
      ON CONFLICT (id) DO NOTHING
    `;
  }
  await sql`
    INSERT INTO pv_config (id, desligada, atualizado_em)
    VALUES (1, FALSE, ${agora})
    ON CONFLICT (id) DO NOTHING
  `;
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

async function listarBots() {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_bots ORDER BY criado_em ASC, id ASC`;
  return (rows || []).map(mapBot);
}

async function obterBot(id) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_bots WHERE id = ${id}`;
  return rows && rows[0] ? mapBot(rows[0]) : null;
}

async function obterBotPorInstancia(instancia) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_bots WHERE instancia = ${instancia} OR id = ${instancia}`;
  return rows && rows[0] ? mapBot(rows[0]) : null;
}

async function criarBot(bot) {
  await ensureSchema();
  const sql = getSql();
  const agora = Date.now();
  await sql`
    INSERT INTO pv_bots (id, nome, curto, iniciais, cor, instancia, suspenso, canal, nota, estado_conexao, criado_em)
    VALUES (${bot.id}, ${bot.nome}, ${bot.curto}, ${bot.iniciais}, ${bot.cor}, ${bot.instancia}, ${Boolean(bot.suspenso)}, ${bot.canal || 'evolution'}, ${bot.nota || ''}, ${'desconhecido'}, ${agora})
    ON CONFLICT (id) DO NOTHING
  `;
  return obterBot(bot.id);
}

async function atualizarEstadoBot(botId, estadoConexao) {
  await ensureSchema();
  const sql = getSql();
  await sql`UPDATE pv_bots SET estado_conexao = ${estadoConexao} WHERE id = ${botId}`;
  return obterBot(botId);
}

async function listarConversas(botId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_conversas WHERE bot_id = ${botId} ORDER BY atualizado_em DESC`;
  return (rows || []).map(mapConversa);
}

async function obterConversa(botId, conversaId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_conversas WHERE bot_id = ${botId} AND id = ${conversaId}`;
  return rows && rows[0] ? mapConversa(rows[0]) : null;
}

async function obterConversaPorJid(botId, jid) {
  await ensureSchema();
  const sql = getSql();
  const chave = String(jid || '');
  const tel = chave.replace(/@s\.whatsapp\.net$/i, '').replace(/@c\.us$/i, '');
  const rows = await sql`
    SELECT * FROM pv_conversas
    WHERE bot_id = ${botId} AND (jid = ${chave} OR telefone = ${chave} OR id = ${chave} OR lid = ${chave} OR telefone = ${tel} OR id = ${tel})
    ORDER BY CASE WHEN telefone IS NOT NULL AND telefone <> '' THEN 0 ELSE 1 END
    LIMIT 1
  `;
  return rows && rows[0] ? mapConversa(rows[0]) : null;
}

async function obterConversaPorIdentidade(botId, ident) {
  ident = ident || {};
  if (ident.telefone) {
    const porTel = await obterConversaPorJid(botId, ident.telefone);
    if (porTel) return porTel;
  }
  if (ident.jid) {
    const porJid = await obterConversaPorJid(botId, ident.jid);
    if (porJid) return porJid;
  }
  if (ident.lid) {
    const porLid = await obterConversaPorJid(botId, ident.lid);
    if (porLid) return porLid;
  }
  return null;
}

async function existeLidNaoResolvido(botId) {
  return existeLidHumanoNaoResolvido(botId);
}

async function existeLidHumanoNaoResolvido(botId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT id FROM pv_conversas
    WHERE bot_id = ${botId} AND controle = 'humano'
      AND (telefone IS NULL OR telefone = '')
      AND ((lid IS NOT NULL AND lid <> '') OR jid LIKE '%@lid')
    LIMIT 1
  `;
  return Boolean(rows && rows[0]);
}

async function existeTelefoneHumanoSemLid(botId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT id FROM pv_conversas
    WHERE bot_id = ${botId} AND controle = 'humano'
      AND telefone IS NOT NULL AND telefone <> ''
      AND (lid IS NULL OR lid = '')
    LIMIT 1
  `;
  return Boolean(rows && rows[0]);
}

async function salvarMapeamento(botId, lid, telefone) {
  await ensureSchema();
  if (!lid || !telefone) return null;
  const sql = getSql();
  const agora = Date.now();
  await sql`
    INSERT INTO pv_identidades (bot_id, lid, telefone, atualizado_em)
    VALUES (${botId}, ${lid}, ${telefone}, ${agora})
    ON CONFLICT (bot_id, lid) DO UPDATE SET telefone = EXCLUDED.telefone, atualizado_em = EXCLUDED.atualizado_em
  `;
  return { bot_id: botId, lid: lid, telefone: telefone, atualizado_em: agora };
}

async function lerMapeamentoPorLid(botId, lid) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_identidades WHERE bot_id = ${botId} AND lid = ${lid}`;
  return rows && rows[0] ? { bot_id: rows[0].bot_id, lid: rows[0].lid, telefone: rows[0].telefone, atualizado_em: Number(rows[0].atualizado_em) } : null;
}

async function lerMapeamentoPorTelefone(botId, telefone) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_identidades WHERE bot_id = ${botId} AND telefone = ${telefone}`;
  return rows && rows[0] ? { bot_id: rows[0].bot_id, lid: rows[0].lid, telefone: rows[0].telefone, atualizado_em: Number(rows[0].atualizado_em) } : null;
}

async function definirControle(botId, conversaId, controle, agora) {
  await ensureSchema();
  const sql = getSql();
  const humano = controle === 'humano';
  await sql`
    UPDATE pv_conversas
    SET controle = ${humano ? 'humano' : 'ia'},
        assumido_em = ${humano ? (agora || Date.now()) : null},
        versao = versao + 1,
        atualizado_em = ${agora || Date.now()}
    WHERE bot_id = ${botId} AND id = ${conversaId}
  `;
  return obterConversa(botId, conversaId);
}

async function listarPendenciasIdentidade(botId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT * FROM pv_conversas
    WHERE bot_id = ${botId} AND (
      ((lid IS NOT NULL AND lid <> '') OR jid LIKE '%@lid') AND (telefone IS NULL OR telefone = '')
      OR (telefone IS NOT NULL AND telefone <> '' AND (lid IS NULL OR lid = ''))
    )
  `;
  return (rows || []).map(mapConversa);
}

async function upsertConversa(dados) {
  await ensureSchema();
  const existente = await obterConversaPorIdentidade(dados.bot_id, {
    jid: dados.jid,
    telefone: dados.telefone,
    lid: dados.lid
  });
  const sql = getSql();
  const agora = dados.atualizado_em || Date.now();
  if (existente) {
    await sql`
      UPDATE pv_conversas SET
        nome = COALESCE(${dados.nome || null}, nome),
        empresa = COALESCE(${dados.empresa || null}, empresa),
        telefone = COALESCE(${dados.telefone || null}, telefone),
        lid = COALESCE(${dados.lid || null}, lid),
        jid = COALESCE(${dados.telefone ? dados.jid : null}, jid),
        ultima_msg = COALESCE(${dados.ultima_msg == null ? null : dados.ultima_msg}, ultima_msg),
        ultima_hora = COALESCE(${dados.ultima_hora == null ? null : dados.ultima_hora}, ultima_hora),
        nao_lidas = COALESCE(${typeof dados.nao_lidas === 'number' ? dados.nao_lidas : null}, nao_lidas),
        agendado = COALESCE(${dados.agendado == null ? null : Boolean(dados.agendado)}, agendado),
        interessado = COALESCE(${dados.interessado == null ? null : Boolean(dados.interessado)}, interessado),
        pediu_humano = COALESCE(${dados.pediu_humano == null ? null : Boolean(dados.pediu_humano)}, pediu_humano),
        atualizado_em = ${agora}
      WHERE bot_id = ${dados.bot_id} AND id = ${existente.id}
    `;
    return obterConversa(dados.bot_id, existente.id);
  }
  const id = dados.id || dados.telefone || dados.lid || dados.jid;
  await sql`
    INSERT INTO pv_conversas (
      bot_id, id, jid, lid, telefone, nome, empresa, controle, versao, assumido_em,
      agendado, interessado, pediu_humano, nao_lidas, ultima_msg, ultima_hora, criado_em, atualizado_em
    ) VALUES (
      ${dados.bot_id}, ${id}, ${dados.jid}, ${dados.lid || ''}, ${dados.telefone || ''}, ${dados.nome || dados.telefone || id}, ${dados.empresa || ''},
      ${dados.controle === 'humano' ? 'humano' : 'ia'}, ${1}, ${dados.controle === 'humano' ? (dados.assumido_em || agora) : null},
      ${Boolean(dados.agendado)}, ${Boolean(dados.interessado)}, ${Boolean(dados.pediu_humano)},
      ${dados.nao_lidas || 0}, ${dados.ultima_msg || ''}, ${dados.ultima_hora || ''},
      ${dados.criado_em || agora}, ${agora}
    )
    ON CONFLICT (bot_id, id) DO NOTHING
  `;
  return obterConversa(dados.bot_id, id);
}

async function inserirMensagem(msg) {
  await ensureSchema();
  const sql = getSql();
  if (msg.id_externo) {
    const existentes = await sql`
      SELECT * FROM pv_mensagens WHERE bot_id = ${msg.bot_id} AND id_externo = ${msg.id_externo} LIMIT 1
    `;
    if (existentes && existentes[0]) {
      return { inserida: false, duplicada: true, mensagem: mapMsg(existentes[0]) };
    }
  }
  try {
    const rows = await sql`
      INSERT INTO pv_mensagens (bot_id, conversa_id, id_externo, de_quem, texto, ts, status, origem)
      VALUES (${msg.bot_id}, ${msg.conversa_id}, ${msg.id_externo || null}, ${msg.de}, ${msg.texto}, ${msg.ts}, ${msg.status || 'recebida'}, ${msg.origem || ''})
      RETURNING *
    `;
    return { inserida: true, duplicada: false, mensagem: mapMsg(rows[0]) };
  } catch (e) {
    if (codigoErro(e) === '23505' || /duplicate/i.test(String(e.message || ''))) {
      const existentes = await sql`
        SELECT * FROM pv_mensagens WHERE bot_id = ${msg.bot_id} AND id_externo = ${msg.id_externo} LIMIT 1
      `;
      return { inserida: false, duplicada: true, mensagem: existentes && existentes[0] ? mapMsg(existentes[0]) : null };
    }
    throw e;
  }
}

async function listarMensagens(botId, conversaId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT * FROM pv_mensagens
    WHERE bot_id = ${botId} AND conversa_id = ${conversaId}
    ORDER BY ts ASC, seq ASC
  `;
  return (rows || []).map(mapMsg);
}

async function atualizarStatusMensagem(botId, idExterno, status) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    UPDATE pv_mensagens SET status = ${status}
    WHERE bot_id = ${botId} AND id_externo = ${idExterno}
    RETURNING *
  `;
  return rows && rows[0] ? mapMsg(rows[0]) : null;
}

async function reservarEnvioIa(botId, conversaId, chave, ate) {
  await ensureSchema();
  const sql = getSql();
  const agora = Date.now();
  const rows = await sql`
    UPDATE pv_conversas
    SET envio_ia_chave = ${chave}, envio_ia_ate = ${ate}, atualizado_em = ${agora}
    WHERE bot_id = ${botId} AND id = ${conversaId} AND controle = 'ia'
      AND (envio_ia_ate IS NULL OR envio_ia_ate < ${agora} OR envio_ia_chave = ${chave})
    RETURNING *
  `;
  if (rows && rows[0]) return { ok: true, conversa: mapConversa(rows[0]) };
  const atual = await obterConversa(botId, conversaId);
  if (!atual) return { ok: false, motivo: 'inexistente' };
  if (atual.controle !== 'ia') return { ok: false, motivo: 'humano', conversa: atual };
  return { ok: false, motivo: 'envio_em_andamento', conversa: atual };
}

async function concluirEnvioIa(botId, conversaId, chave) {
  await ensureSchema();
  if (!chave) return obterConversa(botId, conversaId);
  const sql = getSql();
  await sql`
    UPDATE pv_conversas
    SET envio_ia_chave = NULL, envio_ia_ate = NULL
    WHERE bot_id = ${botId} AND id = ${conversaId} AND envio_ia_chave = ${chave}
  `;
  return obterConversa(botId, conversaId);
}

async function assumirConversa(botId, conversaId, agora) {
  await ensureSchema();
  const sql = getSql();
  const atual = await obterConversa(botId, conversaId);
  if (!atual) return { ok: false, motivo: 'inexistente' };
  if (atual.controle === 'humano') return { ok: true, ja: true, conversa: atual };
  const rows = await sql`
    UPDATE pv_conversas
    SET controle = 'humano', versao = versao + 1, assumido_em = ${agora}, atualizado_em = ${agora}
    WHERE bot_id = ${botId} AND id = ${conversaId} AND controle = 'ia'
      AND (envio_ia_ate IS NULL OR envio_ia_ate < ${agora})
    RETURNING *
  `;
  if (rows && rows[0]) return { ok: true, ja: false, conversa: mapConversa(rows[0]) };
  const deNovo = await obterConversa(botId, conversaId);
  if (deNovo && deNovo.controle === 'humano') return { ok: true, ja: true, conversa: deNovo };
  return { ok: false, motivo: 'envio_em_andamento', conversa: deNovo };
}

async function devolverConversa(botId, conversaId, agora) {
  await ensureSchema();
  const sql = getSql();
  const atual = await obterConversa(botId, conversaId);
  if (!atual) return { ok: false, motivo: 'inexistente' };
  if (atual.controle === 'ia') return { ok: true, ja: true, conversa: atual };
  const rows = await sql`
    UPDATE pv_conversas
    SET controle = 'ia', versao = versao + 1, assumido_em = NULL, atualizado_em = ${agora}
    WHERE bot_id = ${botId} AND id = ${conversaId} AND controle = 'humano'
    RETURNING *
  `;
  if (rows && rows[0]) return { ok: true, ja: false, conversa: mapConversa(rows[0]) };
  const deNovo = await obterConversa(botId, conversaId);
  return { ok: true, ja: true, conversa: deNovo };
}

async function marcarNaoLidas(botId, conversaId, n) {
  await ensureSchema();
  const sql = getSql();
  await sql`UPDATE pv_conversas SET nao_lidas = ${n} WHERE bot_id = ${botId} AND id = ${conversaId}`;
}

async function buscarIdempotencia(chave) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT dados FROM pv_envios WHERE chave = ${chave}`;
  if (!rows || !rows[0]) return null;
  const d = rows[0].dados;
  return typeof d === 'string' ? JSON.parse(d) : d;
}

async function gravarIdempotencia(chave, registro) {
  await ensureSchema();
  const sql = getSql();
  const agora = Date.now();
  try {
    await sql`
      INSERT INTO pv_envios (chave, bot_id, conversa_id, dados, criado_em)
      VALUES (${chave}, ${registro.bot_id}, ${registro.conversa_id || ''}, ${JSON.stringify(registro)}::jsonb, ${agora})
    `;
    return { gravou: true, registro: registro };
  } catch (e) {
    if (codigoErro(e) === '23505' || /duplicate/i.test(String(e.message || ''))) {
      const existente = await buscarIdempotencia(chave);
      return { gravou: false, registro: existente };
    }
    throw e;
  }
}

async function atualizarIdempotencia(chave, registro) {
  await ensureSchema();
  const sql = getSql();
  await sql`
    UPDATE pv_envios SET dados = ${JSON.stringify(registro)}::jsonb WHERE chave = ${chave}
  `;
  return registro;
}

async function reivindicarIdempotencia(chave, estadoEsperado, registro) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    UPDATE pv_envios
    SET dados = ${JSON.stringify(registro)}::jsonb
    WHERE chave = ${chave} AND dados->>'estado' = ${estadoEsperado}
    RETURNING dados
  `;
  if (rows && rows[0]) {
    const d = rows[0].dados;
    return { ok: true, registro: typeof d === 'string' ? JSON.parse(d) : d };
  }
  return { ok: false, registro: await buscarIdempotencia(chave) };
}

async function inserirAlerta(alerta) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    INSERT INTO pv_alertas (bot_id, tipo, titulo, detalhe, ts)
    VALUES (${alerta.bot_id}, ${alerta.tipo}, ${alerta.titulo}, ${alerta.detalhe || ''}, ${alerta.ts})
    RETURNING *
  `;
  const r = rows[0];
  return { seq: Number(r.seq), bot_id: r.bot_id, tipo: r.tipo, titulo: r.titulo, detalhe: r.detalhe, ts: Number(r.ts) };
}

async function listarAlertas(botId, limite) {
  await ensureSchema();
  const sql = getSql();
  const lim = limite || 20;
  const rows = await sql`
    SELECT * FROM pv_alertas WHERE bot_id = ${botId} ORDER BY ts DESC, seq DESC LIMIT ${lim}
  `;
  return (rows || []).map(function (r) {
    return { seq: Number(r.seq), bot_id: r.bot_id, tipo: r.tipo, titulo: r.titulo, detalhe: r.detalhe, ts: Number(r.ts) };
  });
}

async function salvarConexao(botId, dados) {
  await ensureSchema();
  const sql = getSql();
  const agora = Date.now();
  await sql`
    INSERT INTO pv_conexoes (bot_id, estado, qr_base64, qr_code, atualizado_em)
    VALUES (${botId}, ${dados.estado || null}, ${dados.qr_base64 || null}, ${dados.qr_code || null}, ${agora})
    ON CONFLICT (bot_id) DO UPDATE SET
      estado = COALESCE(EXCLUDED.estado, pv_conexoes.estado),
      qr_base64 = COALESCE(EXCLUDED.qr_base64, pv_conexoes.qr_base64),
      qr_code = COALESCE(EXCLUDED.qr_code, pv_conexoes.qr_code),
      atualizado_em = EXCLUDED.atualizado_em
  `;
  if (dados.estado) await atualizarEstadoBot(botId, dados.estado);
  return lerConexao(botId);
}

async function lerConexao(botId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_conexoes WHERE bot_id = ${botId}`;
  if (!rows || !rows[0]) return null;
  const r = rows[0];
  return {
    bot_id: r.bot_id,
    estado: r.estado,
    qr_base64: r.qr_base64,
    qr_code: r.qr_code,
    atualizado_em: Number(r.atualizado_em)
  };
}

async function lerConfig() {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT desligada FROM pv_config WHERE id = 1`;
  return { desligada: rows && rows[0] ? asBool(rows[0].desligada) : false };
}

async function salvarConfig(parcial) {
  await ensureSchema();
  const sql = getSql();
  const atual = await lerConfig();
  const desligada = parcial.desligada == null ? atual.desligada : Boolean(parcial.desligada);
  const agora = Date.now();
  await sql`
    INSERT INTO pv_config (id, desligada, atualizado_em)
    VALUES (1, ${desligada}, ${agora})
    ON CONFLICT (id) DO UPDATE SET desligada = EXCLUDED.desligada, atualizado_em = EXCLUDED.atualizado_em
  `;
  return { desligada: desligada };
}

async function listarMensagensBot(botId) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT * FROM pv_mensagens WHERE bot_id = ${botId} ORDER BY ts ASC, seq ASC`;
  return (rows || []).map(mapMsg);
}

function resetPreVendasDbForTests() {
  sqlFn = null;
  sqlUrl = '';
  schemaPronto = null;
}

module.exports = {
  armazenamentoConfigurado,
  ensureSchema,
  listarBots,
  obterBot,
  obterBotPorInstancia,
  criarBot,
  atualizarEstadoBot,
  listarConversas,
  obterConversa,
  obterConversaPorJid,
  obterConversaPorIdentidade,
  existeLidNaoResolvido,
  existeLidHumanoNaoResolvido,
  existeTelefoneHumanoSemLid,
  salvarMapeamento,
  lerMapeamentoPorLid,
  lerMapeamentoPorTelefone,
  definirControle,
  listarPendenciasIdentidade,
  upsertConversa,
  inserirMensagem,
  listarMensagens,
  atualizarStatusMensagem,
  reservarEnvioIa,
  concluirEnvioIa,
  assumirConversa,
  devolverConversa,
  marcarNaoLidas,
  buscarIdempotencia,
  gravarIdempotencia,
  atualizarIdempotencia,
  reivindicarIdempotencia,
  inserirAlerta,
  listarAlertas,
  salvarConexao,
  lerConexao,
  lerConfig,
  salvarConfig,
  listarMensagensBot,
  resetPreVendasDbForTests
};
