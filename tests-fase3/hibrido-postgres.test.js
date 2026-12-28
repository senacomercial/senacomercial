// SQL real da publicação financeira. Postgres emulado (PGlite), dados fictícios.
// Confere ids publicados e atualização posterior das mesmas linhas.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const raiz = path.join(__dirname, '..');
const db = require(path.join(raiz, 'lib/sena-hibrido-db'));

function criarSqlPglite(pg) {
  function montar(strings, values) {
    let text = '';
    const params = [];
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) {
        const v = values[i];
        params.push(v != null && typeof v === 'object' ? JSON.stringify(v) : v);
        text += '$' + params.length;
      }
    }
    return { text: text, params: params };
  }
  async function executar(strings, values) {
    const q = montar(strings, values);
    const r = await pg.query(q.text, q.params);
    return r.rows || [];
  }
  function sql(strings, ...values) {
    const pendente = executar(strings, values);
    return pendente;
  }
  sql.transaction = async function (queries) {
    await pg.query('BEGIN');
    try {
      const out = [];
      for (let i = 0; i < queries.length; i++) out.push(await queries[i]);
      await pg.query('COMMIT');
      return out;
    } catch (e) {
      try { await pg.query('ROLLBACK'); } catch (e2) {}
      throw e;
    }
  };
  return sql;
}

async function aplicarMigracao(pg) {
  const a = fs.readFileSync(path.join(raiz, 'migrations/20261226_sena_hibrido.sql'), 'utf8');
  const b = fs.readFileSync(path.join(raiz, 'migrations/20261227_sena_hibrido_correcao.sql'), 'utf8');
  await pg.exec(a);
  await pg.exec(b);
}

test('SQL da publicação financeira usa prefixo literal e corta o id no ponto certo', () => {
  const src = fs.readFileSync(path.join(raiz, 'lib/sena-hibrido-db.js'), 'utf8');
  assert.equal('__rascunho:'.length, 11);
  assert.ok(/substring\(id from 12\)/.test(src));
  assert.ok(!/substring\(id from 13\)/.test(src));
  assert.ok(/starts_with\(id, '__rascunho:'\)/.test(src));
  assert.ok(!/LIKE '__rascunho:%'/.test(src));
  assert.ok(!/LIKE '__finmeta:%'/.test(src));
});

