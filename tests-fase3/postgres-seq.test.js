// Regressão em Postgres local: seq antigo (BIGSERIAL) versus seq no commit.
// Só dados de teste. Pula se o Postgres local não estiver disponível.
const test = require('node:test');
const assert = require('node:assert');

const URL = process.env.JARVIS_TEST_PG_URL || 'postgresql://jarvis_teste:teste@127.0.0.1:5432/jarvis_teste';

async function conectar() {
  let pg;
  try { pg = require('pg'); } catch (e) { return null; }
  const client = new pg.Client({ connectionString: URL });
  try {
    await client.connect();
    return client;
  } catch (e) {
    try { await client.end(); } catch (e2) {}
    return null;
  }
}

test('BIGSERIAL pode tornar visivel o seq maior antes do menor', async (t) => {
  const a = await conectar();
  if (!a) {
    t.skip('Postgres local indisponivel');
    return;
  }
  const b = await conectar();
  try {
    await a.query('DROP TABLE IF EXISTS teste_seq_serial');
    await a.query('CREATE TABLE teste_seq_serial (seq BIGSERIAL PRIMARY KEY, nome TEXT NOT NULL)');
    await a.query('BEGIN');
    const r1 = await a.query("INSERT INTO teste_seq_serial (nome) VALUES ('primeiro') RETURNING seq");
    await b.query('BEGIN');
    const r2 = await b.query("INSERT INTO teste_seq_serial (nome) VALUES ('segundo') RETURNING seq");
    await b.query('COMMIT');
    const visiveis = await b.query('SELECT seq, nome FROM teste_seq_serial ORDER BY seq');
    assert.equal(Number(r1.rows[0].seq), 1);
    assert.equal(Number(r2.rows[0].seq), 2);
    assert.equal(visiveis.rows.length, 1);
    assert.equal(visiveis.rows[0].nome, 'segundo');
    await a.query('COMMIT');
    const depois = await b.query('SELECT nome FROM teste_seq_serial WHERE seq > 2');
    assert.equal(depois.rows.length, 0);
    const perdido = await b.query("SELECT nome FROM teste_seq_serial WHERE seq = 1");
    assert.equal(perdido.rows[0].nome, 'primeiro');
  } finally {
    await a.end();
    await b.end();
  }
});

test('seq atribuido com UPDATE travado so aparece depois do commit anterior', async (t) => {
  const a = await conectar();
  if (!a) {
    t.skip('Postgres local indisponivel');
    return;
  }
  const b = await conectar();
  const c = await conectar();
  try {
    await a.query('DROP TABLE IF EXISTS teste_seq_lock');
    await a.query('DROP TABLE IF EXISTS teste_seq_marca');
    await a.query('CREATE TABLE teste_seq_marca (id SMALLINT PRIMARY KEY, valor BIGINT NOT NULL)');
    await a.query('INSERT INTO teste_seq_marca (id, valor) VALUES (1, 0)');
    await a.query('CREATE TABLE teste_seq_lock (seq BIGINT PRIMARY KEY, nome TEXT NOT NULL)');

    await a.query('BEGIN');
    const r1 = await a.query(`
      WITH proximo AS (
        UPDATE teste_seq_marca SET valor = valor + 1 WHERE id = 1 RETURNING valor
      )
      INSERT INTO teste_seq_lock (seq, nome)
      SELECT proximo.valor, 'primeiro' FROM proximo
      RETURNING seq
    `);

    let segundoTerminou = false;
    const pendente = (async () => {
      await b.query('BEGIN');
      const r2 = await b.query(`
        WITH proximo AS (
          UPDATE teste_seq_marca SET valor = valor + 1 WHERE id = 1 RETURNING valor
        )
        INSERT INTO teste_seq_lock (seq, nome)
        SELECT proximo.valor, 'segundo' FROM proximo
        RETURNING seq
      `);
      await b.query('COMMIT');
      segundoTerminou = true;
      return r2;
    })();

    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(segundoTerminou, false);
    const durante = await c.query('SELECT nome FROM teste_seq_lock ORDER BY seq');
    assert.equal(durante.rows.length, 0);

    await a.query('COMMIT');
    const r2 = await pendente;
    assert.equal(Number(r1.rows[0].seq), 1);
    assert.equal(Number(r2.rows[0].seq), 2);
    const depois = await c.query('SELECT seq, nome FROM teste_seq_lock ORDER BY seq');
    assert.deepEqual(depois.rows.map((row) => row.nome), ['primeiro', 'segundo']);
    const cursor = 1;
    const perdidos = await c.query('SELECT nome FROM teste_seq_lock WHERE seq > $1 AND seq < $2', [cursor, 2]);
    assert.equal(perdidos.rows.length, 0);
  } finally {
    await a.end();
    await b.end();
    await c.end();
  }
});
