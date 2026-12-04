"use strict";

// Gift and sticker detail screens: exact-combination sales from several markets,
// floor history, model/collection stats and the resilient composite detail response.

function createGiftDetail({ cachedMapValue, canonicalAddressKey, d1GiftComboFloor, d1GiftComboHistory, d1GiftSales, externalJson, filterGiftHistoryRange, getgemsGraphql, giftCollectionStatsSnapshotForPairs, giftModelStatsSnapshotForPairs, giftSnapshotKey, jettonAddressKey, marketJson, marketSourceLabel, nanoToTon, nanoTon, normalizeStickerKey, sameAddress, setCachedMapValue, settleWithin, stickersToolsMarketStats, thermosStickerCollectionDetails, tonApi, tonCenterJson, tonUsdRate }) {
  const GIFT_DETAIL_RESPONSE_FRESH_MS = 5 * 60 * 1000;
  const GIFT_DETAIL_RESPONSE_STALE_MS = 24 * 60 * 60 * 1000;
  const collectibleSalesCache = new Map();
  const collectibleSalesWarningKeys = new Set();
  const giftDetailResponseCache = new Map();
  const giftDetailResponseRequests = new Map();
  const nftHistoryCache = new Map();
  const portalsApiBase = String(process.env.PORTALS_API_BASE || "https://portals-market.com/api").replace(/\/+$/, "");
  const portalsAuthData = String(process.env.PORTALS_AUTH_DATA || process.env.PORTALS_TMA_AUTH || "");
  const tonnelAuthData = String(process.env.TONNEL_AUTH_DATA || process.env.TONNEL_AUTH || "");
  async function stickerDetailIntel({ collectionId = "", characterId = "", characterName = "" } = {}) {
    const collectionKey = String(collectionId || "").trim();
    if (!collectionKey) return {};
    const [detailsResult, marketResult] = await Promise.allSettled([
      thermosStickerCollectionDetails(collectionKey),
      stickersToolsMarketStats(),
    ]);
    const details = detailsResult.status === "fulfilled" ? detailsResult.value : {};
    const collection = details?.collection || {};
    const characters = Array.isArray(details?.characters) ? details.characters : [];
    const wantedName = normalizeStickerKey(characterName);
    const character = characters.find((item) => String(item?.id || "") === String(characterId || ""))
      || characters.find((item) => wantedName && normalizeStickerKey(item?.name) === wantedName)
      || null;
    const collections = marketResult.status === "fulfilled" ? marketResult.value : {};
    const marketCollection = collections?.[collectionKey] || null;
    const marketSticker = marketCollection?.stickers?.[String(character?.id || characterId || "")] || null;
    const supply = marketSticker?.supply || {};
    const current = marketSticker?.current || {};
    const day = marketSticker?.["24h"] || {};
    const week = marketSticker?.["7d"] || {};
    const month = marketSticker?.["30d"] || {};
    const media = Array.isArray(collection?.media) ? collection.media : [];
    const emojiSet = [...new Set((character?.stickers || []).flatMap((sticker) => Array.isArray(sticker?.emojis) ? sticker.emojis : []))].slice(0, 16);
    return {
      about: {
        creator: collection?.creator?.name || "",
        description: character?.description || collection?.description || "",
        official: Array.isArray(collection?.badges) && collection.badges.includes("official"),
        socialLinks: Array.isArray(collection?.creator?.social_links) ? collection.creator.social_links : [],
        logoUrl: String(media.find((item) => item?.type === "logo")?.url || ""),
        coverUrl: String(media.find((item) => item?.type === "cover")?.url || ""),
        emojiSet,
        stickerCount: Array.isArray(character?.stickers) ? character.stickers.length : 0,
      },
      supply: {
        initial: Number(supply.initial || 0),
        current: Number(supply.current || character?.supply || 0),
        burned: Number(supply.burned || 0),
        sold: Number(supply.sold || 0),
        remaining: Number(supply.left || 0),
      },
      market: {
        totalTrades: Number(marketSticker?.trades || 0),
        uniqueTraders: Number(marketSticker?.unique_trades || 0),
        medianTon: Number(current?.price?.median?.ton || 0),
        medianUsd: Number(current?.price?.median?.usd || 0),
        volume24hTon: Number(day?.volume?.ton || 0),
        volume7dTon: Number(week?.volume?.ton || 0),
        volume30dTon: Number(month?.volume?.ton || 0),
        trades24h: Number(day?.trades || 0),
        trades7d: Number(week?.trades || 0),
        trades30d: Number(month?.trades || 0),
        initialPriceUsd: Number(marketSticker?.init_price_usd || 0),
        initialPriceTon: Number(marketSticker?.init_price_ton || 0),
        releaseAt: String(marketSticker?.release_time || marketCollection?.release_time || ""),
        issuer: String(marketSticker?.issuer || marketCollection?.issuer || ""),
        royaltiesTon: Number(current?.royalties?.ton || 0),
      },
    };
  }

  function normalizeCollectibleAlias(value = "") {
    const text = String(value || "").toLowerCase().trim();
    if (!text) return "";
    return text
      .replace(/&/g, "and")
      .replace(/bunnies/g, "bunny")
      .replace(/ies\b/g, "y")
      .replace(/s\b/g, "")
      .replace(/[^a-z0-9]+/g, "");
  }

  function collectibleAliasKeys(aliases = []) {
    return [...new Set((aliases || []).map(normalizeCollectibleAlias).filter(Boolean))];
  }

  function collectibleAliasMatches(aliases = [], ...values) {
    const keys = collectibleAliasKeys(aliases);
    return values.some((value) => {
      const current = normalizeCollectibleAlias(value);
      return current && keys.includes(current);
    });
  }

  function collectibleAliasIncludes(aliases = [], ...values) {
    const keys = collectibleAliasKeys(aliases);
    return values.some((value) => {
      const current = normalizeCollectibleAlias(value);
      return current && keys.some((key) => key.includes(current) || current.includes(key));
    });
  }

  function giftTraitLookup(attributes = []) {
    const find = (label) => {
      const match = (attributes || []).find((trait) => String(trait?.label || trait?.trait_type || "").toLowerCase() === label);
      return String(match?.value || "").trim();
    };
    return {
      model: find("model"),
      backdrop: find("backdrop"),
      symbol: find("symbol"),
    };
  }

  function warnCollectibleSalesOnce(key = "", message = "") {
    if (!key || collectibleSalesWarningKeys.has(key)) return;
    collectibleSalesWarningKeys.add(key);
    console.warn(message);
  }

  function giftCollectionName(collectionObject = {}, aliases = []) {
    const direct = [collectionObject.name, collectionObject.title, collectionObject.item]
      .map((value) => String(value || "").trim())
      .find((value) => value && !/^[-\w]{40,}$/.test(value) && !value.includes(":"));
    if (direct) return direct;
    return aliases
      .map((value) => String(value || "").trim())
      .find((value) => value && !value.includes(":") && value.length < 80) || "";
  }

  function giftCollectionNameVariants(collectionObject = {}, aliases = []) {
    const primary = giftCollectionName(collectionObject, aliases);
    return [...new Set([
      primary,
      ...aliases,
      primary.replace(/s$/i, ""),
      primary ? `${primary}s` : "",
    ].map((value) => String(value || "").trim()).filter((value) => value && !value.includes(":") && value.length < 80))].slice(0, 4);
  }

  function rawTraitFilterFromAttributes(traits = "") {
    try {
      const parsed = JSON.parse(traits || "null");
      if (!Array.isArray(parsed)) return null;
      const byName = new Map(parsed.map((trait) => [
        String(trait.label || trait.trait_type || "").toLowerCase(),
        String(trait.value || "").trim(),
      ]));
      return {
        model: byName.get("model") || "",
        backdrop: byName.get("backdrop") || "",
        symbol: byName.get("symbol") || "",
      };
    } catch {
      return null;
    }
  }

  function traitComparable(value = "") {
    return normalizeCollectibleAlias(String(value || "").replace(/\s*\([^)]*\)\s*$/g, ""));
  }

  function saleTraitValue(row = {}, keys = []) {
    for (const key of keys) {
      const direct = row?.[key];
      if (direct !== undefined && direct !== null && String(direct).trim()) return String(direct).trim();
    }
    const traitBuckets = [
      row?.traits,
      row?.attributes,
      row?.metadata?.attributes,
      row?.metadata?.traits,
      row?.gift?.traits,
      row?.gift?.attributes,
      row?.gift?.metadata?.attributes,
      row?.nft?.traits,
      row?.nft?.attributes,
      row?.item?.traits,
      row?.item?.attributes,
    ];
    for (const traits of traitBuckets) {
      if (!Array.isArray(traits)) continue;
      for (const trait of traits) {
        const label = String(trait?.label || trait?.trait_type || trait?.traitType || trait?.type || trait?.name || "").toLowerCase();
        if (keys.some((key) => label.includes(key.replace(/name$/i, "").toLowerCase()))) {
          return String(trait?.value || trait?.trait_value || trait?.traitValue || trait?.text || "").trim();
        }
      }
    }
    const nested = row?.properties || row?.params || row?.details || row?.gift?.properties || row?.nft?.properties || {};
    if (nested && typeof nested === "object") {
      for (const key of keys) {
        const compactKey = key.replace(/name$/i, "");
        const value = nested[key] || nested[compactKey] || nested[compactKey.toLowerCase()];
        if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
      }
    }
    return "";
  }

  function exactSaleRowsFromPayload(payload, tonRate = 0, source = "", traitFilter = null) {
    const requiredModel = traitComparable(traitFilter?.model || "");
    const requiredBackdrop = traitComparable(traitFilter?.backdrop || "");
    const requiredSymbol = traitComparable(traitFilter?.symbol || "");
    return walkObjects(payload, 1800)
      .filter((row) => row && typeof row === "object")
      .map((row) => {
        const gift = row.gift || row.nft || row.item || row;
        const model = saleTraitValue(gift, ["modelName", "model_name", "model", "character"])
          || saleTraitValue(row, ["modelName", "model_name", "model", "character"]);
        const backdrop = saleTraitValue(gift, ["backdropName", "backdrop_name", "backdrop"])
          || saleTraitValue(row, ["backdropName", "backdrop_name", "backdrop"]);
        const symbol = saleTraitValue(gift, ["symbolName", "symbol_name", "patternName", "pattern_name", "symbol"])
          || saleTraitValue(row, ["symbolName", "symbol_name", "patternName", "pattern_name", "symbol"]);
        if (requiredModel && traitComparable(model) !== requiredModel) return null;
        if (requiredBackdrop && traitComparable(backdrop) !== requiredBackdrop) return null;
        if (requiredSymbol && symbol && traitComparable(symbol) !== requiredSymbol) return null;
        const priceTon = xgiftTonValue(
          row?.priceTon,
          row?.price_ton,
          row?.price,
          row?.amount,
          row?.salePrice,
          row?.sale_price,
          row?.value,
          row?.payload?.price,
          gift?.price,
          gift?.salePrice
        );
        const priceUsd = pickPositive(
          Number(row?.priceUsd || 0),
          Number(row?.price_usd || 0),
          priceTon > 0 && tonRate > 0 ? priceTon * tonRate : 0
        );
        const date = row?.timestamp || row?.time || row?.date || row?.createdAt || row?.created_at || row?.soldAt || row?.sold_at;
        if (!(priceTon > 0 || priceUsd > 0) || !date) return null;
        return {
          priceTon: priceTon || (tonRate > 0 ? priceUsd / tonRate : 0),
          priceUsd: priceUsd || (priceTon * tonRate),
          date: typeof date === "number" ? new Date(date > 1e12 ? date : date * 1000).toISOString() : date,
          marketplace: marketSourceLabel(row?.market || row?.marketplace || row?.source || source),
          buyer: row?.buyer || row?.buyerAddress || row?.to || "",
          seller: row?.seller || row?.sellerAddress || row?.from || "",
          mint: Number(gift?.number || gift?.giftNumber || gift?.gift_id || row?.gift_id || 0),
          model,
          backdrop,
          symbol,
          exact: Boolean(requiredModel && requiredBackdrop),
        };
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())
      .slice(0, 5);
  }

  function uniqueSales(rows = []) {
    const seen = new Set();
    return (rows || []).filter((sale) => {
      const key = [
        sale.marketplace || "",
        sale.date || "",
        Number(sale.priceTon || 0).toFixed(6),
        sale.mint || "",
        sale.model || "",
        sale.backdrop || "",
      ].join("|");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function tonnelTraitRegex(value = "") {
    const escaped = String(value || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return escaped ? { "$regex": `^${escaped}( \\(|$)` } : undefined;
  }

  async function tonnelExactComboSales(collectionNames = [], traitFilter = null, tonRate = 0) {
    if (!tonnelAuthData) {
      warnCollectibleSalesOnce("tonnel-auth-missing", "[sales] Tonnel exact sale history skipped: TONNEL_AUTH_DATA is not set");
      return [];
    }
    if (!traitFilter?.model || !traitFilter?.backdrop) return [];
    const rows = [];
    for (const collectionName of (Array.isArray(collectionNames) ? collectionNames : [collectionNames]).filter(Boolean)) {
      const filter = {
        gift_name: collectionName,
        model: tonnelTraitRegex(traitFilter.model),
        backdrop: tonnelTraitRegex(traitFilter.backdrop),
      };
      Object.keys(filter).forEach((key) => filter[key] === undefined && delete filter[key]);
      const pages = Math.max(1, Math.min(3, Number(process.env.TONNEL_SALE_HISTORY_PAGES || 2)));
      for (let page = 1; page <= pages; page += 1) {
        const payload = await marketJson("https://gifts2.tonnel.network/api/saleHistory", {
          method: "POST",
          headers: { origin: "https://market.tonnel.network", referer: "https://market.tonnel.network/" },
          body: {
            authData: tonnelAuthData,
            page,
            limit: 20,
            type: "ALL",
            filter,
            sort: { timestamp: -1, gift_id: -1 },
          },
        }, 6500);
        rows.push(...exactSaleRowsFromPayload(payload, tonRate, "Tonnel", traitFilter));
      }
    }
    return uniqueSales(rows).sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime()).slice(0, 5);
  }

  async function portalsExactComboSales(collectionNames = [], traitFilter = null, tonRate = 0) {
    if (!portalsAuthData) {
      warnCollectibleSalesOnce("portals-auth-missing", "[sales] Portals exact sale history skipped: PORTALS_AUTH_DATA is not set");
      return [];
    }
    if (!traitFilter?.model || !traitFilter?.backdrop) return [];
    const rows = [];
    for (const collectionName of (Array.isArray(collectionNames) ? collectionNames : [collectionNames]).filter(Boolean)) {
      const pages = Math.max(1, Math.min(3, Number(process.env.PORTALS_SALE_HISTORY_PAGES || 2)));
      for (let page = 0; page < pages; page += 1) {
        const params = new URLSearchParams({
          offset: String(page * 20),
          limit: "20",
          sort_by: "latest",
          action_types: "buy",
          filter_by_collections: collectionName,
          filter_by_models: traitFilter.model,
          filter_by_backdrops: traitFilter.backdrop,
        });
        const payload = await marketJson(`${portalsApiBase}/market/actions/?${params.toString()}`, {
          headers: {
            authorization: portalsAuthData.startsWith("tma ") ? portalsAuthData : `tma ${portalsAuthData}`,
            origin: "https://portals-market.com",
            referer: "https://portals-market.com/",
          },
        }, 6500);
        rows.push(...exactSaleRowsFromPayload(payload, tonRate, "Portals", traitFilter));
      }
    }
    return uniqueSales(rows).sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime()).slice(0, 5);
  }

  async function seeTgJson(pathname, params = {}, tgauth = "", timeoutMs = 3500) {
    const query = new URLSearchParams();
    Object.entries(params || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === "") return;
      query.set(key, String(value));
    });
    if (tgauth) query.set("tgauth", tgauth);
    const suffix = query.toString() ? `?${query.toString()}` : "";
    try {
      return await externalJson(`https://poso.see.tg${pathname}${suffix}`, timeoutMs);
    } catch (error) {
      if (/tgauth required/i.test(String(error.message || ""))) return null;
      throw error;
    }
  }

  function seeTgItems(payload) {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    return payload.items || payload.data || payload.rows || payload.result || [];
  }

  function numberAtPath(object, path) {
    const value = String(path || "").split(".").reduce((current, key) => current?.[key], object);
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function textAtPath(object, path) {
    const value = String(path || "").split(".").reduce((current, key) => current?.[key], object);
    return String(value || "").trim();
  }

  function walkObjects(root, max = 1200) {
    const queue = [root];
    const seen = new Set();
    const objects = [];
    while (queue.length && objects.length < max) {
      const item = queue.shift();
      if (!item || typeof item !== "object" || seen.has(item)) continue;
      seen.add(item);
      objects.push(item);
      if (Array.isArray(item)) item.forEach((child) => queue.push(child));
      else Object.values(item).forEach((child) => queue.push(child));
    }
    return objects;
  }

  function scoreSeeGiftRow(row, aliases = [], traits = {}) {
    const nameScore = collectibleAliasMatches(aliases, row?.title, row?.name, row?.slug) ? 5
      : collectibleAliasIncludes(aliases, row?.title, row?.name, row?.slug) ? 3 : 0;
    const modelScore = traits.model && normalizeCollectibleAlias(row?.model_name) === normalizeCollectibleAlias(traits.model) ? 3 : 0;
    const backdropScore = traits.backdrop && normalizeCollectibleAlias(row?.backdrop_name) === normalizeCollectibleAlias(traits.backdrop) ? 2 : 0;
    const symbolScore = traits.symbol && normalizeCollectibleAlias(row?.pattern_name || row?.symbol_name) === normalizeCollectibleAlias(traits.symbol) ? 1 : 0;
    return nameScore + modelScore + backdropScore + symbolScore;
  }

  async function seeGiftContext({ aliases = [], itemName = "", collectionName = "", attributes = [], tgauth = "" } = {}) {
    if (!tgauth) return null;
    const traits = giftTraitLookup(attributes);
    const queries = [
      itemName ? { title: itemName, limit: 10 } : null,
      collectionName && collectionName !== itemName ? { title: collectionName, limit: 10 } : null,
    ].filter(Boolean);
    const rows = [];
    for (const params of queries) {
      try {
        rows.push(...seeTgItems(await seeTgJson("/api/gifts", params, tgauth)));
      } catch {}
    }
    if (!rows.length) return null;
    return rows
      .map((row) => ({ row, score: scoreSeeGiftRow(row, aliases, traits) }))
      .sort((a, b) => b.score - a.score)[0]?.row || null;
  }

  function xgiftTonValue(...values) {
    for (const value of values) {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) continue;
      return number > 1e6 ? number / 1e9 : number;
    }
    return 0;
  }

  function seeHistorySales(payload, tonRate = 0, traits = {}) {
    const rows = seeTgItems(payload);
    return rows.map((row) => {
      const priceTon = pickPositive(
        numberAtPath(row, "price.ton"),
        numberAtPath(row, "ton"),
        nanoToTon(numberAtPath(row, "nanoton")),
        nanoToTon(numberAtPath(row, "price.nanoton"))
      );
      if (priceTon <= 0) return null;
      return {
        priceTon,
        priceUsd: priceTon * tonRate,
        date: row.seen_at || row.updated_at || row.date || row.timestamp || "",
        marketplace: marketSourceLabel(row.market || row.marketplace || row.source || "see.tg"),
        buyer: row.owner?.username || row.owner?.name || row.owner_id || "",
        seller: row.prev_owner?.username || row.prev_owner?.name || row.prev_owner_id || "",
        mint: Number(row.num || row.number || 0),
        model: row.model_name || traits.model || "",
        backdrop: row.backdrop_name || traits.backdrop || "",
        symbol: row.pattern_name || row.symbol_name || traits.symbol || "",
        exact: Boolean(traits.model && traits.backdrop && (row.model_name || traits.model) && (row.backdrop_name || traits.backdrop)),
      };
    }).filter(Boolean).slice(0, 5);
  }

  function pickPositive(...values) {
    for (const value of values) {
      const number = Number(value);
      if (Number.isFinite(number) && number > 0) return number;
    }
    return 0;
  }

  function pickText(...values) {
    for (const value of values) {
      const text = String(value || "").trim();
      if (text) return text;
    }
    return "";
  }

  async function collectibleSales(collection, traits = "") {
    const collectionObject = typeof collection === "object" ? collection : {};
    const collectionKey = typeof collection === "object"
      ? [collection.address, collection.name, collection.item, collection.title].filter(Boolean).join("|")
      : String(collection || "");
    const key = `kind:${String(collectionObject.kind || "collectible").toLowerCase()}:${collectionKey}:${traits}`;
    const cached = cachedMapValue(collectibleSalesCache, key);
    if (cached) return cached;
    const tonRate = await tonUsdRate();
    const aliases = typeof collection === "object"
      ? [collection.address, collection.name, collection.item, collection.title].filter(Boolean)
      : [collection].filter(Boolean);
    const rawTraitFilter = rawTraitFilterFromAttributes(traits);
    const traitFilter = rawTraitFilter ? {
      model: String(rawTraitFilter.model || "").trim().toLowerCase(),
      backdrop: String(rawTraitFilter.backdrop || "").trim().toLowerCase(),
      symbol: String(rawTraitFilter.symbol || "").trim().toLowerCase(),
    } : null;
    const matchesTraits = (gift = {}) => {
      if (!traitFilter) return true;
      const modelOk = !traitFilter.model || String(gift.modelName || gift.modelTitle || "").trim().toLowerCase() === traitFilter.model;
      const backdropOk = !traitFilter.backdrop || String(gift.backdropName || "").trim().toLowerCase() === traitFilter.backdrop;
      const symbolOk = !traitFilter.symbol || String(gift.symbolName || "").trim().toLowerCase() === traitFilter.symbol;
      return modelOk && backdropOk && symbolOk;
    };
    const exactCollectionNames = giftCollectionNameVariants(collectionObject, aliases);
    if (collectionObject.kind === "gift" && rawTraitFilter?.model && rawTraitFilter?.backdrop) {
      const registryRows = await d1GiftSales(
        exactCollectionNames[0] || collectionObject.name || collectionObject.item || "",
        rawTraitFilter.model,
        rawTraitFilter.backdrop,
        rawTraitFilter.symbol,
        10,
      );
      return setCachedMapValue(collectibleSalesCache, key, registryRows, registryRows.length ? 5 * 60 * 1000 : 60 * 1000);
    }
    if (rawTraitFilter?.model && rawTraitFilter?.backdrop) {
      const settled = await Promise.allSettled([
        tonnelExactComboSales(exactCollectionNames, rawTraitFilter, tonRate),
        portalsExactComboSales(exactCollectionNames, rawTraitFilter, tonRate),
      ]);
      const exactRows = settled.flatMap((result, index) => {
        if (result.status === "fulfilled") return Array.isArray(result.value) ? result.value : [];
        warnCollectibleSalesOnce(`exact-sales-${index}-${result.reason?.message || "failed"}`, `[sales] exact sale history source failed: ${result.reason?.message || result.reason}`);
        return [];
      }).sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime()).slice(0, 5);
      if (exactRows.length) return setCachedMapValue(collectibleSalesCache, key, exactRows, 3 * 60 * 1000);
    }
    if (collectionObject.kind === "gift" && collectionObject.tgauth) {
      try {
        const seeGift = await seeGiftContext({
          aliases,
          itemName: collectionObject.item || "",
          collectionName: collectionObject.name || "",
          attributes: traitFilter ? [
            { label: "Model", value: traitFilter.model },
            { label: "Backdrop", value: traitFilter.backdrop },
            { label: "Symbol", value: traitFilter.symbol },
          ].filter((trait) => trait.value) : [],
          tgauth: collectionObject.tgauth,
        });
        if (seeGift?.gift_id) {
          const historyPayload = await seeTgJson("/api/history", {
            gift_id: seeGift.gift_id,
            limit: 10,
            order: "desc",
          }, collectionObject.tgauth);
          const seeRows = seeHistorySales(historyPayload, tonRate, traitFilter || {});
          if (seeRows.length) return setCachedMapValue(collectibleSalesCache, key, seeRows, 3 * 60 * 1000);
        }
      } catch {}
    }
    if (collectionObject.kind !== "sticker") try {
      const feed = await marketJson("https://api.tgmrkt.io/api/v1/feed", { method: "POST", body: { count: 40, cursor: "" } }, 7000);
      const rows = (feed.items || [])
        .filter((item) => String(item.type || "").toLowerCase() === "sale")
        .filter((item) => collectibleAliasMatches(aliases, item.gift?.collectionTitle, item.gift?.collectionName, item.gift?.title, item.gift?.name) || collectibleAliasIncludes(aliases, item.gift?.collectionTitle, item.gift?.collectionName, item.gift?.title, item.gift?.name))
        .filter((item) => matchesTraits(item.gift || {}))
        .slice(0, 5)
        .map((item) => {
          const ton = nanoTon(item.price || item.offer?.price || item.gift?.salePrice);
          return {
            priceTon: ton,
            priceUsd: ton * tonRate,
            date: item.createdAt || item.date || item.gift?.receivedDate,
            marketplace: "MRKT",
            buyer: item.buyer,
            seller: item.seller,
            mint: Number(item.gift?.number || 0),
            model: item.gift?.modelName || "",
            backdrop: item.gift?.backdropName || "",
            symbol: item.gift?.symbolName || "",
          };
        });
      if (rows.length) return setCachedMapValue(collectibleSalesCache, key, rows, 3 * 60 * 1000);
    } catch {}
    const query = `query CollectionSales($address: String!) {
      sales(collectionAddress: $address, first: 5) {
        edges { node { price timestamp marketplace buyer seller } }
        items { price timestamp marketplace buyer seller }
      }
    }`;
    try {
      const payload = await getgemsGraphql(query, { address: collectionObject.address || collectionKey });
      const root = payload?.data?.sales;
      const rows = root?.edges?.map((edge) => edge.node) || root?.items || [];
      return setCachedMapValue(collectibleSalesCache, key, rows.slice(0, 5).map((sale) => {
        const ton = Number(sale.price || 0) / (Number(sale.price || 0) > 1e6 ? 1e9 : 1);
        return { priceTon: ton, priceUsd: ton * tonRate, date: sale.timestamp, marketplace: sale.marketplace || "Getgems", buyer: sale.buyer, seller: sale.seller, mint: 0, model: "", backdrop: "", symbol: "" };
      }), 3 * 60 * 1000);
    } catch (error) {
      return setCachedMapValue(collectibleSalesCache, key, [], 60 * 1000);
    }
  }

  async function accountNftHistory(address) {
    const key = `${canonicalAddressKey(address)}:nft-history-v1`;
    const cached = cachedMapValue(nftHistoryCache, key);
    if (cached) return cached;
    try {
      const payload = await tonApi(`/accounts/${encodeURIComponent(address)}/nfts/history?limit=200`);
      const operations = Array.isArray(payload?.operations) ? payload.operations : [];
      return setCachedMapValue(nftHistoryCache, key, operations, 5 * 60 * 1000);
    } catch (error) {
      return setCachedMapValue(nftHistoryCache, key, [], 60 * 1000);
    }
  }

  function normalizeNftActivityRow(row = {}, walletAddress = "") {
    const timestamp = Number(row.utime || row.timestamp || row.time || row.created_at || 0);
    const source = row.source || row.from || row.sender || row.old_owner || row.prev_owner || row.previous_owner || {};
    const destination = row.destination || row.to || row.recipient || row.new_owner || row.owner || {};
    const sourceAddress = typeof source === "string" ? source : (source.address || source.account || source.wallet || "");
    const destinationAddress = typeof destination === "string" ? destination : (destination.address || destination.account || destination.wallet || "");
    const type = String(row.type || row.action || row.event_type || "transfer");
    return {
      type: /sale|purchase|auction/i.test(type) ? "sale" : "transfer",
      timestamp: timestamp > 1000000000000 ? timestamp : (timestamp > 0 ? timestamp * 1000 : 0),
      sourceAddress,
      destinationAddress,
      direction: sameAddress(destinationAddress, walletAddress) ? "in" : (sameAddress(sourceAddress, walletAddress) ? "out" : ""),
      txHash: row.transaction_hash || row.tx_hash || row.hash || row.trace_id || "",
    };
  }

  async function nftItemActivity(nftAddress = "", walletAddress = "") {
    if (!nftAddress) return { source: "", transfers: [], transferCount: 0, lastActivityAt: "", firstSeenAt: "" };
    const key = `item:${jettonAddressKey(nftAddress)}:${canonicalAddressKey(walletAddress)}:activity-v1`;
    const cached = cachedMapValue(nftHistoryCache, key);
    if (cached) return cached;
    const rows = [];
    try {
      const params = new URLSearchParams({ address: nftAddress, limit: "100", offset: "0" });
      const payload = await tonCenterJson(`/nft/transfers?${params}`, 4500);
      const events = Array.isArray(payload?.nft_transfers) ? payload.nft_transfers
        : Array.isArray(payload?.transfers) ? payload.transfers
          : Array.isArray(payload) ? payload : [];
      rows.push(...events.map((row) => normalizeNftActivityRow(row, walletAddress)));
    } catch {
      // Keep wallet-history fallback below.
    }
    if (!rows.length && walletAddress) {
      const operations = await accountNftHistory(walletAddress);
      rows.push(...operations
        .filter((operation) => sameAddress(operation?.item?.address || operation?.nft?.address || operation?.address, nftAddress))
        .map((operation) => normalizeNftActivityRow(operation, walletAddress)));
    }
    const transfers = rows
      .filter((row) => row.timestamp > 0)
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 10);
    const value = {
      source: rows.length ? "indexed-nft-events" : "",
      transfers,
      transferCount: transfers.length,
      lastActivityAt: transfers[0]?.timestamp ? new Date(transfers[0].timestamp).toISOString() : "",
      firstSeenAt: transfers[transfers.length - 1]?.timestamp ? new Date(transfers[transfers.length - 1].timestamp).toISOString() : "",
    };
    return setCachedMapValue(nftHistoryCache, key, value, rows.length ? 5 * 60 * 1000 : 60 * 1000);
  }

  function attrPercent(attr = {}) {
    const perMille = Number(attr?.rarity_per_mille ?? attr?.rarityPermille ?? attr?.rarityPerMille ?? NaN);
    if (Number.isFinite(perMille) && perMille > 0) return perMille / 10;
    const raw = String(attr?.rarity || attr?.percent || "");
    const match = raw.match(/([\d.]+)\s*%/);
    return match ? Number(match[1]) : null;
  }

  function estimatedGiftCombo(attributes = [], totalSupply = 0) {
    const percents = attributes.map(attrPercent).filter((value) => Number.isFinite(value) && value > 0);
    if (!percents.length || !Number(totalSupply)) return { expectedCount: null, percentile: null };
    const probability = percents.reduce((product, value) => product * (value / 100), 1);
    const expectedCount = Math.max(1, Math.round(Number(totalSupply) * probability));
    const percentile = Math.min(100, probability * 100);
    return { expectedCount, percentile };
  }

  function firstMarketUrl(floor = {}) {
    if (floor.marketUrl) return floor.marketUrl;
    return "";
  }

  function salesDerivedFloorHistory(sales = [], floor = {}, range = "7d") {
    const currentUsd = Number(floor.floorUsd || 0);
    const currentTon = Number(floor.floorTon || 0);
    const days = range === "30d" ? 30 : 7;
    const start = Date.now() - days * 24 * 60 * 60 * 1000;
    const buckets = new Map();
    (sales || []).forEach((sale) => {
      const timestamp = new Date(sale.date || 0).getTime();
      const priceUsd = Number(sale.priceUsd || 0);
      const priceTon = Number(sale.priceTon || 0);
      if (!Number.isFinite(timestamp) || timestamp < start || !(priceUsd > 0 || priceTon > 0)) return;
      const day = new Date(timestamp).toISOString().slice(0, 10);
      const existing = buckets.get(day);
      if (!existing || Number(priceUsd || Number.MAX_SAFE_INTEGER) < Number(existing.priceUsd || Number.MAX_SAFE_INTEGER)) {
        buckets.set(day, { timestamp, priceUsd, priceTon });
      }
    });
    const points = [...buckets.values()].sort((a, b) => a.timestamp - b.timestamp);
    if (currentUsd > 0 || currentTon > 0) {
      points.push({
        timestamp: Date.now(),
        priceUsd: currentUsd,
        priceTon: currentTon,
      });
    }
    const unique = points
      .filter((point) => Number(point.priceUsd || 0) > 0)
      .sort((a, b) => a.timestamp - b.timestamp)
      .reduce((list, point) => {
        const last = list[list.length - 1];
        if (last && Math.abs(last.timestamp - point.timestamp) < 1000) last.priceUsd = point.priceUsd;
        else list.push(point);
        return list;
      }, []);
    return unique.length >= 2 ? unique : [];
  }

  function exactTraitSale(sales = [], traits = {}) {
    const modelKey = traitComparable(traits.model || "");
    const backdropKey = traitComparable(traits.backdrop || "");
    if (!modelKey || !backdropKey) return null;
    return (sales || []).find((sale) => (
      sale.exact
      && traitComparable(sale.model || "") === modelKey
      && traitComparable(sale.backdrop || "") === backdropKey
    )) || null;
  }

  function activeListingFloor(floor = {}) {
    const source = `${floor.source || ""} ${floor.marketPlatform || ""}`.toLowerCase();
    return (Number(floor.floorTon || 0) > 0 || Number(floor.floorUsd || 0) > 0)
      && !/estimated|last.sale/.test(source)
      && Number(floor.listedCount || 0) > 0;
  }

  function attributesFromGiftFloorPair(pair = {}) {
    return [
      pair.model ? { label: "Model", value: pair.model } : null,
      pair.backdrop ? { label: "Backdrop", value: pair.backdrop } : null,
      pair.symbol ? { label: "Symbol", value: pair.symbol } : null,
    ].filter(Boolean);
  }

  function lastSaleFloorFromSale(sale = {}, tonRate = 0) {
    const saleTon = Number(sale.priceTon || 0) || (tonRate > 0 ? Number(sale.priceUsd || 0) / tonRate : 0);
    const saleUsd = Number(sale.priceUsd || 0) || (saleTon * tonRate);
    if (!(saleTon > 0 || saleUsd > 0)) return null;
    return {
      floorTon: saleTon,
      floorUsd: saleUsd,
      floorStatus: "last-sale",
      marketPlatform: sale.marketplace ? `Last Sale Â· ${sale.marketplace}` : "Last Sale",
      marketUrl: "",
      source: "last-sale-exact",
      listedCount: 0,
      recentSales: [sale],
      lastSaleDate: sale.date || "",
      tonUsdRate: tonRate,
    };
  }

  async function exactLastSaleFloorForPair(pair = {}, tonRate = 0) {
    if (!pair.collection || !pair.model || !pair.backdrop) return null;
    const collection = {
      name: pair.collection,
      item: pair.collection,
      kind: "gift",
      attributes: attributesFromGiftFloorPair(pair),
    };
    const sales = await collectibleSales(collection, JSON.stringify(collection.attributes));
    return lastSaleFloorFromSale(exactTraitSale(sales, pair), tonRate);
  }

  async function fastExactLastSaleFloorForPair(pair = {}, tonRate = 0) {
    if (!pair.collection || !pair.model || !pair.backdrop) return null;
    const collectionNames = giftCollectionNameVariants({ name: pair.collection, item: pair.collection }, [
      pair.collection,
      ...(pair.collectionKeys || []),
    ]);
    const settled = await Promise.allSettled([
      tonnelExactComboSales(collectionNames, pair, tonRate),
      portalsExactComboSales(collectionNames, pair, tonRate),
    ]);
    const sourceNames = ["Tonnel", "Portals"];
    const rows = uniqueSales(settled.flatMap((result) => (result.status === "fulfilled" && Array.isArray(result.value) ? result.value : [])));
    if (rows.length) {
      console.log(`[gift-last-sale] ${pair.collection} / ${pair.model} / ${pair.backdrop}: exactRows=${rows.length}`);
    } else if (process.env.GIFT_LAST_SALE_DEBUG === "1") {
      const status = settled.map((result, index) => (
        result.status === "fulfilled"
          ? `${sourceNames[index]}=0`
          : `${sourceNames[index]}=${String(result.reason?.message || result.reason || "failed").slice(0, 80)}`
      )).join(" ");
      console.log(`[gift-last-sale] ${pair.collection} / ${pair.model} / ${pair.backdrop}: ${status}`);
    }
    const sale = rows.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())[0];
    return lastSaleFloorFromSale(sale, tonRate);
  }

  function giftDetailResponseKey(collection = "", model = "", backdrop = "", symbol = "", range = "7d") {
    return [
      giftSnapshotKey(collection),
      giftSnapshotKey(model),
      giftSnapshotKey(backdrop),
      String(range || "7d").toLowerCase(),
    ].join(":");
  }

  function giftDetailStatsAvailable(stats = {}) {
    return Object.entries(stats || {}).some(([key, value]) => (
      key !== "source" && key !== "updatedAt" && Number(value || 0) > 0
    ));
  }

  function giftDetailCoreAvailable(payload = {}) {
    return Boolean(
      Number(payload?.floor?.floorTon || payload?.floor?.floorUsd || 0) > 0
      && giftDetailStatsAvailable(payload?.collectionStats)
      && (giftDetailStatsAvailable(payload?.modelStats) || Number(payload?.floor?.totalSupply || 0) > 0)
    );
  }

  function mergeGiftDetailResponse(fresh = {}, stale = {}) {
    const freshFloor = fresh.floor || {};
    const staleFloor = stale.floor || {};
    const freshHistory = Array.isArray(fresh.floorHistory) ? fresh.floorHistory : [];
    const staleHistory = Array.isArray(stale.floorHistory) ? stale.floorHistory : [];
    const freshSales = Array.isArray(fresh.sales) ? fresh.sales : [];
    const staleSales = Array.isArray(stale.sales) ? stale.sales : [];
    return {
      ...stale,
      ...fresh,
      floor: Number(freshFloor.floorTon || freshFloor.floorUsd || 0) > 0 ? freshFloor : staleFloor,
      sales: freshSales.length ? freshSales : staleSales,
      salesScope: freshSales.length ? (fresh.salesScope || "same-traits") : (stale.salesScope || fresh.salesScope || "same-traits"),
      modelStats: giftDetailStatsAvailable(fresh.modelStats) ? fresh.modelStats : (stale.modelStats || fresh.modelStats || {}),
      collectionStats: giftDetailStatsAvailable(fresh.collectionStats) ? fresh.collectionStats : (stale.collectionStats || fresh.collectionStats || {}),
      floorHistory: freshHistory.length >= 2 ? freshHistory : staleHistory,
      floorHistorySource: freshHistory.length >= 2
        ? (fresh.floorHistorySource || "tontrack-combo-registry")
        : (stale.floorHistorySource || ""),
    };
  }

  function giftDetailFloorFromCombo(combo = {}, tonRate = 0, history = []) {
    const floorTon = Number(combo.floorTon || 0);
    if (!(floorTon > 0)) return {};
    const usableRate = Number(combo.tonUsdRate || tonRate || 0);
    const first = history[0] || {};
    const latest = history.at(-1) || {};
    const firstTon = Number(first.floorTon || first.priceTon || 0);
    const latestTon = Number(latest.floorTon || latest.priceTon || floorTon);
    const change24hPct = firstTon > 0 && latestTon > 0 ? ((latestTon - firstTon) / firstTon) * 100 : 0;
    return {
      floorTon,
      floorUsd: Number(combo.floorUsd || 0) || (usableRate > 0 ? floorTon * usableRate : 0),
      tonUsdRate: usableRate,
      listedCount: Number(combo.listedCount || 0),
      totalSupply: Number(combo.totalSupply || combo.modelCount || 0),
      change24hPct,
      marketPlatform: combo.marketplace || combo.marketPlatform || "",
      marketUrl: combo.listingUrl || combo.marketUrl || "",
      marketUpdatedAt: combo.snapshotAt || combo.marketUpdatedAt || "",
      source: "d1-backdrop-floor",
    };
  }

  async function buildGiftDetailResponse({ collectionName = "", model = "", backdrop = "", symbol = "", range = "7d" }) {
    const pair = { collection: collectionName, model, backdrop, symbol };
    const hasPriceCombo = Boolean(collectionName && model && backdrop);
    const hasSalesCombo = hasPriceCombo;
    if (!hasPriceCombo) {
      return {
        floor: {},
        sales: [],
        salesStats: { sales24h: 0, volume24hTon: 0, volume24hUsd: 0 },
        salesScope: "same-traits",
        modelStats: {},
        collectionStats: {},
        floorHistory: [],
        floorHistorySource: "",
        origin: {},
        rarity: {},
        links: {},
      };
    }

    const timeoutMarker = { timedOut: true };
    const [comboResult, historyResult, salesResult, modelSnapshot, collectionSnapshot, rate] = await Promise.all([
      settleWithin(d1GiftComboFloor(collectionName, model, backdrop), 2200, timeoutMarker),
      settleWithin(d1GiftComboHistory(collectionName, model, backdrop, symbol, { preferDirect: true, timeoutMs: 3300 }), 3500, timeoutMarker),
      hasSalesCombo ? settleWithin(d1GiftSales(collectionName, model, backdrop, symbol, 10), 3500, timeoutMarker) : Promise.resolve([]),
      giftModelStatsSnapshotForPairs([pair]),
      giftCollectionStatsSnapshotForPairs([pair]),
      settleWithin(tonUsdRate(), 650, 0),
    ]);
    return assembleGiftDetailResponse({ comboResult, historyResult, salesResult, modelSnapshot, collectionSnapshot, rate, range });
  }

  function assembleGiftDetailResponse({ comboResult = null, historyResult = [], salesResult = [], modelSnapshot = [], collectionSnapshot = [], rate = 0, range = "7d", now = Date.now() } = {}) {
    const combo = comboResult?.timedOut ? null : comboResult;
    const registryHistory = filterGiftHistoryRange(Array.isArray(historyResult) ? historyResult : [], range, now);
    const recentSales = Array.isArray(salesResult) ? salesResult : [];
    // Sales are not advertised as a current floor, but when the exact floor
    // registry has too few snapshots they are truthful, timestamped evidence
    // for the chart. This preserves a useful history without inventing a floor.
    const salesHistory = filterGiftHistoryRange(recentSales.map((sale) => ({
      date: sale.date || sale.soldAt || "",
      timestamp: sale.date || sale.soldAt || "",
      floorTon: Number(sale.priceTon || 0),
      floorUsd: Number(sale.priceUsd || 0),
      priceTon: Number(sale.priceTon || 0),
      priceUsd: Number(sale.priceUsd || 0),
      saleId: sale.saleId || "",
    })).filter((point) => point.floorTon > 0 && point.date), range, now);
    const floorHistory = registryHistory.length >= 2 ? registryHistory : (salesHistory.length >= 2 ? salesHistory : registryHistory);
    const floorHistorySource = registryHistory.length >= 2
      ? "tontrack-combo-registry"
      : salesHistory.length >= 2 ? "sales-derived" : "";
    const partialSources = [
      comboResult?.timedOut ? "floor" : null,
      historyResult?.timedOut ? "history" : null,
      salesResult?.timedOut ? "sales" : null,
    ].filter(Boolean);
    const floor = giftDetailFloorFromCombo(combo || {}, rate, floorHistory);
    if (!(Number(floor.floorTon || 0) > 0) && !partialSources.includes("floor")) partialSources.push("floor");
    if (floorHistory.length < 2 && !partialSources.includes("history")) partialSources.push("history");
    const sales24hRows = recentSales.filter((sale) => {
      const timestamp = new Date(sale.date || 0).getTime();
      return Number.isFinite(timestamp) && timestamp >= Number(now) - 24 * 60 * 60 * 1000;
    });
    const modelStats = modelSnapshot[0] || {};
    const collectionStats = collectionSnapshot[0] || {};
    if (!Number(floor.totalSupply || 0) && Number(modelStats.modelCount || 0) > 0) floor.totalSupply = Number(modelStats.modelCount);
    return {
      floor,
      sales: recentSales,
      salesStats: {
        sales24h: sales24hRows.length,
        volume24hTon: sales24hRows.reduce((sum, sale) => sum + Number(sale.priceTon || 0), 0),
        volume24hUsd: sales24hRows.reduce((sum, sale) => sum + Number(sale.priceUsd || 0), 0),
      },
      salesScope: "same-traits",
      modelStats,
      collectionStats,
      onchainActivity: {},
      floorHistory,
      floorHistorySource,
      origin: {},
      rarity: {},
      links: {},
      partial: partialSources.length > 0,
      partialSources,
    };
  }

  function giftDetailTimeoutFallback(stale = null) {
    if (stale && typeof stale === "object") return stale;
    return {
      floor: {},
      sales: [],
      salesStats: { sales24h: 0, volume24hTon: 0, volume24hUsd: 0 },
      salesScope: "same-traits",
      modelStats: {},
      collectionStats: {},
      floorHistory: [],
      floorHistorySource: "",
      origin: {},
      rarity: {},
      partial: true,
      partialSources: ["detail-response"],
    };
  }

  async function giftDetailData({ walletAddress, nftAddress, collectionAddress = "", collectionName = "", itemName = "", attributes = [], model = "", backdrop = "", symbol = "", tgauth = "", range = "7d", forceRefresh = false }) {
    const effectiveAttributes = Array.isArray(attributes) ? [...attributes] : [];
    const suppliedTraits = { model, backdrop, symbol };
    for (const [label, value] of Object.entries(suppliedTraits)) {
      if (!String(value || "").trim()) continue;
      const existing = effectiveAttributes.some((trait) => String(trait?.label || trait?.trait_type || "").toLowerCase() === label);
      if (!existing) effectiveAttributes.push({ label: label[0].toUpperCase() + label.slice(1), value: String(value).trim() });
    }
    const traits = giftTraitLookup(effectiveAttributes);
    const exactCollectionName = collectionName || itemName || "";
    const exactModelName = traits.model || "";
    const exactBackdropName = traits.backdrop || "";
    const exactSymbolName = traits.symbol || "";
    const key = giftDetailResponseKey(exactCollectionName, exactModelName, exactBackdropName, exactSymbolName, range);
    const cached = giftDetailResponseCache.get(key);
    const now = Date.now();
    if (!forceRefresh && cached?.expiresAt > now) {
      return {
        ...cached.value,
        links: giftDetailLinks(collectionAddress, exactCollectionName, cached.value.floor || {}),
        cacheStatus: "fresh",
      };
    }

    const refresh = () => {
      if (giftDetailResponseRequests.has(key)) return giftDetailResponseRequests.get(key);
      const request = buildGiftDetailResponse({
        collectionName: exactCollectionName,
        model: exactModelName,
        backdrop: exactBackdropName,
        symbol: exactSymbolName,
        range,
      })
        .then((fresh) => {
          const value = mergeGiftDetailResponse(fresh, cached?.value || {});
          const freshTtl = giftDetailCoreAvailable(value)
            ? GIFT_DETAIL_RESPONSE_FRESH_MS
            : 45 * 1000;
          giftDetailResponseCache.set(key, {
            value,
            cachedAt: Date.now(),
            expiresAt: Date.now() + freshTtl,
            staleUntil: Date.now() + GIFT_DETAIL_RESPONSE_STALE_MS,
          });
          return value;
        })
        .finally(() => giftDetailResponseRequests.delete(key));
      giftDetailResponseRequests.set(key, request);
      return request;
    };

    if (!forceRefresh && cached?.value && cached.staleUntil > now) {
      refresh().catch(() => {});
      return {
        ...cached.value,
        links: giftDetailLinks(collectionAddress, exactCollectionName, cached.value.floor || {}),
        cacheStatus: "stale",
      };
    }
    const payload = await settleWithin(refresh(), 3000, giftDetailTimeoutFallback(cached?.value));
    return {
      ...payload,
      links: giftDetailLinks(collectionAddress, exactCollectionName, payload.floor || {}),
      cacheStatus: cached?.value ? "stale" : "miss",
    };
  }

  function giftDetailLinks(collectionAddress = "", collectionName = "", floor = {}) {
    const fragmentUrl = firstMarketUrl(floor) && /fragment/i.test(String(floor.marketPlatform || "")) ? firstMarketUrl(floor) : "";
    const getgemsUrl = collectionAddress ? `https://getgems.io/collection/${encodeURIComponent(collectionAddress)}` : "";
    const xgiftUrl = collectionName ? `https://xgift.tg/?collection=${encodeURIComponent(collectionName)}` : "";
    return {
      xgift: xgiftUrl,
      fragment: fragmentUrl,
      getgems: getgemsUrl,
    };
  }


  return { assembleGiftDetailResponse, attrPercent, collectibleAliasIncludes, collectibleAliasMatches, collectibleSales, giftDetailData, giftDetailResponseKey, giftDetailStatsAvailable, giftDetailTimeoutFallback, giftTraitLookup, mergeGiftDetailResponse, normalizeCollectibleAlias, pickPositive, pickText, stickerDetailIntel };
}

module.exports = { createGiftDetail };
