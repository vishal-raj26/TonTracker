const assert = require("node:assert/strict");
const test = require("node:test");

const NOW = Date.parse("2026-12-05T00:00:00Z");
const entry = (f, extra = {}) => ({ m: "Cozy Galaxy", b: "Onyx Black", f, l: 1, ...extra });

test("the lowest fresh floor across Thermos and Telegram Marketplace wins", async () => {
  const { mergeSourceBuckets } = await import("../cloudflare/gift-registry-worker.mjs");
  const rows = (telegramEntry) => [
    { source: "thermos", combinations_json: JSON.stringify({ "cozygalaxy:onyxblack": entry(1500, { l: 2 }) }) },
    { source: "telegram-marketplace", combinations_json: JSON.stringify({ "cozygalaxy:onyxblack": telegramEntry }) },
  ];
  const fresh = mergeSourceBuckets(rows(entry(1234, { p: "Telegram Marketplace", t: "2026-12-04T12:00:00Z" })), NOW);
  const [combo] = Object.values(fresh);
  assert.equal(combo.f, 1234);
  assert.equal(combo.p, "Telegram Marketplace");
  assert.equal(combo.l, 3, "listing counts add up across markets");

  const stale = Object.values(mergeSourceBuckets(rows(entry(900, { t: "2026-12-01T00:00:00Z" })), NOW))[0];
  assert.equal(stale.f, 1500, "a Telegram price older than 48 hours is ignored");
  const undated = Object.values(mergeSourceBuckets(rows(entry(900)), NOW))[0];
  assert.equal(undated.f, 1500, "entries from the retired scanner (no timestamp) are ignored");
});
