// Mock em memoria do driver @neondatabase/serverless para os testes do Jarvis.
// Interpreta apenas o SQL usado por lib/jarvis-db.js.

function createNeonMock() {
  const state = {
    tables: new Set(),
    indexes: new Set(),
    respostas: [],
    paineis: new Map(),
    status: null,
    seq: 0,
    eventos: [],
    eventoSeq: 0,
    marca: 0,
    estados: new Map(),
    failNext: null,
    consultas: []
  };

  function reset() {
    state.tables = new Set();
    state.indexes = new Set();
    state.respostas = [];
    state.paineis = new Map();
    state.status = null;
    state.seq = 0;
    state.eventos = [];
    state.eventoSeq = 0;
    state.marca = 0;
    state.estados = new Map();
    state.failNext = null;
    state.consultas = [];
  }

  function parseJson(v) {
    if (v == null) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(String(v)); } catch (e) { return null; }
  }

  function maybeFail() {
    if (!state.failNext) return;
    const err = state.failNext;
    state.failNext = null;
    throw err;
  }

  function exec(text, params) {
    maybeFail();
    const sql = String(text).replace(/\s+/g, ' ').trim();
    state.consultas.push(sql);

    let m = /^CREATE TABLE IF NOT EXISTS ([a-z0-9_]+)/i.exec(sql);
    if (m) {
      state.tables.add(m[1].toLowerCase());
      return [];
    }
    m = /^CREATE INDEX IF NOT EXISTS ([a-z0-9_]+)/i.exec(sql);
    if (m) {
      state.indexes.add(m[1].toLowerCase());
      return [];
    }
    if (/^ALTER TABLE jarvis_eventos ALTER COLUMN seq DROP DEFAULT/i.test(sql)) {
      return [];
    }

    if (/^INSERT INTO jarvis_respostas /i.test(sql)) {
      state.seq += 1;
      state.respostas.push({
        seq: state.seq,
        id: params[0],
        ts: Number(params[1]),
        dados: parseJson(params[2])
      });
      return [];
    }

    if (/^SELECT dados FROM jarvis_respostas /i.test(sql)) {
      const desde = Number(params[0]) || 0;
      const limit = Number(params[1]) || 25;
      return state.respostas
        .filter(function (r) { return r.ts > desde; })
        .sort(function (a, b) { return a.ts - b.ts || a.seq - b.seq; })
        .slice(0, limit)
        .map(function (r) { return { dados: r.dados }; });
    }

    if (/^DELETE FROM jarvis_respostas /i.test(sql)) {
      const corte = Number(params[0]) || 0;
      state.respostas = state.respostas.filter(function (r) { return r.ts >= corte; });
      return [];
    }

    if (/^INSERT INTO jarvis_paineis /i.test(sql)) {
      const aba = String(params[0]);
      state.paineis.set(aba, { dados: parseJson(params[1]), atualizado_em: Number(params[2]) });
      return [];
    }

    if (/^SELECT dados FROM jarvis_paineis /i.test(sql)) {
      const row = state.paineis.get(String(params[0]));
      return row ? [{ dados: row.dados }] : [];
    }

    if (/^INSERT INTO jarvis_status /i.test(sql)) {
      state.status = { dados: parseJson(params[0]), atualizado_em: Number(params[1]) };
      return [];
    }

    if (/^SELECT dados FROM jarvis_status /i.test(sql)) {
      return state.status ? [{ dados: state.status.dados }] : [];
    }

    if (/^INSERT INTO jarvis_evento_seq /i.test(sql)) {
      return [];
    }

    if (/^UPDATE jarvis_evento_seq SET valor = GREATEST/i.test(sql)) {
      const maxSeq = state.eventos.reduce(function (m, e) { return Math.max(m, e.seq); }, 0);
      state.marca = Math.max(state.marca, maxSeq);
      return [];
    }

    if (/^SELECT valor FROM jarvis_evento_seq /i.test(sql)) {
      return [{ valor: state.marca }];
    }

    if (/^WITH proximo AS /i.test(sql) && /INSERT INTO jarvis_eventos /i.test(sql)) {
      const eventoId = String(params[0]);
      const existente = state.eventos.find(function (e) { return e.evento_id === eventoId; });
      state.marca += 1;
      state.eventoSeq = state.marca;
      if (existente) return [];
      const row = {
        seq: state.marca,
        evento_id: eventoId,
        bot_id: String(params[1]),
        tipo: String(params[2]),
        dados: parseJson(params[3]),
        ts: Number(params[4])
      };
      state.eventos.push(row);
      return [row];
    }

    if (/^INSERT INTO jarvis_eventos /i.test(sql)) {
      const eventoId = String(params[0]);
      const existente = state.eventos.find(function (e) { return e.evento_id === eventoId; });
      if (existente) return [];
      state.eventoSeq += 1;
      state.marca = Math.max(state.marca, state.eventoSeq);
      const row = {
        seq: state.eventoSeq,
        evento_id: eventoId,
        bot_id: String(params[1]),
        tipo: String(params[2]),
        dados: parseJson(params[3]),
        ts: Number(params[4])
      };
      state.eventos.push(row);
      return [row];
    }

    if (/^SELECT seq, evento_id, bot_id, tipo, dados, ts FROM jarvis_eventos WHERE evento_id/i.test(sql)) {
      const row = state.eventos.find(function (e) { return e.evento_id === String(params[0]); });
      return row ? [row] : [];
    }

    if (/^SELECT seq, evento_id, bot_id, tipo, dados, ts FROM jarvis_eventos WHERE seq/i.test(sql)) {
      const desde = Number(params[0]) || 0;
      const limite = Number(params[1]) || 50;
      return state.eventos
        .filter(function (e) { return e.seq > desde; })
        .sort(function (a, b) { return a.seq - b.seq; })
        .slice(0, limite);
    }

    if (/^SELECT COALESCE\(MAX\(seq\), 0\) AS ultimo FROM jarvis_eventos/i.test(sql)) {
      const ultimo = state.eventos.reduce(function (m, e) { return Math.max(m, e.seq); }, 0);
      return [{ ultimo: ultimo }];
    }

    if (/^SELECT MAX\(seq\) FROM jarvis_eventos/i.test(sql)) {
      const ultimo = state.eventos.reduce(function (m, e) { return Math.max(m, e.seq); }, 0);
      return [{ max: ultimo }];
    }

    if (/^SELECT COALESCE\(MIN\(seq\), 0\) AS menor FROM jarvis_eventos/i.test(sql)) {
      if (!state.eventos.length) return [{ menor: 0 }];
      const menor = state.eventos.reduce(function (m, e) { return Math.min(m, e.seq); }, state.eventos[0].seq);
      return [{ menor: menor }];
    }

    if (/^DELETE FROM jarvis_eventos /i.test(sql)) {
      const corte = Number(params[0]) || 0;
      state.eventos = state.eventos.filter(function (e) { return e.ts >= corte; });
      return [];
    }

    if (/^INSERT INTO jarvis_bot_estado /i.test(sql)) {
      const botId = String(params[0]);
      const atual = state.estados.get(botId);
      const seq = Number(params[3]);
      if (atual && !(atual.seq < seq)) return [];
      state.estados.set(botId, {
        bot_id: botId,
        dados: parseJson(params[1]),
        atualizado_em: Number(params[2]),
        seq: seq
      });
      return [];
    }

    if (/^SELECT bot_id, dados, atualizado_em, seq FROM jarvis_bot_estado /i.test(sql)) {
      return Array.from(state.estados.values()).sort(function (a, b) {
        return String(a.bot_id).localeCompare(String(b.bot_id));
      });
    }

    const err = new Error('SQL de teste nao suportado: ' + sql);
    err.code = 'TEST_SQL';
    throw err;
  }

  function compile(strings, values) {
    let text = '';
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) text += '$' + (i + 1);
    }
    return { text: text, params: values };
  }

  function neon() {
    async function sql(strings, ...values) {
      const q = compile(strings, values);
      return exec(q.text, q.params);
    }
    sql.query = async function (text, params) {
      return exec(text, params || []);
    };
    return sql;
  }

  return { neon: neon, state: state, reset: reset };
}

module.exports = { createNeonMock };