test('Postgres publica ids originais e atualização seguinte altera as mesmas linhas', async () => {
  const pg = new PGlite();
  await aplicarMigracao(pg);
  const sql = criarSqlPglite(pg);
  global.__senaSqlHibrido = sql;
  global.__senaSqlFinanceiro = sql;
  process.env.SENA_HIBRIDO_PERMITIR_MEMORIA = '0';
  process.env.SENA_HIBRIDO_STORE = '';
  process.env.SENA_HIBRIDO_DATABASE_URL = 'postgresql://teste-ficticio/hibrido';
  process.env.SENA_FINANCEIRO_DATABASE_URL = 'postgresql://teste-ficticio/financeiro';
  db.resetDbForTests();

  const store = db.getStore();
  assert.equal(store.kind, 'neon');

  await pg.query(
    `INSERT INTO sena_cofre_financeiro (id, file_id, dados, inativo, inativo_motivo, atualizado_em)
     VALUES
       ('cx-grande-000', 'file-caixa-ficticio', $1::jsonb, FALSE, '', 1),
       ('ajuste:cx-grande-000@2026-12-10', 'file-caixa-ficticio', $2::jsonb, FALSE, '', 1),
       ('AArascunho:nao-e-rascunho', 'file-caixa-ficticio', $3::jsonb, FALSE, '', 1)`,
    [
      JSON.stringify({ id: 'cx-grande-000', especie: 'cadastro', campos: { amount: { valor: 100 } } }),
      JSON.stringify({ id: 'ajuste:cx-grande-000@2026-12-10', especie: 'ajuste', campos: { amount: { valor: 50 } } }),
      JSON.stringify({ id: 'AArascunho:nao-e-rascunho', especie: 'cadastro', campos: { amount: { valor: 1 } } })
    ]
  );

  await store.upsertLancamentosLote([
    {
      id: '__rascunho:cx-grande-000',
      file_id: 'file-caixa-ficticio',
      especie: 'cadastro',
      campos: { amount: { valor: 130 } },
      inativo: false,
      inativo_motivo: ''
    },
    {
      id: '__rascunho:ajuste:cx-grande-000@2026-12-10',
      file_id: 'file-caixa-ficticio',
      especie: 'ajuste',
      campos: { amount: { valor: 70 } },
      inativo: false,
      inativo_motivo: ''
    }
  ]);

  await store.publicarFinanceiroRascunhos([
    'cx-grande-000',
    'ajuste:cx-grande-000@2026-12-10',
    'AArascunho:nao-e-rascunho'
  ]);

  const publicados = await pg.query(
    `SELECT id, dados, inativo, inativo_motivo
     FROM sena_cofre_financeiro
     WHERE NOT starts_with(id, '__rascunho:')
     ORDER BY id`
  );
  const ids = publicados.rows.map(function (r) { return r.id; });
  assert.deepEqual(ids, [
    'AArascunho:nao-e-rascunho',
    'ajuste:cx-grande-000@2026-12-10',
    'cx-grande-000'
  ]);
  assert.ok(!ids.some(function (id) { return id === 'x-grande-000' || id === 'juste:cx-grande-000@2026-12-10'; }));

  const cad = publicados.rows.find(function (r) { return r.id === 'cx-grande-000'; });
  const aj = publicados.rows.find(function (r) { return r.id === 'ajuste:cx-grande-000@2026-12-10'; });
  const decoy = publicados.rows.find(function (r) { return r.id === 'AArascunho:nao-e-rascunho'; });
  assert.equal(cad.inativo, false);
  assert.equal(aj.inativo, false);
  assert.equal(decoy.inativo, false);
  assert.equal(cad.dados.id, 'cx-grande-000');
  assert.equal(aj.dados.id, 'ajuste:cx-grande-000@2026-12-10');
  assert.equal(cad.dados.campos.amount.valor, 130);
  assert.equal(aj.dados.campos.amount.valor, 70);

  const truncados = await pg.query(
    `SELECT id FROM sena_cofre_financeiro WHERE id IN ('x-grande-000', 'juste:cx-grande-000@2026-12-10')`
  );
  assert.equal(truncados.rows.length, 0);

  await store.upsertLancamentosLote([
    {
      id: '__rascunho:cx-grande-000',
      file_id: 'file-caixa-ficticio',
      especie: 'cadastro',
      campos: { amount: { valor: 140 } },
      inativo: false,
      inativo_motivo: ''
    },
    {
      id: '__rascunho:ajuste:cx-grande-000@2026-12-10',
      file_id: 'file-caixa-ficticio',
      especie: 'ajuste',
      campos: { amount: { valor: 80 } },
      inativo: false,
      inativo_motivo: ''
    }
  ]);
  await store.publicarFinanceiroRascunhos([
    'cx-grande-000',
    'ajuste:cx-grande-000@2026-12-10',
    'AArascunho:nao-e-rascunho'
  ]);

  const depois = await pg.query(
    `SELECT id, dados, inativo FROM sena_cofre_financeiro
     WHERE id IN ('cx-grande-000', 'ajuste:cx-grande-000@2026-12-10')
     ORDER BY id`
  );
  assert.equal(depois.rows.length, 2);
  assert.equal(depois.rows[0].id, 'ajuste:cx-grande-000@2026-12-10');
  assert.equal(depois.rows[1].id, 'cx-grande-000');
  assert.equal(depois.rows[0].inativo, false);
  assert.equal(depois.rows[1].inativo, false);
  assert.equal(depois.rows[1].dados.campos.amount.valor, 140);
  assert.equal(depois.rows[0].dados.campos.amount.valor, 80);

  const mesmos = await pg.query(
    `SELECT COUNT(*)::int AS n FROM sena_cofre_financeiro
     WHERE id IN ('cx-grande-000', 'ajuste:cx-grande-000@2026-12-10')`
  );
  assert.equal(mesmos.rows[0].n, 2);

  await pg.close();
  delete global.__senaSqlHibrido;
  delete global.__senaSqlFinanceiro;
  delete process.env.SENA_HIBRIDO_DATABASE_URL;
  delete process.env.SENA_FINANCEIRO_DATABASE_URL;
  db.resetDbForTests();
});
