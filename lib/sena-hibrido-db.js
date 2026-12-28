// Persistência da arquitetura híbrida em Neon.
// Tabelas novas com prefixo sena_. Não lê nem altera Client, ClientMessage, jarvis_* nem neon_auth.
// Exige SENA_HIBRIDO_DATABASE_URL e SENA_FINANCEIRO_DATABASE_URL. Sem fallback e sem CREATE TABLE.
// Nada é apagado: inativo marca o registro.

const cfg = require('./sena-hibrido-config');
const { getMemoryStore } = require('./sena-hibrido-memoria');

let sqlGeral = null;
let sqlGeralUrl = '';
let sqlFin = null;
let sqlFinUrl = '';
let schemaPronto = null;

function getSql(financeiro) {
  if (global.__senaSqlHibrido) {
    return financeiro ? (global.__senaSqlFinanceiro || global.__senaSqlHibrido) : global.__senaSqlHibrido;
  }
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

async function verificarSchema() {
  const sql = getSql(false);
  const fin = getSql(true);
  await sql`SELECT id, trabalho FROM sena_sync_estado WHERE id = 1`;
  await sql`SELECT id FROM sena_sync_lock WHERE id = 1`;
  await sql`SELECT file_id FROM sena_cofre_arquivos LIMIT 1`;
  await fin`SELECT id FROM sena_cofre_financeiro LIMIT 1`;
}

async function ensureSchema() {
  if (cfg.usarMemoria()) return getMemoryStore().ensureSchema();
  if (!cfg.conexoesDedicadasOk()) {
    const err = new Error('conexao dedicada ausente');
    err.code = 'NO_DATABASE';
    throw err;
  }
  if (!schemaPronto) {
    schemaPronto = verificarSchema().catch(function (e) {
      schemaPronto = null;
      const err = new Error('schema sena_ ausente; aplique a migracao revisada');
      err.code = 'NO_SCHEMA';
      err.cause = e;
      throw err;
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
    async lerTrabalho() {
      await ensureSchema();
      const sql = getSql(false);
      const rows = await sql`SELECT trabalho FROM sena_sync_estado WHERE id = 1`;
      return rows && rows[0] ? asObject(rows[0].trabalho) : null;
    },
    async salvarTrabalho(trabalho) {
      await ensureSchema();
      const sql = getSql(false);
      const json = trabalho == null ? null : JSON.stringify(trabalho);
      await sql`UPDATE sena_sync_estado SET trabalho = ${json}::jsonb WHERE id = 1`;
      return trabalho;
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
      await this.upsertLancamentosLote([item]);
    },
    async upsertLancamentosLote(itens) {
      await ensureSchema();
      const lista = (itens || []).filter(Boolean);
      if (!lista.length) return { gravados: 0 };
      const sql = getSql(true);
      const agora = Date.now();
      const payload = lista.map(function (item) {
        return {
          id: item.id,
          file_id: item.file_id || '',
          dados: item,
          inativo: Boolean(item.inativo),
          inativo_motivo: item.inativo_motivo || '',
          atualizado_em: agora
        };
      });
      const json = JSON.stringify(payload);
      await sql`
        INSERT INTO sena_cofre_financeiro (id, file_id, dados, inativo, inativo_motivo, atualizado_em)
        SELECT x.id, x.file_id, x.dados, x.inativo, x.inativo_motivo, x.atualizado_em
        FROM jsonb_to_recordset(${json}::jsonb) AS x(
          id TEXT,
          file_id TEXT,
          dados JSONB,
          inativo BOOLEAN,
          inativo_motivo TEXT,
          atualizado_em BIGINT
        )
        ON CONFLICT (id) DO UPDATE SET
          file_id = EXCLUDED.file_id,
          dados = EXCLUDED.dados,
          inativo = EXCLUDED.inativo,
          inativo_motivo = EXCLUDED.inativo_motivo,
          atualizado_em = EXCLUDED.atualizado_em
        WHERE sena_cofre_financeiro.dados IS DISTINCT FROM EXCLUDED.dados
           OR sena_cofre_financeiro.inativo IS DISTINCT FROM EXCLUDED.inativo
           OR sena_cofre_financeiro.inativo_motivo IS DISTINCT FROM EXCLUDED.inativo_motivo
           OR sena_cofre_financeiro.file_id IS DISTINCT FROM EXCLUDED.file_id
      `;
      return { gravados: lista.length };
    },
    async publicarFinanceiroRascunhos(idsPublicados) {
      await ensureSchema();
      const sql = getSql(true);
      const agora = Date.now();
      const idsJson = JSON.stringify(idsPublicados || []);
      await sql.transaction([
        sql`
          INSERT INTO sena_cofre_financeiro (id, file_id, dados, inativo, inativo_motivo, atualizado_em)
          SELECT substring(id from 12), file_id,
                 jsonb_set(dados, '{id}', to_jsonb(substring(id from 12))),
                 inativo, inativo_motivo, ${agora}
          FROM sena_cofre_financeiro
          WHERE starts_with(id, '__rascunho:') AND COALESCE(inativo_motivo, '') <> 'rascunho-publicado'
          ON CONFLICT (id) DO UPDATE SET
            file_id = EXCLUDED.file_id,
            dados = EXCLUDED.dados,
            inativo = EXCLUDED.inativo,
            inativo_motivo = EXCLUDED.inativo_motivo,
            atualizado_em = EXCLUDED.atualizado_em
        `,
        sql`
          UPDATE sena_cofre_financeiro
          SET inativo = TRUE,
              inativo_motivo = CASE WHEN inativo_motivo = '' OR inativo_motivo IS NULL THEN 'ausente-no-espelho' ELSE inativo_motivo END,
              atualizado_em = ${agora}
          WHERE inativo = FALSE
            AND NOT starts_with(id, '__rascunho:')
            AND NOT starts_with(id, '__finmeta:')
            AND id NOT IN (SELECT jsonb_array_elements_text(${idsJson}::jsonb))
        `,
        sql`
          UPDATE sena_cofre_financeiro
          SET inativo = TRUE,
              inativo_motivo = 'rascunho-publicado',
              atualizado_em = ${agora}
          WHERE starts_with(id, '__rascunho:') AND COALESCE(inativo_motivo, '') <> 'rascunho-publicado'
        `
      ]);
      return { publicado: true };
    },
    async inativarAusentes(fileId, tipo, idsPresentes) {
      await ensureSchema();
      const keep = Array.from(idsPresentes || []);
      if (tipo === 'tarefa') {
        const atuais = await this.listarTarefas({ incluirInativos: true });
        for (let i = 0; i < atuais.length; i++) {
          const item = atuais[i];
          if (item.file_id === fileId && keep.indexOf(item.id) === -1 && !item.inativo) {
            item.inativo = true;
            item.inativo_motivo = 'ausente-no-arquivo';
            await this.upsertTarefa(item);
          }
        }
        return;
      }
      if (tipo === 'financeiro') {
        const atuais = await this.listarFinanceiroBruto({ incluirInativos: true });
        for (let i = 0; i < atuais.length; i++) {
          const item = atuais[i];
          if (item.especie === 'ocorrencia') continue;
          if (item.file_id === fileId && keep.indexOf(item.id) === -1 && !item.inativo) {
            item.inativo = true;
            item.inativo_motivo = 'ausente-no-arquivo';
            await this.upsertLancamento(item);
          }
        }
      }
    },
    async marcarRegistrosDoArquivo(fileId, inativo, motivo) {
      await ensureSchema();
      const sql = getSql(false);
      const fin = getSql(true);
      const flag = Boolean(inativo);
      const mot = inativo ? (motivo || '') : '';
      await sql`UPDATE sena_cofre_tarefas SET inativo = ${flag}, inativo_motivo = ${mot} WHERE file_id = ${fileId}`;
      await sql`UPDATE sena_cofre_clientes SET inativo = ${flag}, inativo_motivo = ${mot} WHERE file_id = ${fileId}`;
      await fin`UPDATE sena_cofre_financeiro SET inativo = ${flag}, inativo_motivo = ${mot} WHERE file_id = ${fileId} AND NOT starts_with(id, '__rascunho:') AND NOT starts_with(id, '__finmeta:')`;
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
    async listarFinanceiroBruto(opts) {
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
      }).filter(function (d) {
        const id = String(d.id || '');
        return id.indexOf('__rascunho:') !== 0 && id.indexOf('__finmeta:') !== 0;
      });
    },
    async listarLancamentos(opts) {
      const rows = await this.listarFinanceiroBruto(opts);
      return rows.filter(function (d) { return !d.especie || d.especie === 'ocorrencia'; });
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
