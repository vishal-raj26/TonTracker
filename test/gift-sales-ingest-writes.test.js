"use strict";
// D1's free plan allows 100k row writes a day. The sales worker re-sends the
// newest page of every collection each cycle, so re-sent sales must cost no
// writes and must not trigger cap pruning.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { sqliteD1 } = require("./fixtures/sqlite-d1");

function sale(id, overrides = {}) {
  return {
    saleId: id, collectionKey: "plushpepe", collectionName: "Plush Pepe", modelKey: "cozygalaxy", modelName: "Cozy Galaxy",
    backdropKey: "onyxblack", backdropName: "Onyx Black", symbolKey: "", symbolName: "", marketplace: "test", slug: "",
    giftId: "", giftNumber: 1, priceTon: 100, priceUsd: 0, tonUsdRate: 0, rateAt: "", originalPrice: 0,
    soldAt: "2026-11-01T00:00:00.000Z", giftUrl: "", ingestedAt: "2026-12-01T00:00:00.000Z", ...overrides,
  };
}

function freshDb() {
  const db = sqliteD1(fs.readFileSync("cloudflare/gift-sales-compact-schema.sql", "utf8"));
  db.sqlite.exec(fs.readFileSync("cloudflare/gift-sales-bounded-maintenance.sql", "utf8"));
  // Like real D1, a batched SELECT returns its rows.
  db.batch = async (statements) => {
    db.sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) {
        const sql = statement.sql || "";
        results.push(/^\s*SELECT/i.test(sql) ? await statement.all() : await statement.run());
      }
      db.sqlite.exec("COMMIT");
      return results;
    } catch (error) { db.sqlite.exec("ROLLBACK"); throw error; }
  };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const wrap = (statement) => ({ ...statement, sql, bind: (...values) => wrap(statement.bind(...values)) });
    return wrap(prepare(sql));
  };
  return db;
}

test("re-sending known sales writes nothing and skips pruning", async () => {
  const { writeCompactSales } = await import("../cloudflare/gift-registry-worker.mjs");
  const db = freshDb();
  const sales = [sale("s1"), sale("s2"), sale("s3")];
  assert.equal(await writeCompactSales(db, sales, 10), 3);
  db.queries.length = 0;
  assert.equal(await writeCompactSales(db, sales, 10), 0, "identical sales are not rewritten");
  assert.equal(db.queries.filter((q) => /DELETE FROM gift_sale_events/.test(q.sql)).length, 0, "no prune when nothing changed");
  db.sqlite.close();
});

test("a re-sent sale may still fill a missing historical USD rate, once", async () => {
  const { writeCompactSales } = await import("../cloudflare/gift-registry-worker.mjs");
  const db = freshDb();
  await writeCompactSales(db, [sale("s1")], 10);
  const withRate = sale("s1", { priceUsd: 500, tonUsdRate: 5, rateAt: "2026-11-01T00:00:00.000Z" });
  assert.equal(await writeCompactSales(db, [withRate], 10), 1);
  assert.equal(db.sqlite.prepare("SELECT price_usd_micros AS v FROM gift_sale_events WHERE sale_id='s1'").get().v, 500_000_000);
  assert.equal(await writeCompactSales(db, [withRate], 10), 0, "an already-filled rate is never rewritten");
  db.sqlite.close();
});
