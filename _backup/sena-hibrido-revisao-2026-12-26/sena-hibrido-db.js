// Persistência da arquitetura híbrida em Neon.
// Tabelas novas com prefixo sena_. Não lê nem altera Client, ClientMessage, jarvis_* nem neon_auth.
// Financeiro usa SENA_FINANCEIRO_DATABASE_URL quando existir; senão a mesma URL, ainda em tabela separada.
// Nada é apagado: inativo marca o registro.

const cfg = require('./sena-hibrido-config');
const { getMemoryStore } = require('./sena-hibrido-memoria');

let sqlGeral = null;
let sqlGeralUrl = '';
let sqlFin = null;
let sqlFinUrl = '';
let schemaPronto = null;

function getSql(financeiro) {
  const url = financeiro ? cfg.financeiroDatabaseUrl() : cfg.databaseUrl();
  if (!url) {
    const err = new Error('database nao configurado');
    err.code = 'NO_DATABASE';
    throw err;
  }
  if (financeiro) {
    if (sqlFin && sqlFinUrl === url) return sqlFin;
    const { neon } = require('@neondatabase/serverless');
    sqlFinUrl = url;
    sqlFin = neon(url);
    return sqlFin;
  }
  if (sqlGeral && sqlGeralUrl === url) return sqlGeral;
  const { neon } = require('@neondatabase/serverless');
  sqlGeralUrl = url;
  sqlGeral = neon(url);
  return sqlGeral;
}

