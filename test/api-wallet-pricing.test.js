// End-to-end API test: boots the real server with every outside service faked,
// loads a wallet that holds a Telegram gift, and checks the gift comes back
// priced from the gift registry. This is the behaviour users see, so it guards
// refactors of server.js that the source-text tests cannot.
const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

process.env.D1_REGISTRY_URL = "http://registry.test";
process.env.GIFT_SNAPSHOT_AUTORUN = "0";
process.env.REGISTRY_PRELOAD = "0";
process.env.DUNE_API_KEY = "";

const WALLET = "UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh";
const now = new Date().toISOString();
const giftNft = {
  address: `0:${"cd".repeat(32)}`,
  metadata: {
    name: "Plush Pepe #42",
    image: "https://nft.fragment.com/gift/plushpepe-42.webp",
    attributes: [
      { trait_type: "Model", value: "Cozy Galaxy" },
      { trait_type: "Backdrop", value: "Onyx Black" },
      { trait_type: "Symbol", value: "Moon" },
    ],
  },
  collection: { address: `0:${"ef".repeat(32)}`, name: "Plush Pepes" },
  owner: { address: WALLET },
};

const state = { registryUp: true, calls: [] };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url || input);
  state.calls.push(url);
  if (url.includes("coingecko.com")) return json({ "the-open-network": { usd: 5 } });
  if (url.includes("tonapi.io/v2/accounts/") && url.includes("/nfts")) return json({ nft_items: [giftNft] });
  if (url.startsWith("http://registry.test/")) {
    if (!state.registryUp) return json({ error: "down" }, 503);
    if (url.startsWith("http://registry.test/combos")) {
      return json({
        combinations: [{ collection: "Plush Pepes", model: "Cozy Galaxy", backdrop: "Onyx Black", floorTon: 1234, listedCount: 3, snapshotAt: now, source: "fixture" }],
        estimates: [],
        coverage: [],
      });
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

test("a wallet's Telegram gift is discovered and priced from the gift registry", async (t) => {
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const { status, body } = await get(port, `/api/collectibles?address=${WALLET}`);
  assert.equal(status, 200);
  assert.equal(body.gifts.length, 1, "the gift NFT is classified as a gift");
  const gift = body.gifts[0];
  assert.equal(gift.floorStatus, "priced");
  assert.equal(gift.floorTon, 1234, "the floor comes from the registry combination");
  assert.equal(gift.floorUsd, 1234 * 5, "USD uses the live TON rate");
  assert.ok(state.calls.some((url) => url.startsWith("http://registry.test/combos")), "the registry was asked for the exact combination");
});

test("when the gift registry is down the gift is shown without an invented price", async (t) => {
  const other = "UQCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqppe";
  state.registryUp = false;
  t.after(() => { state.registryUp = true; });
  if (!server.listening) await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const { status, body } = await get(port, `/api/collectibles?address=${other}`);
  assert.equal(status, 200);
  assert.equal(body.gifts.length, 1);
  const gift = body.gifts[0];
  assert.notEqual(gift.floorStatus, "priced");
  assert.ok(!(Number(gift.floorTon) > 0), "no floor is fabricated without registry data");
});
