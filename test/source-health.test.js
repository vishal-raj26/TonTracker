const assert = require("node:assert/strict");
const test = require("node:test");
const { PROBES, createSourceHealth } = require("../lib/source-health");

test("source health reports which providers answer and caches the result", async () => {
  let calls = 0;
  let clock = 1_000;
  const probes = [
    { name: "up", purpose: "x", url: "https://up.test/" },
    { name: "down", purpose: "x", url: "https://down.test/" },
    { name: "broken", purpose: "x", url: "https://broken.test/" },
  ];
  const fetchImpl = async (url) => {
    calls += 1;
    if (url.startsWith("https://broken")) throw new Error("ECONNREFUSED");
    return new Response(url.startsWith("https://up") ? "{\"ok\":true}" : "gone", { status: url.startsWith("https://up") ? 200 : 410 });
  };
  const health = createSourceHealth({ fetchImpl, probes, now: () => clock });
  const first = await health.check();
  assert.equal(first.up, 1);
  assert.deepEqual(first.down, ["down", "broken"]);
  assert.equal(first.results[2].error, "ECONNREFUSED");
  await health.check();
  assert.equal(calls, 3, "a second check within five minutes is served from cache");
  clock += 6 * 60 * 1000;
  await health.check();
  assert.equal(calls, 6);
});

test("every probe is a plain read with a name and purpose", () => {
  const names = new Set();
  for (const probe of PROBES) {
    assert.ok(probe.name && probe.purpose && /^https:\/\//.test(probe.url), probe.name);
    assert.ok(!names.has(probe.name), `duplicate ${probe.name}`);
    names.add(probe.name);
  }
});
