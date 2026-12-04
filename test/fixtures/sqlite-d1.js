"use strict";
const { DatabaseSync } = require("node:sqlite");

// A minimal in-memory stand-in for a Cloudflare D1 binding, for tests.
function sqliteD1(schema) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema);
  const queries = [];
  return { sqlite, queries, prepare(sql) {
    const build = (args = []) => ({ bind: (...values) => build(values),
      async all() { queries.push({ sql, args }); return { results: sqlite.prepare(sql).all(...args) }; },
      async first() { queries.push({ sql, args }); return sqlite.prepare(sql).get(...args) || null; },
      async run() { queries.push({ sql, args }); return { meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }; },
    });
    return build();
  }, async batch(statements) {
    sqlite.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
}

module.exports = { sqliteD1 };
