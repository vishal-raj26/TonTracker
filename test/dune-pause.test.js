const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const server = fs.readFileSync(path.join(__dirname, "..", "lib", "dune-gift-stats.js"), "utf8");
const start = server.indexOf("let duneSuspendedUntil = 0;");
const end = server.indexOf("function duneSqlString");

test("Dune is paused for a day after a payment or auth failure and an hour after rate limiting", () => {
  let now = 1_000_000;
  const warnings = [];
  const context = { duneApiKey: "key", Date: { now: () => now }, console: { warn: (m) => warnings.push(m) } };
  vm.createContext(context);
  vm.runInContext(`${server.slice(start, end)}; this.api = { duneAvailable, noteDuneFailure };`, context);
  const { duneAvailable, noteDuneFailure } = context.api;
  assert.equal(duneAvailable(), true);
  noteDuneFailure(500);
  assert.equal(duneAvailable(), true, "server errors do not pause Dune");
  noteDuneFailure(402);
  assert.equal(duneAvailable(), false);
  noteDuneFailure(402);
  assert.equal(warnings.length, 1, "the pause is logged once, not every cycle");
  now += 24 * 60 * 60 * 1000;
  assert.equal(duneAvailable(), true);
  noteDuneFailure(429);
  now += 60 * 60 * 1000 - 1;
  assert.equal(duneAvailable(), false);
  now += 1;
  assert.equal(duneAvailable(), true);
});

test("every Dune call checks the pause and reports failures", () => {
  assert.equal((server.match(/noteDuneFailure\((?:executeResponse|response)\.status\)/g) || []).length, 3);
  assert.match(server, /if \(!duneAvailable\(\) \|\| !sql\.trim\(\)\) return \[\];/);
  assert.match(server, /if \(!duneAvailable\(\)\) return duneGiftCollectionStatsCache\.rows \|\| \[\];/);
});
