const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const worker = fs.readFileSync(path.join(root, "cloudflare", "tontrack-app-edge.mjs"), "utf8");
const config = fs.readFileSync(path.join(root, "wrangler-app.jsonc"), "utf8");



test("the edge sends the whole API to the heavy origin except Telegram Mini App routes", async () => {
  const source = worker
    .replace(/^import .*$/gm, "")
    .replace(/const nodeHandler = .*$/m, "")
    .replace(/export default \{[\s\S]*$/, "");
  const fn = new Function(`${source}; return { isHeavyRequest, staysOnEdge };`);
  const { isHeavyRequest, staysOnEdge } = fn();
  for (const route of ["/api/wallet", "/api/collectibles", "/api/nfts", "/api/gift-detail-data", "/api/gift-model-floors/bulk", "/api/gift-model-stats", "/api/gift-registry/combos", "/api/wallet/history-status", "/api/token-detail-data"]) {
    assert.equal(isHeavyRequest(route, "GET") || isHeavyRequest(route, "POST"), true, route);
  }
  for (const route of ["/api/telegram/webapp/assets", "/api/telegram/webapp/file"]) {
    assert.equal(staysOnEdge(route), true, route);
    assert.equal(isHeavyRequest(route, "POST"), false, route);
  }
  assert.equal(isHeavyRequest("/index.html", "GET"), false);
  assert.match(worker, /if \(incoming\.pathname !== "\/api\/wallet" \|\| !response\.ok\) return response;/);
});

test("strips out-of-scope identity assets from proxied wallet responses", () => {
  for (const key of ["dns", "usernames", "anonymousNumbers"]) assert.match(worker, new RegExp(`delete assets\\.${key};`));
  assert.match(worker, /payload\.summary\.totalUsd = Math\.max\(0, Number\(payload\.summary\.totalUsd \|\| 0\) - oldIdentityValue\)/);
  assert.doesNotMatch(worker, /dnsRuntime|usernameRuntime|warmValuationRuntimes/);
  assert.doesNotMatch(config, /VALUATION_READ_MODEL_URL|DNS_PORTFOLIO|USERNAME_/);
});

test("declares a stable heavy API origin", () => {
  assert.match(config, /"HEAVY_API_ORIGIN": "https:\/\/tontracker-production-ac6b9dd1\.up\.railway\.app"/);
});

test("server registry reads use the edge service binding instead of same-account workers.dev HTTP", () => {
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  assert.match(server, /function registryAwareFetch\(url, init\)/);
  assert.match(server, /globalThis\.__tontrackRegistryFetch/);
  assert.match(server, /const response = await registryAwareFetch\(url, \{/);
  assert.match(worker, /globalThis\.__tontrackRegistryFetch = env\.REGISTRY_SERVICE/);
});

