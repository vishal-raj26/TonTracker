const assert = require("node:assert/strict");
const test = require("node:test");
const { createGeckoTerminal } = require("../lib/geckoterminal");

const TOKEN = "EQtoken";
function fakeApi(calls) {
  return async (url) => {
    calls.push(url);
    if (url.endsWith(`/tokens/${TOKEN}/pools?page=1`)) {
      return { data: [
        { attributes: { address: "EQsmall", reserve_in_usd: "10" } },
        { attributes: { address: "EQdeep", reserve_in_usd: "5000" } },
      ] };
    }
    if (url.includes("/pools/EQdeep/ohlcv/hour?")) {
      return { data: { attributes: { ohlcv_list: [[1700003600, 1, 1, 1, 2.5, 9], [1700000000, 1, 1, 1, 2, 9], [1700007200, 1, 1, 1, 0, 9]] } } };
    }
    if (url.endsWith(`/tokens/${TOKEN}`)) {
      return { data: { attributes: { price_usd: "2.5", market_cap_usd: null, fdv_usd: "900", volume_usd: { h24: "120" }, total_reserve_in_usd: "5010" } } };
    }
    throw new Error(`unexpected ${url}`);
  };
}

test("token chart reads the deepest pool's candles in the token's own price, oldest first", async () => {
  const calls = [];
  const gecko = createGeckoTerminal({ fetchJson: fakeApi(calls) });
  const points = await gecko.tokenChart(TOKEN, "7d");
  assert.deepEqual(points, [{ timestamp: 1700000000000, price: 2 }, { timestamp: 1700003600000, price: 2.5 }]);
  assert.match(calls[1], /aggregate=1&limit=168&currency=usd&token=EQtoken/);
  await gecko.tokenChart(TOKEN, "7d");
  assert.equal(calls.filter((url) => url.includes("/pools?page=1")).length, 1, "the pool lookup is cached");
});

test("token info maps market stats and leaves missing numbers empty", async () => {
  const gecko = createGeckoTerminal({ fetchJson: fakeApi([]) });
  assert.deepEqual(await gecko.tokenInfo(TOKEN), { priceUsd: 2.5, marketCap: null, fdv: 900, volume24h: 120, liquidityUsd: 5010 });
});

test("calls stop before the free rate limit and resume after a minute", async () => {
  let clock = 0;
  const gecko = createGeckoTerminal({ fetchJson: fakeApi([]), now: () => clock });
  for (let index = 0; index < 25; index += 1) await gecko.tokenInfo(TOKEN);
  await assert.rejects(gecko.tokenInfo(TOKEN), /rate budget/);
  clock += 61_000;
  await gecko.tokenInfo(TOKEN);
});
