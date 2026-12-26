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
    failNext: null
  };

  function reset() {
    state.tables = new Set();
    state.indexes = new Set();
    state.respostas = [];
    state.paineis = new Map();
    state.status = null;
    state.seq = 0;
    state.failNext = null;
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
