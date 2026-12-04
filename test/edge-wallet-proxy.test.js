const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const worker = fs.readFileSync(path.join(root, "cloudflare", "tontrack-app-edge.mjs"), "utf8");
const config = fs.readFileSync(path.join(root, "wrangler-app.jsonc"), "utf8");

test("proxies only the CPU-heavy wallet aggregate while retaining edge APIs", () => {
  assert.match(worker, /if \(isHeavyRequest\(pathname, request\.method\)\) \{/);
  assert.match(worker, /HEAVY_GET_PATHS\.has\(pathname\) && method === "GET"/);
  assert.match(worker, /await proxyHeavyWalletImport\(request, env, ctx\)/);
  assert.match(worker, /return proxied \|\| nodeHandler\.fetch/);
  assert.doesNotMatch(worker, /pathname\.startsWith\("\/api\/"\).*proxyHeavyWalletImport/s);
});

test("sends gift and sticker discovery to the heavy origin, not the free-plan edge", () => {
  const paths = worker.match(/const HEAVY_GET_PATHS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(paths, "HEAVY_GET_PATHS must be declared");
  for (const route of ["/api/wallet", "/api/collectibles", "/api/nfts", "/api/gift-detail-data"]) assert.match(paths[1], new RegExp(`"${route.replace(/\//g, "\\/")}"`));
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

test("gift floor, stats and registry lookups are served by the heavy origin", () => {
  const prices = worker.match(/const HEAVY_PRICE_PATHS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(prices);
  for (const route of ["/api/gift-model-floors/bulk", "/api/gift-model-stats"]) assert.ok(prices[1].includes(`"${route}"`));
  assert.match(worker, /pathname\.startsWith\("\/api\/gift-registry\/"\)/);
});
