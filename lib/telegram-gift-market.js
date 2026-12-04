"use strict";

// Reads Telegram's own gift resale market through a signed-in user session
// (MTProto, via mtcute). For one gift combination it finds the cheapest active
// listing priced in GRAM (TON), using payments.getResaleStarGifts filtered by
// the exact model and backdrop and sorted by price.
//
// `call` is the mtcute client's call(); `zeroLong` is Long.ZERO. Both are
// injected so the logic can be tested without Telegram.

const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const ATTRIBUTES_TTL_MS = 6 * 60 * 60 * 1000;

function nameKey(value = "") {
  return String(value || "").normalize("NFKC").trim().toLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ");
}

function tonFromNano(value) {
  const number = Number(typeof value === "object" && value !== null ? value.toString() : value);
  return Number.isFinite(number) && number > 0 ? number / 1e9 : 0;
}

// resell_amount is a list of StarsAmount; a GRAM-priced listing carries a
// starsTonAmount entry in nanoTON.
function listingPrices(gift = {}) {
  const amounts = Array.isArray(gift.resellAmount) ? gift.resellAmount : gift.resellAmount ? [gift.resellAmount] : [];
  let ton = 0;
  let stars = 0;
  for (const amount of amounts) {
    if (amount?._ === "starsTonAmount") ton = tonFromNano(amount.amount);
    if (amount?._ === "starsAmount") stars = Number(amount.amount?.toString?.() ?? amount.amount) || 0;
  }
  return { ton, stars };
}

function createTelegramGiftMarket({ call, zeroLong, now = Date.now }) {
  let catalog = null;
  const attributeCache = new Map();

  async function giftIdForCollection(collection) {
    if (!catalog || catalog.expiresAt < now()) {
      const result = await call({ _: "payments.getStarGifts", hash: 0 });
      const byName = new Map();
      for (const gift of result?.gifts || []) {
        if (gift?._ === "starGift" && gift.title) byName.set(nameKey(gift.title), gift.id);
      }
      catalog = { byName, expiresAt: now() + CATALOG_TTL_MS };
    }
    return catalog.byName.get(nameKey(collection)) || null;
  }

  async function attributesFor(giftId) {
    const cacheKey = String(giftId);
    const cached = attributeCache.get(cacheKey);
    if (cached && cached.expiresAt > now()) return cached;
    const result = await call({
      _: "payments.getResaleStarGifts",
      giftId,
      attributesHash: zeroLong,
      sortByPrice: true,
      offset: "",
      limit: 1,
    });
    const models = new Map();
    const backdrops = new Map();
    for (const attribute of result?.attributes || []) {
      if (attribute?._ === "starGiftAttributeModel" && attribute.document?.id !== undefined) {
        models.set(nameKey(attribute.name), attribute.document.id);
      }
      if (attribute?._ === "starGiftAttributeBackdrop") backdrops.set(nameKey(attribute.name), attribute.backdropId);
    }
    const value = { models, backdrops, expiresAt: now() + ATTRIBUTES_TTL_MS };
    attributeCache.set(cacheKey, value);
    return value;
  }

  // Returns { status, floorTon, floorStars, listedCount, listingId, listingUrl }.
  // status: "found" | "no-active-listing" | "unknown-collection" | "unknown-trait"
  async function exactFloor({ collection, model, backdrop }) {
    const empty = { floorTon: 0, floorStars: 0, listedCount: 0, listingId: "", listingUrl: "" };
    const giftId = await giftIdForCollection(collection);
    if (!giftId) return { status: "unknown-collection", ...empty };
    const { models, backdrops } = await attributesFor(giftId);
    const modelId = models.get(nameKey(model));
    const backdropId = backdrops.get(nameKey(backdrop));
    if (modelId === undefined || backdropId === undefined) return { status: "unknown-trait", ...empty };
    const result = await call({
      _: "payments.getResaleStarGifts",
      giftId,
      sortByPrice: true,
      attributes: [
        { _: "starGiftAttributeIdModel", documentId: modelId },
        { _: "starGiftAttributeIdBackdrop", backdropId },
      ],
      offset: "",
      limit: 20,
    });
    // Telegram sorts by Stars price, so check the whole page for the cheapest
    // GRAM-priced listing.
    let best = null;
    let cheapestStars = 0;
    for (const gift of result?.gifts || []) {
      if (gift?._ !== "starGiftUnique") continue;
      const { ton, stars } = listingPrices(gift);
      if (stars > 0 && (!cheapestStars || stars < cheapestStars)) cheapestStars = stars;
      if (ton > 0 && (!best || ton < best.ton)) best = { ton, slug: gift.slug || "" };
    }
    const listedCount = Math.max(0, Number(result?.count || 0));
    if (!best) return { status: "no-active-listing", ...empty, floorStars: cheapestStars, listedCount };
    return {
      status: "found",
      floorTon: best.ton,
      floorStars: cheapestStars,
      listedCount: Math.max(1, listedCount),
      listingId: best.slug,
      listingUrl: best.slug ? `https://t.me/nft/${best.slug}` : "",
    };
  }

  return { exactFloor };
}

module.exports = { createTelegramGiftMarket, listingPrices, nameKey };
