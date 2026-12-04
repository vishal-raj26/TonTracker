// End-to-end API test for the gift detail screen: boots the real server with
// every outside service faked and checks /api/gift-detail-data returns the
// registry floor and recent sales for the exact gift combination.
const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

process.env.D1_REGISTRY_URL = "http://registry.test";
process.env.GIFT_SNAPSHOT_AUTORUN = "0";
process.env.REGISTRY_PRELOAD = "0";
process.env.DUNE_API_KEY = "";

const now = new Date().toISOString();
const calls = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input) => {
  const url = String(input?.url || input);
  calls.push(url);
  if (url.includes("coingecko.com")) return json({ "the-open-network": { usd: 5 } });
  if (url.startsWith("http://registry.test/")) {
    if (url.startsWith("http://registry.test/combos")) {
      return json({
        combinations: [{ collection: "Plush Pepes", model: "Cozy Galaxy", backdrop: "Onyx Black", floorTon: 1234, listedCount: 3, snapshotAt: now, source: "fixture" }],
        estimates: [],
        coverage: [],
      });
    }
    if (url.startsWith("http://registry.test/combo?")) {
      return json({ collection: "Plush Pepes", model: "Cozy Galaxy", backdrop: "Onyx Black", floorTon: 1234, listedCount: 3, snapshotAt: now, source: "fixture" });
    }
    if (url.startsWith("http://registry.test/history?")) {
      return json([
        { snapshotAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(), floorTon: 1200 },
        { snapshotAt: new Date(Date.now() - 3600 * 1000).toISOString(), floorTon: 1234 },
      ]);
    }
    if (url.startsWith("http://registry.test/sales?")) {
      return json({ sales: [
        { saleId: "s1", priceTon: 1300, priceUsd: 6500, date: now, model: "Cozy Galaxy", backdrop: "Onyx Black", symbol: "Moon", mint: 42 },
        { saleId: "s2", priceTon: 999, date: now, model: "Other Model", backdrop: "Onyx Black" },
      ] });
    }
    return json({ combinations: [], collections: [], sales: [] });
  }
  return json({}, 404);
};

const { server } = require("../server.js");

function get(port, path) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${path}`, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(body) }));
    }).on("error", reject);
  });
}

test("gift detail rejects a request without the full gift combination", async (t) => {
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const { status, body } = await get(port, "/api/gift-detail-data?collectionName=Plush%20Pepes&model=Cozy%20Galaxy");
  assert.equal(status, 400);
  assert.match(body.error, /combination/i);
});

test("gift detail returns the registry floor for the exact combination", async (t) => {
  if (!server.listening) await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const query = new URLSearchParams({ collectionName: "Plush Pepes", model: "Cozy Galaxy", backdrop: "Onyx Black", symbol: "Moon" });
  const { status, body } = await get(port, `/api/gift-detail-data?${query}`);
  assert.equal(status, 200);
  assert.ok(!body.partial, `full response expected, got partial: ${JSON.stringify(body.partialSources)}`);
  assert.equal(Number(body.floor.floorTon), 1234, "the floor is the registry's exact-combination floor");
  assert.equal(body.sales.length, 1, "only sales of the same model and backdrop are shown");
  assert.equal(body.sales[0].priceTon, 1300);
  assert.equal(body.floorHistory.length, 2, "the registry floor history drives the chart");
  assert.equal(body.floorHistorySource, "tontrack-combo-registry");
});
