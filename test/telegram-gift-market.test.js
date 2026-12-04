const assert = require("node:assert/strict");
const test = require("node:test");
const { createTelegramGiftMarket, listingPrices } = require("../lib/telegram-gift-market");

const ZERO = { zero: true };
const ton = (value) => ({ _: "starsTonAmount", amount: BigInt(Math.round(value * 1e9)) });
const stars = (value) => ({ _: "starsAmount", amount: BigInt(value), nanos: 0 });

function fakeTelegram(listings, calls = []) {
  return async (request) => {
    calls.push(request);
    if (request._ === "payments.getStarGifts") {
      return { gifts: [{ _: "starGift", id: 111n, title: "Plush Pepe" }, { _: "starGift", id: 222n, title: "Toy Bear" }] };
    }
    if (request._ === "payments.getResaleStarGifts" && request.attributesHash === ZERO) {
      return { count: 50, gifts: [], attributes: [
        { _: "starGiftAttributeModel", name: "Cozy Galaxy", document: { id: 9001n } },
        { _: "starGiftAttributeBackdrop", name: "Onyx Black", backdropId: 7 },
        { _: "starGiftAttributePattern", name: "Moon", document: { id: 5n } },
      ] };
    }
    if (request._ === "payments.getResaleStarGifts") return listings;
    throw new Error(`unexpected ${request._}`);
  };
}

test("finds the cheapest GRAM-priced listing for the exact model and backdrop", async () => {
  const calls = [];
  const market = createTelegramGiftMarket({ zeroLong: ZERO, call: fakeTelegram({
    count: 3,
    gifts: [
      { _: "starGiftUnique", slug: "PlushPepe-9", resellAmount: [stars(900000)] },
      { _: "starGiftUnique", slug: "PlushPepe-42", resellAmount: [stars(950000), ton(1234.5)] },
      { _: "starGiftUnique", slug: "PlushPepe-7", resellAmount: [stars(990000), ton(1300)] },
    ],
  }, calls) });
  const result = await market.exactFloor({ collection: "plush pepe", model: "Cozy Galaxy", backdrop: "onyx black" });
  assert.deepEqual(result, {
    status: "found", floorTon: 1234.5, floorStars: 900000, listedCount: 3,
    listingId: "PlushPepe-42", listingUrl: "https://t.me/nft/PlushPepe-42",
  });
  const exact = calls.at(-1);
  assert.equal(exact.giftId, 111n);
  assert.equal(exact.sortByPrice, true);
  assert.deepEqual(exact.attributes, [
    { _: "starGiftAttributeIdModel", documentId: 9001n },
    { _: "starGiftAttributeIdBackdrop", backdropId: 7 },
  ]);
  await market.exactFloor({ collection: "Plush Pepe", model: "Cozy Galaxy", backdrop: "Onyx Black" });
  assert.equal(calls.filter((request) => request._ === "payments.getStarGifts").length, 1, "the gift catalogue is cached");
  assert.equal(calls.filter((request) => request.attributesHash === ZERO).length, 1, "trait ids are cached");
});

test("reports no listing, unknown collections and unknown traits without inventing a price", async () => {
  const market = createTelegramGiftMarket({ zeroLong: ZERO, call: fakeTelegram({ count: 1, gifts: [{ _: "starGiftUnique", slug: "x", resellAmount: [stars(5000)] }] }) });
  const starsOnly = await market.exactFloor({ collection: "Plush Pepe", model: "Cozy Galaxy", backdrop: "Onyx Black" });
  assert.equal(starsOnly.status, "no-active-listing");
  assert.equal(starsOnly.floorTon, 0);
  assert.equal(starsOnly.floorStars, 5000);
  assert.equal((await market.exactFloor({ collection: "Not A Gift", model: "a", backdrop: "b" })).status, "unknown-collection");
  assert.equal((await market.exactFloor({ collection: "Plush Pepe", model: "Missing", backdrop: "Onyx Black" })).status, "unknown-trait");
});

test("listing prices read GRAM in nanoTON and Stars", () => {
  assert.deepEqual(listingPrices({ resellAmount: [stars(100), ton(2.5)] }), { ton: 2.5, stars: 100 });
  assert.deepEqual(listingPrices({}), { ton: 0, stars: 0 });
});

const { floodWaitSeconds, runTelegramMarketScan } = require("../lib/telegram-market-scan");

test("a scan pass posts found and empty results and stops at a flood wait", async () => {
  const posted = [];
  const sleeps = [];
  const targets = [
    { collection: "Plush Pepe", model: "A", backdrop: "B" },
    { collection: "Plush Pepe", model: "C", backdrop: "D" },
    { collection: "Plush Pepe", model: "E", backdrop: "F" },
    { collection: "Plush Pepe", model: "G", backdrop: "H" },
  ];
  const summary = await runTelegramMarketScan({
    fetchTargets: async () => targets,
    exactFloor: async ({ model }) => {
      if (model === "A") return { status: "found", floorTon: 10, floorStars: 0, listedCount: 2, listingId: "x", listingUrl: "u" };
      if (model === "C") return { status: "no-active-listing", floorTon: 0, floorStars: 0, listedCount: 0, listingId: "", listingUrl: "" };
      throw new Error("FLOOD_WAIT_420");
    },
    postResult: async (result) => posted.push(result),
    sleep: async (ms) => sleeps.push(ms),
    intervalMs: 1500,
  });
  assert.deepEqual(summary, { targets: 4, found: 1, empty: 1, failed: 0, floodWaitSeconds: 420 });
  assert.equal(posted.length, 2);
  assert.equal(posted[0].floorTon, 10);
  assert.equal(posted[0].listedCount, 2);
  assert.equal(posted[1].listedCount, 0, "an empty result clears the stale Telegram price");
  assert.deepEqual(sleeps, [1500, 1500]);
  assert.equal(floodWaitSeconds(new Error("A wait of 30 seconds is required (FLOOD_WAIT_30)")), 30);
  assert.equal(floodWaitSeconds(new Error("other")), 0);
});