function asObject(v) {
  if (v == null) return null;
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch (e) { return null; }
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
  const sql = getSql(false);
  const fin = getSql(true);
  const comuns = [
    ['CREATE TABLE IF NOT EXISTS sena_cofre_arquivos (',
      '  file_id TEXT PRIMARY KEY,',
      '  caminho TEXT NOT NULL,',
      '  tipo TEXT NOT NULL,',
      '  nome TEXT NOT NULL,',
      '  md5 TEXT,',
      '  modified_time TEXT,',
      '  ativo BOOLEAN NOT NULL DEFAULT TRUE,',
      '  inativo_motivo TEXT,',
      '  conteudo_hash TEXT,',
      '  visto_em BIGINT NOT NULL',
      ')'].join('\n'),
    'CREATE INDEX IF NOT EXISTS sena_cofre_arquivos_caminho_idx ON sena_cofre_arquivos (caminho)',
    ['CREATE TABLE IF NOT EXISTS sena_cofre_tarefas (',
      '  id TEXT PRIMARY KEY,',
      '  file_id TEXT NOT NULL,',
      '  dados JSONB NOT NULL,',
      '  inativo BOOLEAN NOT NULL DEFAULT FALSE,',
      '  inativo_motivo TEXT,',
      '  atualizado_em BIGINT NOT NULL',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_cofre_clientes (',
      '  id TEXT PRIMARY KEY,',
      '  file_id TEXT NOT NULL,',
      '  marca TEXT NOT NULL,',
      '  status TEXT NOT NULL,',
      '  dados JSONB NOT NULL,',
      '  inativo BOOLEAN NOT NULL DEFAULT FALSE,',
      '  inativo_motivo TEXT,',
      '  atualizado_em BIGINT NOT NULL',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_ia_mensagens (',
      '  id TEXT PRIMARY KEY,',
      '  bot_id TEXT NOT NULL,',
      '  conversa_id TEXT,',
      '  dados JSONB NOT NULL,',
      '  ts BIGINT NOT NULL',
      ')'].join('\n'),
    'CREATE INDEX IF NOT EXISTS sena_ia_mensagens_ts_idx ON sena_ia_mensagens (ts ASC)',
    ['CREATE TABLE IF NOT EXISTS sena_ia_disparos (',
      '  id TEXT PRIMARY KEY,',
      '  bot_id TEXT NOT NULL,',
      '  dados JSONB NOT NULL,',
      '  ts BIGINT NOT NULL',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_ia_respostas (',
      '  id TEXT PRIMARY KEY,',
      '  bot_id TEXT NOT NULL,',
      '  dados JSONB NOT NULL,',
      '  ts BIGINT NOT NULL',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_drive_webhook (',
      '  chave TEXT PRIMARY KEY,',
      '  dados JSONB NOT NULL,',
      '  recebido_em BIGINT NOT NULL',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_drive_canal (',
      '  id TEXT PRIMARY KEY,',
      '  resource_id TEXT,',
      '  expiration BIGINT,',
      '  page_token TEXT,',
      '  ativo BOOLEAN NOT NULL DEFAULT TRUE,',
      '  criado_em BIGINT NOT NULL',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_sync_estado (',
      '  id SMALLINT PRIMARY KEY,',
      '  page_token TEXT,',
      '  pending BOOLEAN NOT NULL DEFAULT FALSE,',
      '  ultima_carga_em BIGINT,',
      '  ultima_sync_em BIGINT',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_sync_lock (',
      '  id SMALLINT PRIMARY KEY,',
      '  dono TEXT NOT NULL,',
      '  ate BIGINT NOT NULL',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_conferencia_avisos (',
      '  id TEXT PRIMARY KEY,',
      '  tipo TEXT NOT NULL,',
      '  registro_id TEXT NOT NULL,',
      '  caminho TEXT,',
      '  motivo TEXT NOT NULL,',
      '  detalhe TEXT,',
      '  desde BIGINT NOT NULL,',
      '  visto_em BIGINT NOT NULL,',
      '  resolvido_em BIGINT',
      ')'].join('\n'),
    ['CREATE TABLE IF NOT EXISTS sena_drive_pastas (',
      '  id TEXT PRIMARY KEY,',
      '  nome TEXT NOT NULL,',
      '  parent_id TEXT,',
      '  caminho TEXT',
      ')'].join('\n')
  ];
  for (let i = 0; i < comuns.length; i++) await ddl(sql, comuns[i]);
  await sql`INSERT INTO sena_sync_estado (id, page_token, pending, ultima_carga_em, ultima_sync_em) VALUES (1, '', FALSE, 0, 0) ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO sena_sync_lock (id, dono, ate) VALUES (1, '', 0) ON CONFLICT (id) DO NOTHING`;

  await ddl(fin, [
    'CREATE TABLE IF NOT EXISTS sena_cofre_financeiro (',
    '  id TEXT PRIMARY KEY,',
    '  file_id TEXT NOT NULL,',
    '  dados JSONB NOT NULL,',
    '  inativo BOOLEAN NOT NULL DEFAULT FALSE,',
    '  inativo_motivo TEXT,',
    '  atualizado_em BIGINT NOT NULL',
    ')'
  ].join('\n'));
}

async function ensureSchema() {
  if (cfg.usarMemoria()) return getMemoryStore().ensureSchema();
  if (!schemaPronto) {
    schemaPronto = criarTabelas().catch(function (e) {
      schemaPronto = null;
      throw e;
    });
  }
  return schemaPronto;
}

function neonStore() {
  return {
    kind: 'neon',
    ensureSchema: ensureSchema,
    async adquirirLock(dono, ttlMs) {
      await ensureSchema();
      const sql = getSql(false);
      const agora = Date.now();
      const ate = agora + ttlMs;
      const rows = await sql`
        UPDATE sena_sync_lock
        SET dono = ${dono}, ate = ${ate}
        WHERE id = 1 AND (ate < ${agora} OR dono = ${dono} OR dono = '')
        RETURNING dono
      `;
      return Boolean(rows && rows.length);
    },
    async liberarLock(dono) {
      await ensureSchema();
      const sql = getSql(false);
      await sql`UPDATE sena_sync_lock SET dono = '', ate = 0 WHERE id = 1 AND dono = ${dono}`;
    },
    async lerEstadoSync() {
      await ensureSchema();
      const sql = getSql(false);
      const rows = await sql`SELECT page_token, pending, ultima_carga_em, ultima_sync_em FROM sena_sync_estado WHERE id = 1`;
      const row = rows && rows[0] ? rows[0] : {};
      return {
        page_token: row.page_token || '',
        pending: Boolean(row.pending),
        ultima_carga_em: Number(row.ultima_carga_em) || 0,
        ultima_sync_em: Number(row.ultima_sync_em) || 0
      };
    },
    async salvarEstadoSync(parcial) {
      await ensureSchema();
      const atual = await this.lerEstadoSync();
      const novo = Object.assign({}, atual, parcial || {});
      const sql = getSql(false);
      await sql`
        UPDATE sena_sync_estado
        SET page_token = ${novo.page_token || ''},
            pending = ${Boolean(novo.pending)},
            ultima_carga_em = ${Number(novo.ultima_carga_em) || 0},
            ultima_sync_em = ${Number(novo.ultima_sync_em) || 0}
        WHERE id = 1
      `;
      return novo;
    },
    async registrarWebhook(chave, dados) {
      await ensureSchema();
      const sql = getSql(false);
      const json = JSON.stringify(dados || {});
      const rows = await sql`
        INSERT INTO sena_drive_webhook (chave, dados, recebido_em)
        VALUES (${chave}, ${json}::jsonb, ${Date.now()})
        ON CONFLICT (chave) DO NOTHING
        RETURNING chave
      `;
      return { duplicado: !(rows && rows.length) };
    },
    async upsertArquivo(arq) {
      await ensureSchema();
      const sql = getSql(false);
      const atual = await this.lerArquivo(arq.file_id);
      if (atual && atual.modified_time && arq.modified_time && String(arq.modified_time) < String(atual.modified_time)) {
        return { ignorado: true, motivo: 'fora-de-ordem' };
      }
      await sql`
        INSERT INTO sena_cofre_arquivos (file_id, caminho, tipo, nome, md5, modified_time, ativo, inativo_motivo, conteudo_hash, visto_em)
        VALUES (${arq.file_id}, ${arq.caminho}, ${arq.tipo}, ${arq.nome}, ${arq.md5 || ''}, ${arq.modified_time || ''}, ${arq.ativo !== false}, ${arq.inativo_motivo || ''}, ${arq.conteudo_hash || ''}, ${Date.now()})
        ON CONFLICT (file_id) DO UPDATE SET
          caminho = EXCLUDED.caminho,
          tipo = EXCLUDED.tipo,
          nome = EXCLUDED.nome,
          md5 = EXCLUDED.md5,
          modified_time = EXCLUDED.modified_time,
          ativo = EXCLUDED.ativo,
          inativo_motivo = EXCLUDED.inativo_motivo,
          conteudo_hash = EXCLUDED.conteudo_hash,
          visto_em = EXCLUDED.visto_em
      `;
      return { ignorado: false };
    },
    async lerArquivo(fileId) {
      await ensureSchema();
      const sql = getSql(false);
      const rows = await sql`SELECT file_id, caminho, tipo, nome, md5, modified_time, ativo, inativo_motivo, conteudo_hash, visto_em FROM sena_cofre_arquivos WHERE file_id = ${fileId}`;
      return rows && rows[0] ? rows[0] : null;
    },
    async listarArquivos() {
      await ensureSchema();
      const sql = getSql(false);
      return await sql`SELECT file_id, caminho, tipo, nome, md5, modified_time, ativo, inativo_motivo, conteudo_hash, visto_em FROM sena_cofre_arquivos`;
    },
    async upsertTarefa(item) {
      await ensureSchema();
      const sql = getSql(false);
      const json = JSON.stringify(item);
      await sql`
        INSERT INTO sena_cofre_tarefas (id, file_id, dados, inativo, inativo_motivo, atualizado_em)
        VALUES (${item.id}, ${item.file_id}, ${json}::jsonb, ${Boolean(item.inativo)}, ${item.inativo_motivo || ''}, ${Date.now()})
        ON CONFLICT (id) DO UPDATE SET file_id = EXCLUDED.file_id, dados = EXCLUDED.dados, inativo = EXCLUDED.inativo, inativo_motivo = EXCLUDED.inativo_motivo, atualizado_em = EXCLUDED.atualizado_em
      `;
    },
    async upsertCliente(item) {
      await ensureSchema();
      const sql = getSql(false);
      const json = JSON.stringify(item);
      await sql`
        INSERT INTO sena_cofre_clientes (id, file_id, marca, status, dados, inativo, inativo_motivo, atualizado_em)
        VALUES (${item.id}, ${item.file_id}, ${item.marca}, ${item.status}, ${json}::jsonb, ${Boolean(item.inativo)}, ${item.inativo_motivo || ''}, ${Date.now()})
        ON CONFLICT (id) DO UPDATE SET file_id = EXCLUDED.file_id, marca = EXCLUDED.marca, status = EXCLUDED.status, dados = EXCLUDED.dados, inativo = EXCLUDED.inativo, inativo_motivo = EXCLUDED.inativo_motivo, atualizado_em = EXCLUDED.atualizado_em
      `;
    },
    async upsertLancamento(item) {
      await ensureSchema();
      const sql = getSql(true);
      const json = JSON.stringify(item);
      await sql`
        INSERT INTO sena_cofre_financeiro (id, file_id, dados, inativo, inativo_motivo, atualizado_em)
        VALUES (${item.id}, ${item.file_id}, ${json}::jsonb, ${Boolean(item.inativo)}, ${item.inativo_motivo || ''}, ${Date.now()})
        ON CONFLICT (id) DO UPDATE SET file_id = EXCLUDED.file_id, dados = EXCLUDED.dados, inativo = EXCLUDED.inativo, inativo_motivo = EXCLUDED.inativo_motivo, atualizado_em = EXCLUDED.atualizado_em
      `;
    },
    async marcarRegistrosDoArquivo(fileId, inativo, motivo) {
      await ensureSchema();
      const sql = getSql(false);
      const fin = getSql(true);
      const flag = Boolean(inativo);
      const mot = inativo ? (motivo || '') : '';
      await sql`UPDATE sena_cofre_tarefas SET inativo = ${flag}, inativo_motivo = ${mot} WHERE file_id = ${fileId}`;
      await sql`UPDATE sena_cofre_clientes SET inativo = ${flag}, inativo_motivo = ${mot} WHERE file_id = ${fileId}`;
      await fin`UPDATE sena_cofre_financeiro SET inativo = ${flag}, inativo_motivo = ${mot} WHERE file_id = ${fileId}`;
    },
    async listarTarefas(opts) {
      await ensureSchema();
      const sql = getSql(false);
      const rows = (opts && opts.incluirInativos)
        ? await sql`SELECT dados, inativo, inativo_motivo FROM sena_cofre_tarefas`
        : await sql`SELECT dados, inativo, inativo_motivo FROM sena_cofre_tarefas WHERE inativo = FALSE`;
      return (rows || []).map(function (r) {
        const d = asObject(r.dados) || {};
        d.inativo = Boolean(r.inativo);
        d.inativo_motivo = r.inativo_motivo || '';
        return d;
      });
    },
    async listarClientes(opts) {
      await ensureSchema();
      const sql = getSql(false);
      const rows = (opts && opts.incluirInativos)
        ? await sql`SELECT dados, inativo, inativo_motivo FROM sena_cofre_clientes`
        : await sql`SELECT dados, inativo, inativo_motivo FROM sena_cofre_clientes WHERE inativo = FALSE`;
      return (rows || []).map(function (r) {
        const d = asObject(r.dados) || {};
        d.inativo = Boolean(r.inativo);
        d.inativo_motivo = r.inativo_motivo || '';
        return d;
      });
    },
    async listarLancamentos(opts) {
      await ensureSchema();
      const sql = getSql(true);
      const rows = (opts && opts.incluirInativos)
        ? await sql`SELECT dados, inativo, inativo_motivo FROM sena_cofre_financeiro`
        : await sql`SELECT dados, inativo, inativo_motivo FROM sena_cofre_financeiro WHERE inativo = FALSE`;
      return (rows || []).map(function (r) {
        const d = asObject(r.dados) || {};
        d.inativo = Boolean(r.inativo);
        d.inativo_motivo = r.inativo_motivo || '';
        return d;
      });
    },
    async inserirMensagem(item) {
      await ensureSchema();
      const sql = getSql(false);
      const json = JSON.stringify(item);
      const rows = await sql`
        INSERT INTO sena_ia_mensagens (id, bot_id, conversa_id, dados, ts)
        VALUES (${item.id}, ${item.bot_id}, ${item.conversa_id || ''}, ${json}::jsonb, ${item.ts})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `;
      if (rows && rows.length) return { duplicado: false, item: item };
      const existentes = await sql`SELECT dados FROM sena_ia_mensagens WHERE id = ${item.id}`;
      return { duplicado: true, item: existentes && existentes[0] ? asObject(existentes[0].dados) : item };
    },
    async listarMensagens(desde) {
      await ensureSchema();
      const sql = getSql(false);
      const corte = Number(desde) || 0;
      const rows = await sql`SELECT dados FROM sena_ia_mensagens WHERE ts > ${corte} ORDER BY ts ASC LIMIT 200`;
      return (rows || []).map(function (r) { return asObject(r.dados); }).filter(Boolean);
    },
    async inserirDisparo(item) {
      await ensureSchema();
      const sql = getSql(false);
      const json = JSON.stringify(item);
      const rows = await sql`
        INSERT INTO sena_ia_disparos (id, bot_id, dados, ts)
        VALUES (${item.id}, ${item.bot_id}, ${json}::jsonb, ${item.ts})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `;
      if (rows && rows.length) return { duplicado: false, item: item };
      const existentes = await sql`SELECT dados FROM sena_ia_disparos WHERE id = ${item.id}`;
      return { duplicado: true, item: existentes && existentes[0] ? asObject(existentes[0].dados) : item };
    },
    async listarDisparos(desde) {
      await ensureSchema();
      const sql = getSql(false);
      const corte = Number(desde) || 0;
      const rows = await sql`SELECT dados FROM sena_ia_disparos WHERE ts > ${corte} ORDER BY ts ASC LIMIT 200`;
      return (rows || []).map(function (r) { return asObject(r.dados); }).filter(Boolean);
    },
    async inserirResposta(item) {
      await ensureSchema();
      const sql = getSql(false);
      const json = JSON.stringify(item);
      const rows = await sql`
        INSERT INTO sena_ia_respostas (id, bot_id, dados, ts)
        VALUES (${item.id}, ${item.bot_id}, ${json}::jsonb, ${item.ts})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `;
      if (rows && rows.length) return { duplicado: false, item: item };
      const existentes = await sql`SELECT dados FROM sena_ia_respostas WHERE id = ${item.id}`;
      return { duplicado: true, item: existentes && existentes[0] ? asObject(existentes[0].dados) : item };
    },
    async listarRespostas(desde) {
      await ensureSchema();
      const sql = getSql(false);
      const corte = Number(desde) || 0;
      const rows = await sql`SELECT dados FROM sena_ia_respostas WHERE ts > ${corte} ORDER BY ts ASC LIMIT 200`;
      return (rows || []).map(function (r) { return asObject(r.dados); }).filter(Boolean);
    },
    async salvarCanal(canal) {
      await ensureSchema();
      const sql = getSql(false);
      await sql`UPDATE sena_drive_canal SET ativo = FALSE WHERE ativo = TRUE`;
      await sql`
        INSERT INTO sena_drive_canal (id, resource_id, expiration, page_token, ativo, criado_em)
        VALUES (${canal.id}, ${canal.resource_id || ''}, ${Number(canal.expiration) || 0}, ${canal.page_token || ''}, TRUE, ${Date.now()})
        ON CONFLICT (id) DO UPDATE SET resource_id = EXCLUDED.resource_id, expiration = EXCLUDED.expiration, page_token = EXCLUDED.page_token, ativo = TRUE
      `;
    },
    async lerCanalAtivo() {
      await ensureSchema();
      const sql = getSql(false);
      const rows = await sql`SELECT id, resource_id, expiration, page_token, ativo, criado_em FROM sena_drive_canal WHERE ativo = TRUE ORDER BY criado_em DESC LIMIT 1`;
      return rows && rows[0] ? rows[0] : null;
    },
    async gravarAviso(aviso) {
      await ensureSchema();
      const sql = getSql(false);
      const agora = Date.now();
      await sql`
        INSERT INTO sena_conferencia_avisos (id, tipo, registro_id, caminho, motivo, detalhe, desde, visto_em, resolvido_em)
        VALUES (${aviso.id}, ${aviso.tipo}, ${aviso.registro_id}, ${aviso.caminho || ''}, ${aviso.motivo}, ${aviso.detalhe || ''}, ${agora}, ${agora}, NULL)
        ON CONFLICT (id) DO UPDATE SET
          motivo = EXCLUDED.motivo,
          detalhe = EXCLUDED.detalhe,
          visto_em = EXCLUDED.visto_em,
          resolvido_em = NULL,
          desde = CASE WHEN sena_conferencia_avisos.resolvido_em IS NULL THEN sena_conferencia_avisos.desde ELSE EXCLUDED.desde END
      `;
    },
    async listarAvisos(opts) {
      await ensureSchema();
      const sql = getSql(false);
      const rows = (opts && opts.incluirResolvidos)
        ? await sql`SELECT id, tipo, registro_id, caminho, motivo, detalhe, desde, visto_em, resolvido_em FROM sena_conferencia_avisos ORDER BY desde ASC`
        : await sql`SELECT id, tipo, registro_id, caminho, motivo, detalhe, desde, visto_em, resolvido_em FROM sena_conferencia_avisos WHERE resolvido_em IS NULL ORDER BY desde ASC`;
      return rows || [];
    },
    async resolverAvisosExceto(idsAbertos) {
      await ensureSchema();
      const sql = getSql(false);
      const abertos = await this.listarAvisos();
      const keep = new Set(idsAbertos || []);
      const agora = Date.now();
      for (let i = 0; i < abertos.length; i++) {
        if (!keep.has(abertos[i].id)) {
          await sql`UPDATE sena_conferencia_avisos SET resolvido_em = ${agora} WHERE id = ${abertos[i].id} AND resolvido_em IS NULL`;
        }
      }
    },
    async salvarPasta(pasta) {
      await ensureSchema();
      const sql = getSql(false);
      await sql`
        INSERT INTO sena_drive_pastas (id, nome, parent_id, caminho)
        VALUES (${pasta.id}, ${pasta.nome}, ${pasta.parent_id || ''}, ${pasta.caminho || ''})
        ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome, parent_id = EXCLUDED.parent_id, caminho = EXCLUDED.caminho
      `;
    },
    async lerPasta(id) {
      await ensureSchema();
      const sql = getSql(false);
      const rows = await sql`SELECT id, nome, parent_id, caminho FROM sena_drive_pastas WHERE id = ${id}`;
      return rows && rows[0] ? rows[0] : null;
    }
  };
}

function getStore() {
  if (cfg.usarMemoria()) return getMemoryStore();
  return neonStore();
}

function resetDbForTests() {
  sqlGeral = null;
  sqlGeralUrl = '';
  sqlFin = null;
  sqlFinUrl = '';
  schemaPronto = null;
  getMemoryStore().reset();
}

module.exports = { getStore, ensureSchema, resetDbForTests, getSql };
