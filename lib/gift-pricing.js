"use strict";

// Gift pricing: classifying wallet NFTs, reading gift floors, sales and history
// from the D1 gift registry, estimating floors for unlisted combinations and
// healing missing combination floors in the background.
const path = require("path");

function createGiftPricing({ STICKER_COLLECTION_ADDRESSES, appendGiftAttributes, appendGiftComboFloorSnapshot, appendGiftModelFloorSnapshots, attrPercent, bestNftImage, collectibleAliasIncludes, collectibleAliasMatches, collectiblesRegistry, d1GiftIngestSecret, d1GiftRegistryUrl, d1RegistryJson, giftCollectionAliasKeys, giftCollectionStatsSnapshotForPairs, giftLayeredMediaPayload, giftModelSnapshotHistory, giftModelStatsSnapshotForPairs, giftPricePreview, giftRegistryProxyUrl, giftRegistryReadUrl, giftSnapshotHistory, giftSnapshotKey, giftTraitLookup, isExcludedIdentityNft, isSuspiciousStickerCandidate, mapLimit, marketJson, marketSourceLabel, mediaKind, mergeGiftAttributePayload, normalizeCollectibleAlias, publicGiftRegistryUrl, settleWithin, tonUsdRate, xgiftGiftAttributesPayload }) {
  // Caches owned by gift pricing.
  const giftComboCollectionCache = new Map();
  const giftComboExactMissCache = new Map();
  const giftComboFloorCache = new Map();
  const giftComboHealJobs = new Set();
  const giftComboHistoryCache = new Map();
  const giftComboHistoryWarmJobs = new Set();
  const giftComboStaleRefreshCache = new Map();
  const giftSalesRegistryCache = new Map();
  const thermosGiftAttributesCache = new Map();
  const thermosGiftAttributesRequests = new Map();
  let thermosGiftCollectionsCache = null;
  let thermosGiftCollectionsExpiresAt = 0;
  let thermosGiftCollectionsPromise = null;

  function classifyCollectible(collectionName = "", nftName = "") {
    const collection = String(collectionName || "");
    const text = `${collectionName} ${nftName}`.toLowerCase();
    const listed = (list) => (list || []).some((entry) => String(entry).toLowerCase() === collection.toLowerCase());
    const denied = listed(collectiblesRegistry.denyCollections) || (collectiblesRegistry.denyNamePatterns || []).some((entry) => text.includes(String(entry).toLowerCase()));
    if (denied) return "";
    if (listed(collectiblesRegistry.stickerCollections)) return "sticker";
    if (listed(collectiblesRegistry.giftCollections)) return "gift";
    return "";
  }

  function isDeniedCollectible(collectionName = "", nftName = "") {
    const collection = String(collectionName || "");
    const text = `${collectionName} ${nftName}`.toLowerCase();
    const listed = (list) => (list || []).some((entry) => String(entry).toLowerCase() === collection.toLowerCase());
    return listed(collectiblesRegistry.denyCollections)
      || (collectiblesRegistry.denyNamePatterns || []).some((entry) => text.includes(String(entry).toLowerCase()));
  }

  function normalizeGetgemsNft(node = {}, tonRate = 0) {
    const collection = node.collection || node.collectionInfo || {};
    const attrs = node.attributes || node.traits || node.metadata?.attributes || [];
    const floorTon = Number(node.sale?.price || node.listing?.price || node.floorPrice || node.collection?.floorPrice || 0) / (Number(node.sale?.price || 0) > 1e6 ? 1e9 : 1);
    const kind = classifyCollectible(collection.name, node.name || node.metadata?.name);
    return {
      type: kind,
      name: node.name || node.metadata?.name || "Collectible",
      collection: collection.name || "Telegram Collectible",
      collectionAddress: collection.address || collection.id || "",
      tokenAddress: node.address || node.id || "",
      image: node.image || node.metadata?.image || node.preview || "",
      animatedImage: node.animation_url || node.animationUrl || node.metadata?.animation_url || node.metadata?.video_url || "",
      animationUrl: node.animation_url || node.animationUrl || node.metadata?.animation_url || node.metadata?.video_url || "",
      mediaType: mediaKind(node.animation_url || node.animationUrl || node.metadata?.animation_url || node.metadata?.video_url || ""),
      description: node.description || node.metadata?.description || "",
      floorTon: Number.isFinite(floorTon) ? floorTon : 0,
      floorUsd: Number.isFinite(floorTon) ? floorTon * tonRate : 0,
      lastSaleTon: Number(node.lastSale?.price || 0) / 1e9 || 0,
      attributes: Array.isArray(attrs) ? attrs : [],
      mintIndex: node.index || node.tokenId || node.metadata?.number || 0,
      listed: Boolean(node.sale || node.listing || node.isOnSale),
      raw: node,
    };
  }

  const nanoTon = (value) => Number(value || 0) / 1e9;

  function giftSlug(name = "", number = "") {
    return `${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "")}-${number}`;
  }

  function normalizeThermosGift(item = {}, tonRate = 0) {
    const floorTon = nanoTon(item.price);
    const attrs = [
      item.model && { trait_type: "Model", value: item.model.name, rarity: `${Number(item.model.rarity_per_mille || 0) / 10}%` },
      item.backdrop && { trait_type: "Backdrop", value: item.backdrop.name, rarity: `${Number(item.backdrop.rarity_per_mille || 0) / 10}%` },
      item.symbol && { trait_type: "Symbol", value: item.symbol.name, rarity: `${Number(item.symbol.rarity_per_mille || 0) / 10}%` },
    ].filter(Boolean);
    const layeredMedia = giftLayeredMediaPayload({
      collectionName: item.collection || "Telegram Gift",
      attributes: attrs,
      image: item.image_url || "",
      animationUrl: item.animation_url || item.video_url || item.animated_url || "",
      mediaType: mediaKind(item.animation_url || item.video_url || item.animated_url || ""),
    });
    return {
      type: "gift",
      name: item.collection || "Telegram Gift",
      collection: item.collection || "Telegram Gift",
      collectionAddress: item.collection || "",
      tokenAddress: item.external_id || "",
      image: item.image_url || "",
      animatedImage: item.animation_url || item.video_url || item.animated_url || "",
      animationUrl: item.animation_url || item.video_url || item.animated_url || "",
      mediaType: mediaKind(item.animation_url || item.video_url || item.animated_url || ""),
      description: "",
      floorTon,
      floorUsd: floorTon * tonRate,
      lastSaleTon: floorTon,
      attributes: attrs,
      mintIndex: item.number || 0,
      listed: true,
      marketplace: item.marketplace || "Thermos",
      slug: giftSlug(item.collection, item.number),
      layeredMedia,
      raw: item,
    };
  }

  function normalizeMrktGift(item = {}, tonRate = 0) {
    const floorTon = nanoTon(item.salePrice || item.price || item.floorPriceNanoTONsByCollection);
    const name = item.collectionTitle || item.collectionName || item.name || item.title || "Telegram Gift";
    const attrs = [
      item.modelName && { trait_type: "Model", value: item.modelName, rarity: `${Number(item.modelRarityPerMille || 0) / 10}%` },
      item.backdropName && { trait_type: "Backdrop", value: item.backdropName, rarity: `${Number(item.backdropRarityPerMille || 0) / 10}%` },
      item.symbolName && { trait_type: "Symbol", value: item.symbolName, rarity: `${Number(item.symbolRarityPerMille || 0) / 10}%` },
    ].filter(Boolean);
    const image = item.modelStickerThumbnailKey ? `https://cdn.tgmrkt.io/${item.modelStickerThumbnailKey}` : "";
    const layeredMedia = giftLayeredMediaPayload({
      collectionName: name,
      attributes: attrs,
      image,
      animationUrl: "",
      mediaType: "",
    });
    return {
      type: "gift",
      name,
      collection: name,
      collectionAddress: name,
      tokenAddress: item.id || item.giftIdString || "",
      image,
      description: "",
      floorTon,
      floorUsd: floorTon * tonRate,
      lastSaleTon: floorTon,
      attributes: attrs,
      mintIndex: item.number || 0,
      listed: Boolean(item.isOnSale || floorTon),
      marketplace: "MRKT",
      slug: giftSlug(name, item.number),
      layeredMedia,
      raw: item,
    };
  }

  function normalizeThermosCollection(item = {}, tonRate = 0) {
    const floorTon = nanoTon(item.stats?.floor);
    return {
      floorTon,
      floorUsd: floorTon * tonRate,
      volume24hTon: 0,
      volume24hUsd: 0,
      change24hPct: 0,
      sales24h: 0,
      totalSupply: Number(item.stats?.count || 0),
      holders: 0,
      listedCount: Number(item.stats?.count || 0),
      athFloorUsd: null,
      recentSales: [],
      source: "thermos-proxy",
    };
  }

  async function thermosGiftCollections(force = false) {
    const now = Date.now();
    if (!force && thermosGiftCollectionsCache && thermosGiftCollectionsExpiresAt > now) return thermosGiftCollectionsCache;
    if (!force && thermosGiftCollectionsPromise) return thermosGiftCollectionsPromise;
    thermosGiftCollectionsPromise = marketJson("https://proxy.thermos.gifts/api/v1/collections", {}, 5000)
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : [];
        thermosGiftCollectionsCache = list;
        thermosGiftCollectionsExpiresAt = Date.now() + 3 * 60 * 1000;
        return list;
      })
      .catch(() => [])
      .finally(() => {
        thermosGiftCollectionsPromise = null;
      });
    return thermosGiftCollectionsPromise;
  }

  function thermosCollectionName(item = {}) {
    return String(item?.name || item?.collection || item?.title || "").trim();
  }

  function thermosGiftAttributeBucket(payload = {}, collectionName = "") {
    const key = giftSnapshotKey(collectionName);
    const matchKey = Object.keys(payload || {}).find((name) => giftSnapshotKey(name) === key);
    return matchKey ? { name: matchKey, data: payload[matchKey] || {} } : { name: collectionName, data: {} };
  }

  async function thermosGiftAttributes(collectionNames = [], force = false) {
    const names = [...new Set(collectionNames.map((name) => String(name || "").trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
    if (!names.length) return {};
    const key = names.map(giftSnapshotKey).join("|");
    const now = Date.now();
    const cached = thermosGiftAttributesCache.get(key);
    if (!force && cached && cached.expiresAt > now) return cached.value;
    if (!force && thermosGiftAttributesRequests.has(key)) return thermosGiftAttributesRequests.get(key);
    const request = marketJson("https://proxy.thermos.gifts/api/v1/attributes", {
      method: "POST",
      body: { collections: names },
    }, 10000)
      .then((payload) => {
        const value = payload && typeof payload === "object" ? payload : {};
        thermosGiftAttributesCache.set(key, { value, expiresAt: Date.now() + 3 * 60 * 1000 });
        return value;
      })
      .finally(() => thermosGiftAttributesRequests.delete(key));
    thermosGiftAttributesRequests.set(key, request);
    return request;
  }

  function thermosGiftModelPayloadFromAttributes(collectionName = "", attributesPayload = {}, tonRate = 0) {
    const bucket = thermosGiftAttributeBucket(attributesPayload, collectionName);
    const models = (Array.isArray(bucket.data?.models) ? bucket.data.models : [])
      .map((model) => {
        const floorTon = nanoTon(model?.stats?.floor);
        if (!(floorTon > 0)) return null;
        return {
          model: String(model?.name || "").trim(),
          floorTon,
          floorUsd: floorTon * tonRate,
          tonUsdRate: tonRate,
          source: "thermos-model",
          marketPlatform: "Thermos",
          listedCount: Number(model?.stats?.count || 0),
          modelCount: Number(model?.stats?.count || 0),
          rarity: Number(model?.rarity_per_mille || 0) / 10,
          marketUpdatedAt: new Date().toISOString(),
          iconUrl: model?.image_url || "",
          animationUrl: model?.animation_url || model?.video_url || model?.animated_url || "",
          mediaType: mediaKind(model?.animation_url || model?.video_url || model?.animated_url || model?.image_url || ""),
        };
      })
      .filter((model) => model?.model && (model.floorTon > 0 || model.floorUsd > 0));
    return {
      ok: models.length > 0,
      canonicalName: bucket.name || collectionName,
      source: "thermos-model",
      marketPlatform: "Thermos",
      tonUsdRate: tonRate,
      models,
    };
  }

  async function thermosGiftModelPayload(collectionName = "", { force = false, tonRate = 0 } = {}) {
    const rate = tonRate || await tonUsdRate();
    const collections = await thermosGiftCollections();
    const collectionRow = bestThermosGiftCollection(collections, [collectionName]);
    const canonicalName = thermosCollectionName(collectionRow) || collectionName;
    const thermosPayload = await thermosGiftAttributes([canonicalName], force);
    let xgiftPayload = {};
    try {
      xgiftPayload = await xgiftGiftAttributesPayload(canonicalName, { force });
    } catch {}
    const mergedPayload = mergeGiftAttributePayload(canonicalName, thermosPayload, xgiftPayload);
    await appendGiftAttributes(canonicalName, mergedPayload);
    return thermosGiftModelPayloadFromAttributes(canonicalName, mergedPayload, rate);
  }

  async function d1GiftComboFloor(collectionName = "", modelName = "", backdropName = "", symbolName = "") {
    if (!giftRegistryReadUrl || !collectionName || !modelName || !backdropName) return null;
    const cacheKey = [
      ...giftCollectionAliasKeys(collectionName),
      giftSnapshotKey(modelName),
      giftSnapshotKey(backdropName),
    ].filter(Boolean).join(":");
    const cached = giftComboFloorCache.get(cacheKey);
    if (cached?.expiresAt > Date.now()) return cached.value;
    try {
      const params = new URLSearchParams({
        collection: collectionName,
        model: modelName,
        backdrop: backdropName,
      });
      const payload = await d1RegistryJson(`/combo?${params}`, {}, 1500);
      const floor = Number(payload?.floorTon || 0) > 0 ? payload : null;
      giftComboFloorCache.set(cacheKey, { value: floor, expiresAt: Date.now() + (floor ? 5 * 60 * 1000 : 45 * 1000) });
      return floor;
    } catch {
      giftComboFloorCache.set(cacheKey, { value: null, expiresAt: Date.now() + 30 * 1000 });
      return null;
    }
  }

  async function d1GiftComboHistory(collectionName = "", modelName = "", backdropName = "", symbolName = "", options = {}) {
    if (!collectionName || !modelName || !backdropName) return [];
    const preferDirect = Boolean(options.preferDirect);
    const directTimeoutMs = Math.max(500, Number(options.timeoutMs || (preferDirect ? 1500 : 8000)));
    if (!giftRegistryReadUrl && (!giftRegistryProxyUrl || preferDirect)) return [];
    const cacheKey = [
      ...giftCollectionAliasKeys(collectionName),
      giftSnapshotKey(modelName),
      giftSnapshotKey(backdropName),
    ].filter(Boolean).join(":");
    const cached = giftComboHistoryCache.get(cacheKey);
    if (cached?.expiresAt > Date.now()) return cached.value;
    try {
      const params = new URLSearchParams({ collection: collectionName, model: modelName, backdrop: backdropName });
      const payload = await d1RegistryJson(`/history?${params}`, {}, directTimeoutMs);
      const history = Array.isArray(payload) ? payload : [];
      giftComboHistoryCache.set(cacheKey, { value: history, expiresAt: Date.now() + (history.length ? 5 * 60 * 1000 : 45 * 1000) });
      return history;
    } catch {
      giftComboHistoryCache.set(cacheKey, { value: [], expiresAt: Date.now() + 30 * 1000 });
      return [];
    }
  }

  function normalizedD1GiftSales(rows = [], pair = {}) {
    const expectedModelKey = giftSnapshotKey(pair.model);
    const expectedBackdropKey = giftSnapshotKey(pair.backdrop);
    return (Array.isArray(rows) ? rows : []).map((sale) => ({
      priceTon: Number(sale.priceTon || 0),
      priceUsd: Number(sale.priceUsd || 0),
      tonUsdRate: Number(sale.tonUsdRate || 0),
      rateAt: sale.rateAt || "",
      date: sale.date || "",
      marketplace: marketSourceLabel(sale.marketplace || "GiftSatellite"),
      buyer: "",
      seller: "",
      mint: Number(sale.mint || 0),
      model: sale.model || pair.model || "",
      backdrop: sale.backdrop || pair.backdrop || "",
      symbol: sale.symbol || "",
      giftUrl: sale.giftUrl || "",
      saleId: sale.saleId || "",
      exact: true,
    })).filter((sale) => (
      sale.priceTon > 0
      && sale.date
      && giftSnapshotKey(sale.model) === expectedModelKey
      && giftSnapshotKey(sale.backdrop) === expectedBackdropKey
    ));
  }

  function giftSalesCacheKey(pair = {}, limit = 5) {
    return [
      ...giftCollectionAliasKeys(pair.collection),
      giftSnapshotKey(pair.model),
      giftSnapshotKey(pair.backdrop),
      Math.max(1, Math.min(20, Number(limit || 5))),
    ].filter(Boolean).join(":");
  }

  async function d1GiftSales(collectionName = "", modelName = "", backdropName = "", _symbolName = "", limit = 5) {
    if (!giftRegistryReadUrl || !collectionName || !modelName || !backdropName) return [];
    const pair = { collection: collectionName, model: modelName, backdrop: backdropName };
    const cacheKey = [
      giftSalesCacheKey(pair, limit),
    ].filter(Boolean).join(":");
    const cached = giftSalesRegistryCache.get(cacheKey);
    if (cached?.expiresAt > Date.now()) return cached.value;
    try {
      const params = new URLSearchParams({
        collection: collectionName,
        model: modelName,
        backdrop: backdropName,
        limit: String(Math.max(1, Math.min(20, Number(limit || 5)))),
      });
      const payload = await marketJson(`${giftRegistryReadUrl}/sales?${params}`, {}, 2500);
      const rows = normalizedD1GiftSales(payload?.sales, pair);
      giftSalesRegistryCache.set(cacheKey, { value: rows, expiresAt: Date.now() + (rows.length ? 5 * 60 * 1000 : 60 * 1000) });
      return rows;
    } catch {
      giftSalesRegistryCache.set(cacheKey, { value: [], expiresAt: Date.now() + 30 * 1000 });
      return [];
    }
  }

  async function d1GiftSalesBulk(pairs = [], limit = 10) {
    if (!giftRegistryReadUrl || !pairs.length) return new Map();
    const requestedLimit = Math.max(1, Math.min(20, Number(limit || 10)));
    const unique = new Map();
    pairs.forEach((pair) => {
      if (!pair?.collection || !pair?.model || !pair?.backdrop) return;
      const key = giftComboPairKey(pair);
      if (key) unique.set(key, {
        collection: pair.collection,
        model: pair.model,
        backdrop: pair.backdrop,
      });
    });
    const results = new Map();
    const missing = [];
    unique.forEach((pair, pairKey) => {
      const cached = giftSalesRegistryCache.get(giftSalesCacheKey(pair, requestedLimit));
      if (cached?.expiresAt > Date.now()) results.set(pairKey, cached.value);
      else missing.push({ pairKey, pair });
    });
    if (!missing.length) return results;
    const chunks = Array.from(
      { length: Math.ceil(missing.length / 500) },
      (_, index) => missing.slice(index * 500, (index + 1) * 500),
    );
    for (let index = 0; index < chunks.length; index += 6) {
      const batch = chunks.slice(index, index + 6);
      const payloads = await Promise.all(batch.map(async (chunk) => {
        try {
          return await d1RegistryJson("/sales", {
            method: "POST",
            body: { pairs: chunk.map(({ pair }) => pair), limit: requestedLimit },
          }, 3500);
        } catch {
          return null;
        }
      }));
      batch.forEach((chunk, batchIndex) => {
        const entries = Array.isArray(payloads[batchIndex]?.results) ? payloads[batchIndex].results : [];
        const byKey = new Map(entries.map((entry) => [
          giftComboPairKey(entry),
          normalizedD1GiftSales(entry.sales, entry),
        ]));
        chunk.forEach(({ pairKey, pair }) => {
          const rows = byKey.get(pairKey) || [];
          results.set(pairKey, rows);
          giftSalesRegistryCache.set(giftSalesCacheKey(pair, requestedLimit), {
            value: rows,
            expiresAt: Date.now() + (rows.length ? 5 * 60 * 1000 : 60 * 1000),
          });
        });
      });
    }
    return results;
  }

  function queueD1GiftSalesTargets(pairs = []) {
    queueRegistryTargets("/ingest/sales-targets", pairs, "gift-sales-targets");
  }

  // Combinations a wallet holds without a fresh exact floor are queued for the
  // sales worker's Telegram Marketplace scan.
  function queueTelegramFloorTargets(pairs = []) {
    queueRegistryTargets("/ingest/telegram-floor-targets", pairs, "telegram-floor-targets");
  }

  function queueRegistryTargets(route, pairs = [], label = "registry-targets") {
    const registryUrl = d1GiftRegistryUrl || publicGiftRegistryUrl;
    if (!registryUrl || !d1GiftIngestSecret || !pairs.length) return;
    const unique = new Map();
    pairs.forEach((pair) => {
      if (!pair?.collection || !pair?.model || !pair?.backdrop) return;
      const targetKey = giftComboPairKey(pair);
      if (targetKey) unique.set(targetKey, {
        collection: pair.collection,
        model: pair.model,
        backdrop: pair.backdrop,
      });
    });
    const targets = [...unique.values()];
    if (!targets.length) return;
    setImmediate(() => {
      mapLimit(
        Array.from({ length: Math.ceil(targets.length / 1000) }, (_, index) => targets.slice(index * 1000, (index + 1) * 1000)),
        2,
        (chunk) => marketJson(`${registryUrl}${route}`, {
          method: "POST",
          headers: { authorization: `Bearer ${d1GiftIngestSecret}` },
          body: { pairs: chunk, priority: 500, requestedAt: new Date().toISOString() },
        }, 5000)
      ).catch((error) => console.warn(`[${label}] queue failed: ${String(error.message || error).slice(0, 140)}`));
    });
  }

  function warmGiftComboHistoryCache(models = []) {
    const unique = [];
    const seen = new Set();
    (Array.isArray(models) ? models : []).forEach((model) => {
      if (!(Number(model?.floorTon || 0) > 0) || !model.collection || !model.model || !model.backdrop) return;
      const cacheKey = [
        ...giftCollectionAliasKeys(model.collection),
        giftSnapshotKey(model.model),
        giftSnapshotKey(model.backdrop),
      ].filter(Boolean).join(":");
      if (!cacheKey || seen.has(cacheKey)) return;
      seen.add(cacheKey);
      const cached = giftComboHistoryCache.get(cacheKey);
      if (cached?.expiresAt > Date.now() || giftComboHistoryWarmJobs.has(cacheKey)) return;
      unique.push({ cacheKey, collection: model.collection, model: model.model, backdrop: model.backdrop, symbol: model.symbol });
    });
    const selected = unique.slice(0, 120);
    if (!selected.length) return;
    setImmediate(() => {
      mapLimit(selected, 4, async (item) => {
        giftComboHistoryWarmJobs.add(item.cacheKey);
        try {
          await d1GiftComboHistory(item.collection, item.model, item.backdrop, item.symbol);
        } finally {
          giftComboHistoryWarmJobs.delete(item.cacheKey);
        }
      }).catch((error) => console.warn(`[gift-combo-history] warm failed: ${String(error.message || error).slice(0, 160)}`));
    });
  }

  async function d1GiftComboFloors(pairs = []) {
    if ((!giftRegistryReadUrl && !giftRegistryProxyUrl) || !pairs.length) return { combinations: [], estimates: [], coverage: [], available: false };
    const collectionLookupPromise = d1GiftCollectionComboFloors(pairs);
    const seen = new Set();
    const requested = [];
    pairs.forEach((pair) => {
      const collectionAliases = [...new Set([
        pair.collection,
        pair.collectionKey,
        ...(pair.collectionKeys || []),
        ...giftCollectionAliasKeys(pair.collection),
      ].filter(Boolean))];
      collectionAliases.forEach((collection) => {
        const key = [collection, pair.model, pair.backdrop].map(giftSnapshotKey).join(":");
        if (seen.has(key)) return;
        seen.add(key);
        requested.push({
          collection,
          model: pair.model,
          backdrop: pair.backdrop,
        });
      });
    });
    const requestChunkSize = 100;
    const chunks = Array.from({ length: Math.ceil(requested.length / requestChunkSize) }, (_, index) => requested.slice(index * requestChunkSize, index * requestChunkSize + requestChunkSize));
    const combinations = [];
    const estimates = [];
    const coverage = new Map();
    let available = false;
    const concurrentD1Reads = 6;
    for (let index = 0; index < chunks.length; index += concurrentD1Reads) {
      const batchStarted = Date.now();
      const batchNumber = Math.floor(index / concurrentD1Reads) + 1;
      const batchChunks = chunks.slice(index, index + concurrentD1Reads);
      const responses = await Promise.all(batchChunks.map(async (chunk) => {
        try {
          return await d1RegistryJson("/combos", {
            method: "POST",
            body: { pairs: chunk },
          }, 15000);
        } catch {
          return null;
        }
      }));
      console.log(`[gift-d1-lookup] directBatch=${batchNumber}/${Math.ceil(chunks.length / concurrentD1Reads)} chunks=${batchChunks.length} requested=${batchChunks.reduce((sum, chunk) => sum + chunk.length, 0)} ms=${Date.now() - batchStarted}`);
      responses.forEach((response) => {
        if (response) available = true;
        if (Array.isArray(response?.combinations)) combinations.push(...response.combinations);
        if (Array.isArray(response?.estimates)) estimates.push(...response.estimates);
        (Array.isArray(response?.coverage) ? response.coverage : []).forEach((entry) => {
          if (entry?.collectionKey && entry?.snapshotAt) {
            coverage.set(giftSnapshotKey(entry.collectionKey), entry.snapshotAt);
          }
        });
      });
    }
    const collectionLookup = await collectionLookupPromise;
    available ||= Boolean(collectionLookup.available);
    const mergedCombinations = new Map();
    const addCombination = (combination) => {
      const key = [combination?.collection, combination?.model, combination?.backdrop]
        .map(giftSnapshotKey)
        .join(":");
      if (!key || key === "::") return;
      const existing = mergedCombinations.get(key);
      const candidateAt = new Date(combination?.snapshotAt || 0).getTime() || 0;
      const existingAt = new Date(existing?.snapshotAt || 0).getTime() || 0;
      if (!existing || candidateAt > existingAt || (candidateAt === existingAt && Number(combination?.listedCount || 0) > Number(existing?.listedCount || 0))) {
        mergedCombinations.set(key, combination);
      }
    };
    (collectionLookup.combinations || []).forEach(addCombination);
    combinations.forEach(addCombination);
    const mergedEstimates = new Map();
    estimates.forEach((estimate) => {
      const key = [estimate?.collection, estimate?.model, estimate?.backdrop]
        .map(giftSnapshotKey)
        .join(":");
      if (!key || key === "::") return;
      const current = mergedEstimates.get(key);
      if (!current || new Date(estimate?.snapshotAt || 0) > new Date(current?.snapshotAt || 0)) {
        mergedEstimates.set(key, estimate);
      }
    });
    (collectionLookup.coverage || []).forEach((entry) => {
      if (entry?.collectionKey && entry?.snapshotAt) coverage.set(giftSnapshotKey(entry.collectionKey), entry.snapshotAt);
    });
    return {
      combinations: [...mergedCombinations.values()],
      estimates: [...mergedEstimates.values()],
      coverage: [...coverage].map(([collectionKey, snapshotAt]) => ({ collectionKey, snapshotAt })),
      collections: collectionLookup.collections || [],
      available,
    };
  }

  function giftFloorPairFromItem(item = {}) {
    const attributes = item.attributes || [];
    const traits = giftTraitLookup(attributes);
    const attr = (label) => (attributes || []).find((trait) => String(trait?.label || trait?.trait_type || "").toLowerCase() === label);
    const collection = String(item.collection || item.name || "").trim();
    // All importers normalize these fields before pricing. Prefer them over a
    // source-specific attributes array so Telegram and TON-wallet gifts use the
    // same collection/model/backdrop/symbol identity at the D1 boundary.
    const model = String(item.modelName || item.model || traits.model || "").trim();
    const backdrop = String(item.backdropName || item.backdrop || traits.backdrop || "").trim();
    const symbol = String(item.symbolName || item.symbol || traits.symbol || "").trim();
    if (!collection || !model || !backdrop) return null;
    return {
      collection,
      model,
      backdrop,
      symbol,
      collectionKey: giftSnapshotKey(collection),
      collectionKeys: giftCollectionAliasKeys(collection),
      modelKey: giftSnapshotKey(model),
      backdropKey: giftSnapshotKey(backdrop),
      symbolKey: giftSnapshotKey(symbol),
      modelRarityPct: attrPercent(attr("model")),
      backdropRarityPct: attrPercent(attr("backdrop")),
      symbolRarityPct: attrPercent(attr("symbol")),
    };
  }

  function d1ComboForGiftPair(pair = {}, combosByKey = new Map()) {
    return findGiftComboForPair(pair, combosByKey);
  }

  function percentileNumber(values = [], percentile = 0.5) {
    const numbers = values.map(Number).filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
    if (!numbers.length) return 0;
    const index = Math.min(numbers.length - 1, Math.max(0, Math.floor((numbers.length - 1) * percentile)));
    return numbers[index];
  }

  function registryCollectionCandidatesForPair(pair = {}, collections = []) {
    const aliases = [...new Set([
      pair.collection,
      pair.collectionKey,
      ...(pair.collectionKeys || []),
      ...giftCollectionAliasKeys(pair.collection),
    ].filter(Boolean).map(giftSnapshotKey))];
    return (collections || []).filter((item) => aliases.includes(giftSnapshotKey(item.collectionKey || item.collection || "")));
  }

  function registryCollectionQualityForPair(collection = {}, pair = {}) {
    const entries = Object.values(collection.combinations || {});
    const isExact = (entry) => (
      giftSnapshotKey(entry?.model) === giftSnapshotKey(pair.model)
      && giftSnapshotKey(entry?.backdrop) === giftSnapshotKey(pair.backdrop)
      && giftSnapshotKey(entry?.symbol) === giftSnapshotKey(pair.symbol)
    );
    const isReliable = (entry) => Number(entry?.floorTon || 0) > 0 && Number(entry?.listedCount || 0) > 1;
    const reliableEntries = entries.filter(isReliable);
    const reliableExactEntries = reliableEntries.filter(isExact);
    const snapshotAt = new Date(collection.snapshotAt || 0).getTime() || 0;
    // Prefer a broad, multi-listing snapshot over a thin singular/plural alias.
    // Thin aliases are often a partial scanner result and must not set an estimate.
    return [reliableExactEntries.length, reliableEntries.length, entries.length, snapshotAt];
  }

  function bestRegistryCollectionForPair(pair = {}, collections = []) {
    const candidates = registryCollectionCandidatesForPair(pair, collections);
    if (!candidates.length) return null;
    return candidates.reduce((best, candidate) => {
      const bestQuality = registryCollectionQualityForPair(best, pair);
      const candidateQuality = registryCollectionQualityForPair(candidate, pair);
      for (let index = 0; index < candidateQuality.length; index += 1) {
        if (candidateQuality[index] !== bestQuality[index]) {
          return candidateQuality[index] > bestQuality[index] ? candidate : best;
        }
      }
      return best;
    });
  }

  function collectionComboEntriesForPair(pair = {}, collections = []) {
    const collection = bestRegistryCollectionForPair(pair, collections);
    return collection ? Object.values(collection.combinations || {}) : [];
  }

  function rarityPremiumMultiplier(pair = {}, modelEntries = [], backdropEntries = []) {
    const modelRarity = Number(pair.modelRarityPct || 0);
    const backdropRarity = Number(pair.backdropRarityPct || 0);
    const hasBothSignals = modelEntries.length > 0 && backdropEntries.length > 0;
    if (!hasBothSignals || !(modelRarity > 0 || backdropRarity > 0)) return 1;
    const modelBoost = modelRarity > 0 ? Math.min(1.18, Math.max(1, Math.sqrt(5 / Math.max(modelRarity, 0.25)))) : 1;
    const backdropBoost = backdropRarity > 0 ? Math.min(1.28, Math.max(1, Math.sqrt(4 / Math.max(backdropRarity, 0.2)))) : 1;
    return Math.min(1.35, modelBoost * backdropBoost);
  }

  function traitRegistryForCollection(pair = {}, collections = []) {
    const collection = bestRegistryCollectionForPair(pair, collections);
    return collection?.attributes || {};
  }

  function traitRarityFromRegistry(attributes = {}, type = "", value = "") {
    const key = giftSnapshotKey(value);
    if (!key) return 0;
    const bucket = attributes[String(type || "").toLowerCase()] || attributes[type] || {};
    const attr = bucket[key];
    return Number(attr?.rarity || attr?.rarityPct || attr?.rarity_percent || 0);
  }

  function giftTraitMetricsFromRegistry(pair = {}, collections = []) {
    const attributes = traitRegistryForCollection(pair, collections);
    const entries = [
      ["Model", "model", pair.model],
      ["Backdrop", "backdrop", pair.backdrop],
      ["Symbol", "symbol", pair.symbol],
    ];
    const traitMetrics = {};
    entries.forEach(([label, type, value]) => {
      if (!value) return;
      const rarity = traitRarityFromRegistry(attributes, type, value);
      if (rarity > 0) traitMetrics[label] = { type: label, value, rarity };
    });
    return traitMetrics;
  }

  function giftTraitMetricsFromStoredAttributes(pair = {}, attributesByKey = new Map()) {
    const traitMetrics = {};
    [["Model", "model", pair.modelKey], ["Backdrop", "backdrop", pair.backdropKey], ["Symbol", "symbol", pair.symbolKey]]
      .forEach(([label, type, valueKey]) => {
        if (!valueKey) return;
        const attribute = (pair.collectionKeys || [])
          .map((collectionKey) => attributesByKey.get(`${collectionKey}:${type}:${valueKey}`))
          .find(Boolean);
        if (attribute) traitMetrics[label] = attribute;
      });
    return traitMetrics;
  }

  function backdropValueFamily(backdrop = "") {
    const key = normalizeCollectibleAlias(backdrop);
    if (!key) return "";
    if (/(black|onyx|noir|midnight|night|dark|obsidian|charcoal|carbon|eclipse|shadow|void|raven)/.test(key)) return "dark";
    if (/(gold|golden|yellow|amber|honey|lemon|sun|solar|champagne)/.test(key)) return "gold";
    if (/(white|ivory|snow|pearl|cream|silver|platinum|diamond)/.test(key)) return "light";
    if (/(red|rose|ruby|coral|crimson|scarlet|pink)/.test(key)) return "warm";
    if (/(green|emerald|jade|mint|lime|olive|pistachio|shamrock)/.test(key)) return "green";
    if (/(blue|azure|aqua|cyan|teal|sky|navy|sapphire)/.test(key)) return "blue";
    if (/(purple|violet|lilac|lavender|amethyst|indigo)/.test(key)) return "purple";
    return "";
  }

  function effectiveBackdropRarityPct(backdrop = "", rarityPct = 0) {
    const rarity = Number(rarityPct || 0);
    return rarity;
  }

  const BACKDROP_MARKET_TIERS = {
    black: { tier: "S+", premium: 7.06 },
    onyxblack: { tier: "S", premium: 2 },
    midnightblue: { tier: "B", premium: 1.25 },
    gunmetal: { tier: "B", premium: 1.21 },
    fireengine: { tier: "B", premium: 1.19 },
    carmine: { tier: "B", premium: 1.17 },
    ivorywhite: { tier: "B", premium: 1.16 },
    celticblue: { tier: "B", premium: 1.11 },
    electricpurple: { tier: "C", premium: 1.08 },
    fandango: { tier: "C", premium: 1.08 },
    amber: { tier: "C", premium: 1.06 },
    mexicanpink: { tier: "C", premium: 1.06 },
    romansilver: { tier: "C", premium: 1.05 },
    raspberry: { tier: "C", premium: 1.05 },
    mustard: { tier: "C", premium: 1.04 },
    platinum: { tier: "C", premium: 1.04 },
    cyberpunk: { tier: "D+", premium: 1.01 },
    marineblue: { tier: "D+", premium: 1.01 },
    steelgrey: { tier: "D+", premium: 1 },
    electricindigo: { tier: "D+", premium: 1 },
    indigodye: { tier: "D+", premium: 1 },
    silverblue: { tier: "D+", premium: 1 },
    skyblue: { tier: "D+", premium: 1 },
    sapphire: { tier: "D+", premium: 1 },
    frenchblue: { tier: "D+", premium: 1 },
    satingold: { tier: "D+", premium: 1 },
    pacificcyan: { tier: "D+", premium: 1 },
    puregold: { tier: "D+", premium: 1 },
    englishviolet: { tier: "D+", premium: 1 },
    mysticpearl: { tier: "D+", premium: 1 },
    azureblue: { tier: "D+", premium: 1 },
    purple: { tier: "D+", premium: 1 },
    grape: { tier: "D+", premium: 1 },
    navyblue: { tier: "D+", premium: 1 },
    caramel: { tier: "D+", premium: 1 },
    darklilac: { tier: "D+", premium: 1 },
    burgundy: { tier: "D+", premium: 1 },
    lavender: { tier: "D+", premium: 1 },
    battleshipgrey: { tier: "D+", premium: 1 },
    cobaltblue: { tier: "D+", premium: 1 },
    cappuccino: { tier: "D+", premium: 1 },
    neonblue: { tier: "D+", premium: 1 },
    tomato: { tier: "D+", premium: 1 },
    sealbrown: { tier: "D+", premium: 1 },
    frenchviolet: { tier: "D+", premium: 1 },
    feldgrau: { tier: "D+", premium: 0.99 },
    moonstone: { tier: "D+", premium: 0.99 },
    persimmon: { tier: "D+", premium: 0.99 },
    oldgold: { tier: "D+", premium: 0.98 },
    aquamarine: { tier: "D+", premium: 0.98 },
    strawberry: { tier: "D", premium: 0.97 },
    desertsand: { tier: "D", premium: 0.97 },
    riflegreen: { tier: "D", premium: 0.97 },
    rosewood: { tier: "D", premium: 0.96 },
    turquoise: { tier: "D", premium: 0.96 },
    deepcyan: { tier: "D", premium: 0.95 },
    orange: { tier: "D", premium: 0.95 },
    coralred: { tier: "D", premium: 0.95 },
    burntsienna: { tier: "D", premium: 0.95 },
    chestnut: { tier: "D", premium: 0.95 },
    copper: { tier: "D", premium: 0.95 },
    pinegreen: { tier: "D", premium: 0.95 },
    carrotjuice: { tier: "D", premium: 0.95 },
    chocolate: { tier: "D", premium: 0.94 },
    darkgreen: { tier: "D", premium: 0.94 },
    malachite: { tier: "D", premium: 0.94 },
    pacificgreen: { tier: "D", premium: 0.93 },
    camogreen: { tier: "D", premium: 0.93 },
    jadegreen: { tier: "D", premium: 0.93 },
    lemongrass: { tier: "D", premium: 0.92 },
    shamrockgreen: { tier: "E", premium: 0.92 },
    gunshipgreen: { tier: "E", premium: 0.92 },
    rangergreen: { tier: "E", premium: 0.91 },
    pistachio: { tier: "E", premium: 0.91 },
    tacticalpine: { tier: "E", premium: 0.9 },
    lightolive: { tier: "E", premium: 0.9 },
    mintgreen: { tier: "E", premium: 0.9 },
    emerald: { tier: "E", premium: 0.9 },
    huntergreen: { tier: "E", premium: 0.9 },
    khakigreen: { tier: "E", premium: 0.9 },
  };

  function backdropMarketTier(backdrop = "") {
    return BACKDROP_MARKET_TIERS[giftSnapshotKey(backdrop)] || null;
  }

  function backdropMarketPremium(backdrop = "") {
    const tier = backdropMarketTier(backdrop);
    if (tier) return tier.premium;
    const family = backdropValueFamily(backdrop);
    if (family === "dark") return 1.25;
    if (family === "gold") return 1.05;
    if (family === "light") return 1.08;
    return 1;
  }

  function softBackdropPremiumBridge(targetBackdrop = "", comparableBackdrop = "") {
    const target = backdropMarketPremium(targetBackdrop);
    const comparable = backdropMarketPremium(comparableBackdrop);
    if (!(target > comparable) || !(comparable > 0)) return 1;
    return clampNumber(Math.sqrt(target / comparable), 1, 1.22);
  }

  function softModelRarityBridge(targetRarityPct = 0, comparableRarityPct = 0) {
    const target = Number(targetRarityPct || 0);
    const comparable = Number(comparableRarityPct || 0);
    if (!(target > 0) || !(comparable > 0)) return 1;
    return clampNumber(Math.sqrt(comparable / target), 0.85, 1.25);
  }

  function backdropFamilyEntries(pair = {}, entries = []) {
    const family = backdropValueFamily(pair.backdrop);
    if (!family) return [];
    return entries.filter((entry) => backdropValueFamily(entry.backdrop || "") === family);
  }

  function clampNumber(value = 0, min = 0, max = Number.POSITIVE_INFINITY) {
    const number = Number(value);
    if (!Number.isFinite(number)) return min;
    return Math.min(max, Math.max(min, number));
  }

  function estimateConfidenceForSignals(modelEntries = [], backdropEntries = [], familyEntries = []) {
    if (modelEntries.length >= 5 && backdropEntries.length >= 5) return "medium";
    if (modelEntries.length >= 3 && (backdropEntries.length >= 2 || familyEntries.length >= 8)) return "low";
    return "very-low";
  }

  function closestRarityBackdropEntries(pair = {}, entries = []) {
    const targetRarity = effectiveBackdropRarityPct(pair.backdrop, pair.backdropRarityPct);
    if (!(targetRarity > 0)) return [];
    const sameOrLower = entries
      .filter((entry) => Number(entry.backdropRarityPct || 0) > 0)
      .filter((entry) => {
        const entryRarity = effectiveBackdropRarityPct(entry.backdrop, entry.backdropRarityPct);
        return entryRarity >= targetRarity;
      })
      .sort((a, b) => {
        const aDelta = effectiveBackdropRarityPct(a.backdrop, a.backdropRarityPct) - targetRarity;
        const bDelta = effectiveBackdropRarityPct(b.backdrop, b.backdropRarityPct) - targetRarity;
        return aDelta - bDelta;
      });
    return sameOrLower.slice(0, Math.max(3, Math.min(12, sameOrLower.length)));
  }

  function rarityMatchedComparableEstimate(pair = {}, entries = [], modelEntries = [], sameBackdropEntries = [], fallbackBackdropEntries = []) {
    const currentModelFloor = percentileNumber(modelEntries.map((entry) => entry.floorTon), 0.25);
    const currentModelRarity = Number(pair.modelRarityPct || 0);
    const directCandidates = [...sameBackdropEntries, ...fallbackBackdropEntries];
    const broadCandidates = directCandidates.length ? directCandidates : entries;
    const candidates = broadCandidates
      .filter((entry) => entry.floorTon > 0)
      .filter((entry) => !currentModelRarity || Number(entry.modelRarityPct || 0) > 0)
      .sort((a, b) => {
        if (currentModelRarity) {
          const rarityDelta = Math.abs(Number(a.modelRarityPct || 0) - currentModelRarity) - Math.abs(Number(b.modelRarityPct || 0) - currentModelRarity);
          if (rarityDelta) return rarityDelta;
        }
        const aBackdropDelta = Math.abs(backdropMarketPremium(a.backdrop) - backdropMarketPremium(pair.backdrop));
        const bBackdropDelta = Math.abs(backdropMarketPremium(b.backdrop) - backdropMarketPremium(pair.backdrop));
        if (aBackdropDelta !== bBackdropDelta) return aBackdropDelta - bBackdropDelta;
        return a.floorTon - b.floorTon;
      })
      .slice(0, directCandidates.length ? 8 : 14);
    if (!candidates.length) return { estimateTon: 0, samples: 0, basis: "" };
    const sameModelSamples = candidates.filter((entry) => entry.modelKey === pair.modelKey).length;
    const adjusted = candidates.map((entry) => {
      const sameModel = entry.modelKey === pair.modelKey;
      const comparableModelEntries = entries.filter((candidate) => candidate.modelKey === entry.modelKey);
      const comparableModelFloor = percentileNumber(
        comparableModelEntries.length
          ? comparableModelEntries.map((modelEntry) => modelEntry.floorTon)
          : [entry.floorTon],
        0.25
      );
      const modelRatio = !sameModel && currentModelFloor > 0 && comparableModelFloor > 0
        ? clampNumber(currentModelFloor / comparableModelFloor, 0.55, 1.9)
        : 1;
      const modelRarityBridge = !sameModel
        ? softModelRarityBridge(pair.modelRarityPct, entry.modelRarityPct)
        : 1;
      const backdropBridge = softBackdropPremiumBridge(pair.backdrop, entry.backdrop);
      return entry.floorTon * modelRatio * modelRarityBridge * backdropBridge;
    });
    return {
      estimateTon: percentileNumber(adjusted, 0.35),
      samples: candidates.length,
      sameModelSamples,
      differentModelSamples: candidates.length - sameModelSamples,
      basis: sameModelSamples
        ? "same-model-backdrop-bridge"
        : (sameBackdropEntries.length
          ? "different-model-same-backdrop"
          : (fallbackBackdropEntries.length ? "different-model-lower-rarity-backdrop" : "broad-collection-rarity-backdrop")),
    };
  }

  function estimatedGiftComboFloorFromRegistry(pair = {}, collections = [], tonRate = 0) {
    const traitRegistry = traitRegistryForCollection(pair, collections);
    const pairModelRarity = Number(pair.modelRarityPct || 0) || traitRarityFromRegistry(traitRegistry, "model", pair.model);
    const pairBackdropRarity = Number(pair.backdropRarityPct || 0) || traitRarityFromRegistry(traitRegistry, "backdrop", pair.backdrop);
    const entries = collectionComboEntriesForPair(pair, collections)
      .map((entry) => ({
        ...entry,
        floorTon: Number(entry.floorTon || 0),
        modelKey: giftSnapshotKey(entry.model || ""),
        backdropKey: giftSnapshotKey(entry.backdrop || ""),
        modelRarityPct: traitRarityFromRegistry(traitRegistry, "model", entry.model),
        backdropRarityPct: traitRarityFromRegistry(traitRegistry, "backdrop", entry.backdrop),
      }))
      .filter((entry) => entry.floorTon > 0);
    if (!entries.length) return null;
    pair = { ...pair, modelRarityPct: pairModelRarity, backdropRarityPct: pairBackdropRarity };
    const modelKey = giftSnapshotKey(pair.model);
    const backdropKey = giftSnapshotKey(pair.backdrop);
    const modelEntries = entries.filter((entry) => entry.modelKey === modelKey);
    const backdropEntries = entries.filter((entry) => entry.backdropKey === backdropKey);
    const familyEntries = backdropFamilyEntries(pair, entries);
    const hasDirectBackdropEvidence = backdropEntries.length > 0 || familyEntries.length > 0;
    const collectionFloor = percentileNumber(entries.map((entry) => entry.floorTon), 0);
    const collectionMedian = percentileNumber(entries.map((entry) => entry.floorTon), 0.5);
    const collectionHigh = percentileNumber(entries.map((entry) => entry.floorTon), 0.9);
    const modelFloor = percentileNumber(modelEntries.map((entry) => entry.floorTon), 0.25);
    const backdropFloor = percentileNumber(backdropEntries.map((entry) => entry.floorTon), 0.25);
    const backdropFamilyFloor = percentileNumber(familyEntries.map((entry) => entry.floorTon), backdropValueFamily(pair.backdrop) === "dark" ? 0.45 : 0.35);
    const rarityBackdropEntries = closestRarityBackdropEntries(pair, entries);
    const comparable = rarityMatchedComparableEstimate(pair, entries, modelEntries, backdropEntries, rarityBackdropEntries);
    let estimateTon = 0;
    if (comparable.estimateTon > 0) estimateTon = comparable.estimateTon;
    else if (modelFloor > 0 && backdropFloor > 0) estimateTon = Math.sqrt(modelFloor * backdropFloor);
    else if (modelFloor > 0 && backdropFamilyFloor > 0) estimateTon = Math.sqrt(modelFloor * backdropFamilyFloor);
    else estimateTon = modelFloor || backdropFloor || backdropFamilyFloor;
    const rarityMultiplier = rarityPremiumMultiplier(pair, modelEntries, backdropEntries);
    const rawMarketPremium = backdropMarketPremium(pair.backdrop);
    const marketPremium = hasDirectBackdropEvidence ? 1 : clampNumber(rawMarketPremium, 0.9, 1.08);
    const marketTier = backdropMarketTier(pair.backdrop);
    estimateTon *= rarityMultiplier * marketPremium;
    const family = backdropValueFamily(pair.backdrop);
    const lowerBound = collectionFloor > 0 ? collectionFloor : 0;
    const upperBound = collectionHigh > 0
      ? collectionHigh * (family === "dark" ? 1.8 : 1.35)
      : Number.POSITIVE_INFINITY;
    estimateTon = clampNumber(estimateTon, lowerBound, upperBound);
    if (!(estimateTon > 0)) return null;
    const confidence = estimateConfidenceForSignals(modelEntries, backdropEntries, familyEntries);
    return {
      collection: pair.collection,
      model: pair.model,
      backdrop: pair.backdrop,
      floorTon: estimateTon,
      floorUsd: estimateTon * tonRate,
      floorStatus: "estimated",
      marketPlatform: "Estimated Value",
      source: "estimated-combo-value",
      listedCount: 0,
      snapshotAt: new Date().toISOString(),
      marketUpdatedAt: new Date().toISOString(),
      estimateConfidence: confidence,
      estimateSignals: {
        collectionFloorTon: collectionFloor,
        collectionMedianTon: collectionMedian,
        collectionHighTon: collectionHigh,
        modelFloorTon: modelFloor,
        backdropFloorTon: backdropFloor,
        backdropFamily: family,
        backdropFamilyFloorTon: backdropFamilyFloor,
        modelSamples: modelEntries.length,
        backdropSamples: backdropEntries.length,
        backdropFamilySamples: familyEntries.length,
        rarityMatchedSamples: comparable.samples,
        sameModelComparableSamples: comparable.sameModelSamples || 0,
        differentModelComparableSamples: comparable.differentModelSamples || 0,
        estimateBasis: comparable.basis || "model-backdrop-comps",
        modelRarityPct: Number(pair.modelRarityPct || 0),
        backdropRarityPct: Number(pair.backdropRarityPct || 0),
        rarityMultiplier,
        backdropMarketTier: marketTier?.tier || "",
        backdropMarketPremium: marketPremium,
      },
    };
  }

  async function priceWalletGiftsFromD1(gifts = [], tonRate = 0, context = "wallet-import") {
    // Preview prices are applied to the HTTP response only, never stored as live
    // wallet evidence. Skip D1 pricing reads/healing while UI fixtures are active.
    if (giftPricePreview.enabled()) {
      giftPricePreview.setTonRate(tonRate);
      return gifts.map((gift) => ({ ...gift, floorStatus: "unavailable", priceLoading: false }));
    }
    const started = Date.now();
    const pairsByKey = new Map();
    gifts.forEach((gift) => {
      const pair = giftFloorPairFromItem(gift);
      if (!pair) return;
      pairsByKey.set(giftComboPairKey(pair), pair);
    });
    const pairs = [...pairsByKey.values()];
    console.log(`[gift-import-pricing] ${context}: gifts=${gifts.length} uniqueCombos=${pairs.length}`);
    if (!pairs.length) {
      console.log(`[gift-import-pricing] ${context}: d1Batches=0 resolved=0 missing=${gifts.length} totalMs=${Date.now() - started}`);
      return gifts.map((gift) => ({ ...gift, floorStatus: "unavailable", priceLoading: false }));
    }
    const collectionStatsPromise = giftCollectionStatsSnapshotForPairs(pairs, { waitMs: 1200 });
    const modelStatsPromise = giftModelStatsSnapshotForPairs(pairs, { waitMs: 1200 });
    const salesPromise = settleWithin(d1GiftSalesBulk(pairs, 10), 4200, new Map());
    const lookupStarted = Date.now();
    const lookup = await d1GiftComboFloors(pairs);
    if (lookup.available) queueD1GiftSalesTargets(pairs);
    const lookupMs = Date.now() - lookupStarted;
    const combosByKey = new Map((lookup.combinations || []).map((combo) => [
      [combo.collection, combo.model, combo.backdrop].map(giftSnapshotKey).join(":"),
      combo,
    ]));
    if (lookup.available) {
      const freshCombosByKey = new Map([...combosByKey].filter(([, combo]) => isFreshGiftComboFloor(combo)));
      queueTelegramFloorTargets(missingGiftComboFloorPairs(pairs, freshCombosByKey));
    }
    const estimatesByKey = new Map((lookup.estimates || []).map((estimate) => [
      [estimate.collection, estimate.model, estimate.backdrop].map(giftSnapshotKey).join(":"),
      estimate,
    ]));
    let resolved = 0;
    let missing = 0;
    const priced = gifts.map((gift) => {
      const pair = giftFloorPairFromItem(gift);
      const combo = pair ? d1ComboForGiftPair(pair, combosByKey) : null;
      const thinListedCombo = combo && Number(combo.floorTon || 0) > 0 && Number(combo.listedCount || 0) <= 1;
      if (!combo || !isFreshGiftComboFloor(combo) || thinListedCombo) {
        // A sale is evidence of past demand, not a current floor. Keep recent
        // sales on the asset, but never let one replace a live market price.
        // The product contract is: exact backdrop floor only when >1 listings;
        // otherwise use the established estimator or show unavailable.
        const storedEstimate = pair ? d1ComboForGiftPair(pair, estimatesByKey) : null;
        const estimate = storedEstimate
          ? {
              ...storedEstimate,
              floorUsd: Number(storedEstimate.floorTon || 0) * tonRate,
              marketPlatform: "Estimated Value",
              marketUpdatedAt: storedEstimate.snapshotAt || "",
            }
          : (pair ? estimatedGiftComboFloorFromRegistry(pair, lookup.collections || [], tonRate) : null);
        if (estimate) {
          if (!storedEstimate) {
            ingestD1GiftEstimateHistory({
              collectionName: pair.collection,
              modelName: pair.model,
              backdropName: pair.backdrop,
              floorTon: estimate.floorTon,
              snapshotAt: estimate.snapshotAt || new Date().toISOString(),
            }).catch(() => null);
          }
          resolved += 1;
          return {
            ...gift,
            floorStatus: "estimated",
            floorTon: Number(estimate.floorTon || 0),
            floorUsd: Number(estimate.floorUsd || 0),
            marketplace: "",
            marketPlatform: "Estimated Value",
            marketUrl: "",
            marketUpdatedAt: estimate.marketUpdatedAt || "",
            snapshotAt: estimate.snapshotAt || "",
            listedCount: thinListedCombo ? Number(combo.listedCount || 0) : 0,
            source: "estimated-combo-value",
            floorSource: "estimate",
            estimateConfidence: estimate.estimateConfidence,
            estimateSignals: estimate.estimateSignals,
            ignoredFloorTon: thinListedCombo ? Number(combo.floorTon || 0) : 0,
            ignoredFloorReason: thinListedCombo ? "single-active-listing" : "",
            priceLoading: false,
          };
        }
        missing += 1;
        return {
          ...gift,
          floorStatus: "unavailable",
          floorTon: 0,
          floorUsd: 0,
          marketPlatform: "",
          marketUrl: "",
          marketUpdatedAt: "",
          source: "d1-combo-missing",
          priceLoading: false,
        };
      }
      const floorTon = Number(combo.floorTon || 0);
      resolved += 1;
      return {
        ...gift,
        floorStatus: "priced",
        floorTon,
        floorUsd: floorTon * tonRate,
        floorStars: Number(combo.floorStars || 0),
        marketplace: combo.marketplace || "",
        marketPlatform: combo.marketplace || "Backdrop Floor",
        marketUrl: combo.listingUrl || "",
        listingId: combo.listingId || "",
        snapshotAt: combo.snapshotAt || "",
        marketUpdatedAt: combo.snapshotAt || "",
        listedCount: Number(combo.listedCount || 0),
        source: "d1-backdrop-floor",
        floorSource: "backdrop",
        priceLoading: false,
      };
    });
    // A Telegram import is a D1 read path. It must not quietly trigger live
    // market reads that can change the result on the user's next screen.
    const healingScheduled = context === "telegram-miniapp-import" || !lookup.available
      ? 0
      : scheduleGiftComboFloorHeal(pairs, combosByKey, tonRate);
    if (healingScheduled) {
      console.log(`[gift-import-pricing] ${context}: exactHealScheduled=${healingScheduled}`);
    }
    const batchCount = Math.ceil(Math.max(1, pairs.length) / 100);
    const [collectionStats, modelStats, salesByPair] = await Promise.all([
      collectionStatsPromise,
      modelStatsPromise,
      salesPromise,
    ]);
    const collectionStatsByKey = new Map();
    collectionStats
      .filter((stats) => stats?.source === "dune")
      .forEach((stats) => {
        giftCollectionAliasKeys(stats.collection).forEach((key) => collectionStatsByKey.set(key, stats));
      });
    const modelStatsByKey = new Map();
    modelStats
      .filter((stats) => stats?.source === "dune")
      .forEach((stats) => {
        giftCollectionAliasKeys(stats.collection).forEach((collectionKey) => {
          modelStatsByKey.set(`${collectionKey}:${giftSnapshotKey(stats.model)}`, stats);
        });
      });
    const enriched = priced.map((gift) => {
      const pair = giftFloorPairFromItem(gift);
      const stats = giftCollectionAliasKeys(gift.collection || "").map((key) => collectionStatsByKey.get(key)).find(Boolean);
      const model = pair
        ? pair.collectionKeys.map((collectionKey) => modelStatsByKey.get(`${collectionKey}:${pair.modelKey}`)).find(Boolean)
        : null;
      return {
        ...gift,
        recentSales: pair ? (salesByPair.get(giftComboPairKey(pair)) || gift.recentSales || []) : (gift.recentSales || []),
        ...(stats ? { collectionStats: stats } : {}),
        ...(model ? { modelStats: model } : {}),
      };
    });
    console.log(`[gift-import-pricing] ${context}: d1Batches=${batchCount} d1Ms=${lookupMs} resolved=${resolved} missing=${missing} salesCombos=${salesByPair.size} collectionStats=${collectionStatsByKey.size} modelStats=${modelStatsByKey.size} totalMs=${Date.now() - started}`);
    return enriched;
  }

  async function d1GiftCollectionComboFloors(pairs = []) {
    const collections = [...new Set(pairs.flatMap((pair) => [
      pair.collection,
      pair.collectionKey,
      ...(pair.collectionKeys || []),
      ...giftCollectionAliasKeys(pair.collection),
    ]).filter(Boolean))];
    if (!collections.length) return { combinations: [], coverage: [], available: false };
    const cacheTtlMs = 5 * 60 * 1000;
    const now = Date.now();
    const cachedCollections = new Map();
    const fetchCollections = [];
    let registryResponded = false;
    collections.forEach((collection) => {
      const aliasKeys = [...new Set([
        collection,
        giftSnapshotKey(collection),
        ...giftCollectionAliasKeys(collection),
      ].filter(Boolean).map(giftSnapshotKey))];
      const cached = aliasKeys
        .map((aliasKey) => giftComboCollectionCache.get(aliasKey))
        .find((entry) => entry?.expiresAt > now && entry.value);
      if (cached) {
        cachedCollections.set(giftSnapshotKey(cached.value.collectionKey || cached.value.collection || collection), cached.value);
        return;
      }
      fetchCollections.push(collection);
    });
    try {
      const collectionChunkSize = Math.max(5, Math.min(25, Number(process.env.GIFT_COLLECTION_COMBO_CHUNK_SIZE || 20)));
      const collectionChunks = Array.from({ length: Math.ceil(fetchCollections.length / collectionChunkSize) }, (_, index) => fetchCollections.slice(index * collectionChunkSize, index * collectionChunkSize + collectionChunkSize));
      const payloadCollections = [];
      const concurrentCollectionReads = Math.max(1, Math.min(4, Number(process.env.GIFT_COLLECTION_COMBO_CONCURRENCY || 4)));
      const appendPayloadCollections = (payloads = []) => {
        payloads.forEach((payload) => {
          if (payload) registryResponded = true;
          if (Array.isArray(payload?.collections)) payloadCollections.push(...payload.collections);
        });
      };
      for (let index = 0; index < collectionChunks.length; index += concurrentCollectionReads) {
        const batchStarted = Date.now();
        const batchNumber = Math.floor(index / concurrentCollectionReads) + 1;
        const batchChunks = collectionChunks.slice(index, index + concurrentCollectionReads);
        const responses = await Promise.all(batchChunks.map(async (collectionsChunk) => {
          try {
            return await d1RegistryJson("/collection-combos", {
                method: "POST",
                body: { collections: collectionsChunk },
              }, 15000);
          } catch {
            return null;
          }
        }));
        appendPayloadCollections(responses);
        if (batchChunks.length) {
          console.log(`[gift-d1-lookup] collectionBatch=${batchNumber}/${Math.ceil(collectionChunks.length / concurrentCollectionReads)} chunks=${batchChunks.length} collections=${batchChunks.reduce((sum, chunk) => sum + chunk.length, 0)} ms=${Date.now() - batchStarted}`);
        }
      }
      const returnedCollectionKeys = () => new Set(payloadCollections.flatMap((collection) => [
        collection.collection,
        collection.collectionKey,
        ...giftCollectionAliasKeys(collection.collection || collection.collectionKey || ""),
      ].filter(Boolean).map(giftSnapshotKey)));
      const firstPassKeys = returnedCollectionKeys();
      const retryCollections = fetchCollections.filter((collection) => {
        const aliases = [collection, giftSnapshotKey(collection), ...giftCollectionAliasKeys(collection)].filter(Boolean).map(giftSnapshotKey);
        return !aliases.some((key) => firstPassKeys.has(key));
      });
      if (retryCollections.length && (registryResponded || cachedCollections.size)) {
        const retryChunkSize = Math.max(1, Math.min(10, Number(process.env.GIFT_COLLECTION_COMBO_RETRY_CHUNK_SIZE || 8)));
        const retryChunks = Array.from({ length: Math.ceil(retryCollections.length / retryChunkSize) }, (_, index) => retryCollections.slice(index * retryChunkSize, index * retryChunkSize + retryChunkSize));
        for (let index = 0; index < retryChunks.length; index += concurrentCollectionReads) {
          const batchStarted = Date.now();
          const batchNumber = Math.floor(index / concurrentCollectionReads) + 1;
          const batchChunks = retryChunks.slice(index, index + concurrentCollectionReads);
          const responses = await Promise.all(batchChunks.map(async (collectionsChunk) => {
            try {
              return await d1RegistryJson("/collection-combos", {
                  method: "POST",
                  body: { collections: collectionsChunk },
                }, 12000);
            } catch {
              return null;
            }
          }));
          appendPayloadCollections(responses);
          console.log(`[gift-d1-lookup] collectionRetry=${batchNumber}/${Math.ceil(retryChunks.length / concurrentCollectionReads)} chunks=${batchChunks.length} collections=${batchChunks.reduce((sum, chunk) => sum + chunk.length, 0)} ms=${Date.now() - batchStarted}`);
        }
      }
      const collectionMaps = new Map();
      const coverage = new Map();
      cachedCollections.forEach((collection, collectionKey) => {
        collectionMaps.set(collectionKey, collection);
        coverage.set(collectionKey, collection.snapshotAt || "");
      });
      payloadCollections.forEach((collection) => {
        const collectionKey = giftSnapshotKey(collection.collectionKey || collection.collection || "");
        if (!collectionKey) return;
        giftComboCollectionCache.set(collectionKey, { value: collection, expiresAt: now + cacheTtlMs });
        coverage.set(collectionKey, collection.snapshotAt || "");
        collectionMaps.set(collectionKey, collection);
      });
      const combinations = [];
      const seen = new Set();
      pairs.forEach((pair) => {
        const targetKey = [pair.model, pair.backdrop].map(giftSnapshotKey).join(":");
        const collectionAliases = [...new Set([
          pair.collection,
          pair.collectionKey,
          ...(pair.collectionKeys || []),
          ...giftCollectionAliasKeys(pair.collection),
        ].filter(Boolean).map(giftSnapshotKey))];
        for (const collectionKey of collectionAliases) {
          const collection = collectionMaps.get(collectionKey);
          const entry = collection?.combinations?.[targetKey];
          if (!entry) continue;
          const resultKey = [pair.collectionKey, pair.modelKey, pair.backdropKey].join(":");
          if (seen.has(resultKey)) break;
          seen.add(resultKey);
          combinations.push({
            collection: collection.collection || pair.collection,
            model: entry.model || pair.model,
            backdrop: entry.backdrop || pair.backdrop,
            symbol: entry.symbol || pair.symbol,
            floorTon: Number(entry.floorTon || 0),
            floorStars: Number(entry.floorStars || 0),
            listedCount: Number(entry.listedCount || 0),
            marketplace: entry.marketplace || "",
            listingUrl: entry.listingUrl || "",
            listingId: entry.listingId || "",
            snapshotAt: entry.snapshotAt || collection.snapshotAt || "",
            source: collection.source || "gift-combo-d1",
          });
          break;
        }
      });
      return {
        combinations,
        coverage: [...coverage].map(([collectionKey, snapshotAt]) => ({ collectionKey, snapshotAt })),
        collections: [...collectionMaps.values()],
        available: registryResponded || cachedCollections.size > 0,
      };
    } catch {
      return { combinations: [], coverage: [], collections: [], available: false };
    }
  }

  async function ingestD1GiftCombo(record = {}) {
    const registryUrl = d1GiftRegistryUrl || publicGiftRegistryUrl;
    if (!registryUrl || !d1GiftIngestSecret || !(Number(record.floorTon || 0) > 0)) return false;
    try {
      await marketJson(`${registryUrl}/ingest/combo`, {
        method: "POST",
        headers: { authorization: `Bearer ${d1GiftIngestSecret}` },
        body: {
          collection: record.collectionName || record.collection,
          model: record.modelName || record.model,
          backdrop: record.backdropName || record.backdrop,
          symbol: record.symbolName || record.symbol,
          floorTon: record.floorTon,
          listedCount: record.listedCount,
          marketplace: record.marketplace || record.marketPlatform || "",
          listingUrl: record.listingUrl || record.marketUrl || "",
          listingId: record.listingId || "",
          snapshotAt: record.timestamp || record.snapshotAt || new Date().toISOString(),
          source: record.source || "thermos-exact",
        },
      }, 15000);
      return true;
    } catch (error) {
      console.warn(`[gift-combo-d1] ingest failed for ${record.collectionName || record.collection} / ${record.modelName || record.model} / ${record.backdropName || record.backdrop}: ${String(error.message || error).slice(0, 160)}`);
      return false;
    }
  }

  async function ingestD1GiftEstimateHistory(record = {}) {
    const registryUrl = d1GiftRegistryUrl || publicGiftRegistryUrl;
    if (!registryUrl || !d1GiftIngestSecret || !(Number(record.floorTon || 0) > 0)) return false;
    try {
      await marketJson(`${registryUrl}/ingest/estimate-history`, {
        method: "POST",
        headers: { authorization: `Bearer ${d1GiftIngestSecret}` },
        body: {
          collection: record.collectionName || record.collection,
          model: record.modelName || record.model,
          backdrop: record.backdropName || record.backdrop,
          floorTon: record.floorTon,
          snapshotAt: record.timestamp || record.snapshotAt || new Date().toISOString(),
        },
      }, 15000);
      return true;
    } catch (error) {
      console.warn(`[gift-estimate-d1] ingest failed for ${record.collectionName || record.collection} / ${record.modelName || record.model} / ${record.backdropName || record.backdrop}: ${String(error.message || error).slice(0, 160)}`);
      return false;
    }
  }

  async function thermosExactGiftComboFloor(collectionName = "", modelName = "", backdropName = "", symbolName = "", tonRate = 0) {
    if (!collectionName || !modelName || !backdropName) return null;
    try {
      const collections = await thermosGiftCollections();
      const collectionRow = bestThermosGiftCollection(collections, [collectionName]);
      const canonicalName = thermosCollectionName(collectionRow) || collectionName;
      const payload = await marketJson("https://proxy.thermos.gifts/api/v1/gifts", {
        method: "POST",
        body: {
          ordering: "PRICE_ASC",
          page: 1,
          per_page: 1,
          query: "",
          price_range: null,
          number: null,
          collections: [canonicalName],
          models: [modelName],
          backdrops: [backdropName],
          markets: [],
        },
      }, 8000);
      const item = Array.isArray(payload?.items) ? payload.items[0] : null;
      const floorTon = nanoTon(item?.price);
      if (!(floorTon > 0)) return null;
      const marketplace = String(item?.marketplace || item?.market || "");
      const listingId = String(item?.id || item?.listing_id || item?.listingId || "");
      const listingUrl = String(item?.url || item?.link || item?.listingUrl || "");
      const record = {
        collection: canonicalName,
        collectionName: canonicalName,
        collectionKey: giftSnapshotKey(canonicalName),
        model: item?.model?.name || modelName,
        modelName: item?.model?.name || modelName,
        modelKey: giftSnapshotKey(item?.model?.name || modelName),
        backdrop: item?.backdrop?.name || backdropName,
        backdropName: item?.backdrop?.name || backdropName,
        backdropKey: giftSnapshotKey(item?.backdrop?.name || backdropName),
        symbol: "",
        symbolName: "",
        symbolKey: "",
        timestamp: new Date().toISOString(),
        floorTon,
        floorUsd: floorTon * tonRate,
        tonUsdRate: tonRate,
        source: "thermos-exact",
        listedCount: Number(payload?.count || 0),
        marketplace,
        marketPlatform: marketplace,
        listingId,
        listingUrl,
        marketUrl: listingUrl,
        marketUpdatedAt: new Date().toISOString(),
      };
      await Promise.all([
        appendGiftComboFloorSnapshot(record),
        ingestD1GiftCombo(record),
      ]);
      return record;
    } catch (error) {
      console.warn(`[gift-combo-exact] ${collectionName} / ${modelName} / ${backdropName} / ${symbolName}: ${String(error.message || error).slice(0, 160)}`);
      return null;
    }
  }

  function missingGiftComboFloorPairs(pairs = [], combosByKey = new Map()) {
    const seen = new Set();
    const missing = [];
    pairs.forEach((pair) => {
      if (!pair.backdropKey) return;
      const aliases = [...new Set([pair.collection, pair.collectionKey, ...(pair.collectionKeys || [])].filter(Boolean))];
      const hasCombo = aliases.some((collection) => combosByKey.has([collection, pair.model, pair.backdrop].map(giftSnapshotKey).join(":")));
      if (hasCombo) return;
      const requestKey = giftComboPairKey(pair);
      if (seen.has(requestKey)) return;
      seen.add(requestKey);
      missing.push(pair);
    });
    return missing;
  }

  function giftComboPairKey(pair = {}) {
    return [
      pair.collectionKey || giftSnapshotKey(pair.collection),
      pair.modelKey || giftSnapshotKey(pair.model),
      pair.backdropKey || giftSnapshotKey(pair.backdrop),
    ].join(":");
  }

  function rememberGiftComboExactMiss(pair = {}) {
    const key = giftComboPairKey(pair);
    if (key && !key.endsWith("::")) giftComboExactMissCache.set(key, Date.now() + 15 * 60 * 1000);
  }

  function hasRecentGiftComboExactMiss(pair = {}) {
    const key = giftComboPairKey(pair);
    const expiresAt = key ? Number(giftComboExactMissCache.get(key) || 0) : 0;
    if (expiresAt > Date.now()) return true;
    if (key) giftComboExactMissCache.delete(key);
    return false;
  }

  function giftComboSnapshotAgeMs(combo = {}) {
    const time = new Date(combo.snapshotAt || combo.marketUpdatedAt || combo.timestamp || 0).getTime();
    return time > 0 ? Date.now() - time : Number.POSITIVE_INFINITY;
  }

  function isFreshGiftComboFloor(combo = {}) {
    if (!(Number(combo.floorTon || 0) > 0)) return false;
    const maxAgeMs = Math.max(5 * 60 * 1000, Number(process.env.GIFT_COMBO_MAX_FLOOR_AGE_MS || 6 * 60 * 60 * 1000));
    return giftComboSnapshotAgeMs(combo) <= maxAgeMs;
  }

  function findGiftComboForPair(pair = {}, combosByKey = new Map()) {
    const collectionAliases = [...new Set([
      pair.collection,
      pair.collectionKey,
      ...(pair.collectionKeys || []),
      ...giftCollectionAliasKeys(pair.collection),
    ].filter(Boolean))];
    const matches = collectionAliases
      .map((collection) => combosByKey.get([collection, pair.model, pair.backdrop].map(giftSnapshotKey).join(":")))
      .filter(Boolean);
    if (!matches.length) return null;
    // Alias records represent the same gift collection from separate scanners.
    // Use the lowest verified active floor across them; recency only breaks ties.
    const activeMatches = matches.filter((candidate) => Number(candidate?.floorTon || 0) > 0);
    const reliableMatches = activeMatches.filter((candidate) => Number(candidate?.listedCount || 0) > 1);
    const candidates = reliableMatches.length ? reliableMatches : (activeMatches.length ? activeMatches : matches);
    return candidates.reduce((best, candidate) => {
      const bestFloor = Number(best?.floorTon || Infinity);
      const candidateFloor = Number(candidate?.floorTon || Infinity);
      if (candidateFloor !== bestFloor) return candidateFloor < bestFloor ? candidate : best;
      const bestAt = new Date(best?.snapshotAt || 0).getTime() || 0;
      const candidateAt = new Date(candidate?.snapshotAt || 0).getTime() || 0;
      return candidateAt > bestAt ? candidate : best;
    });
  }

  function hasRecentGiftComboStaleRefresh(pair = {}) {
    const key = giftComboPairKey(pair);
    const expiresAt = key ? Number(giftComboStaleRefreshCache.get(key) || 0) : 0;
    if (expiresAt > Date.now()) return true;
    if (key) giftComboStaleRefreshCache.delete(key);
    return false;
  }

  function rememberGiftComboStaleRefresh(pair = {}) {
    const key = giftComboPairKey(pair);
    const cooldownMs = Math.max(60 * 1000, Number(process.env.GIFT_COMBO_STALE_HEAL_COOLDOWN_MS || 15 * 60 * 1000));
    if (key && !key.endsWith("::")) giftComboStaleRefreshCache.set(key, Date.now() + cooldownMs);
    if (giftComboStaleRefreshCache.size > 2000) {
      const now = Date.now();
      for (const [cacheKey, expiresAt] of giftComboStaleRefreshCache.entries()) {
        if (expiresAt <= now || giftComboStaleRefreshCache.size > 2000) giftComboStaleRefreshCache.delete(cacheKey);
      }
    }
  }

  function scheduleStaleGiftComboFloorHeal(pairs = [], combosByKey = new Map(), tonRate = 0) {
    const maxAgeMs = Math.max(5 * 60 * 1000, Number(process.env.GIFT_COMBO_STALE_HEAL_MAX_AGE_MS || 60 * 60 * 1000));
    const scheduleLimit = Math.max(0, Number(process.env.GIFT_COMBO_STALE_HEAL_SCHEDULE_LIMIT || 250));
    if (!scheduleLimit || !pairs.length) return 0;
    const scheduled = [];
    const seen = new Set();
    for (const pair of pairs) {
      if (!pair.backdropKey) continue;
      const combo = findGiftComboForPair(pair, combosByKey);
      if (!combo || !(Number(combo.floorTon || 0) > 0)) continue;
      if (giftComboSnapshotAgeMs(combo) < maxAgeMs) continue;
      const requestKey = giftComboPairKey(pair);
      if (!requestKey || seen.has(requestKey) || giftComboHealJobs.has(requestKey) || hasRecentGiftComboStaleRefresh(pair)) continue;
      seen.add(requestKey);
      giftComboHealJobs.add(requestKey);
      scheduled.push(pair);
      if (scheduled.length >= scheduleLimit) break;
    }
    if (!scheduled.length) return 0;
    Promise.resolve()
      .then(async () => {
        await mapLimit(scheduled, 1, async (pair) => {
          try {
            await thermosExactGiftComboFloor(pair.collection, pair.model, pair.backdrop, pair.symbol, tonRate);
          } finally {
            rememberGiftComboStaleRefresh(pair);
            giftComboHealJobs.delete(giftComboPairKey(pair));
          }
        });
      })
      .catch(() => {
        scheduled.forEach((pair) => {
          rememberGiftComboStaleRefresh(pair);
          giftComboHealJobs.delete(giftComboPairKey(pair));
        });
      });
    return scheduled.length;
  }

  function scheduleGiftComboFloorHeal(pairs = [], combosByKey = new Map(), tonRate = 0) {
    const scheduleLimit = Math.max(0, Number(process.env.GIFT_COMBO_EXACT_HEAL_SCHEDULE_LIMIT || 250));
    const missing = missingGiftComboFloorPairs(pairs, combosByKey)
      .slice(0, scheduleLimit)
      .filter((pair) => {
        if (hasRecentGiftComboExactMiss(pair)) return false;
        const requestKey = giftComboPairKey(pair);
        if (giftComboHealJobs.has(requestKey)) return false;
        giftComboHealJobs.add(requestKey);
        return true;
      });
    if (!missing.length) return 0;
    Promise.resolve()
      .then(async () => {
        await mapLimit(missing, 1, async (pair) => {
          try {
            const combo = await thermosExactGiftComboFloor(pair.collection, pair.model, pair.backdrop, pair.symbol, tonRate);
            if (!combo) rememberGiftComboExactMiss(pair);
          } finally {
            giftComboHealJobs.delete(giftComboPairKey(pair));
          }
        });
      })
      .catch(() => {
        missing.forEach((pair) => giftComboHealJobs.delete(giftComboPairKey(pair)));
      });
    return missing.length;
  }

  async function healMissingGiftComboFloors(pairs = [], combosByKey = new Map(), tonRate = 0) {
    const missing = missingGiftComboFloorPairs(pairs, combosByKey).filter((pair) => !hasRecentGiftComboExactMiss(pair));
    const limit = Math.max(0, Number(process.env.GIFT_COMBO_EXACT_HEAL_LIMIT || 250));
    if (!limit || !missing.length) return [];
    const selected = missing.slice(0, limit);
    const healed = await mapLimit(selected, 1, async (pair) => {
      const combo = await thermosExactGiftComboFloor(pair.collection, pair.model, pair.backdrop, pair.symbol, tonRate);
      if (!combo) rememberGiftComboExactMiss(pair);
      return combo;
    });
    return healed.filter((combo) => combo && Number(combo.floorTon || 0) > 0);
  }

  async function thermosGiftComboFloor(collectionName = "", modelName = "", backdropName = "", symbolName = "", tonRate = 0) {
    if (!collectionName || !modelName || !backdropName) return null;
    const d1Floor = await d1GiftComboFloor(collectionName, modelName, backdropName, symbolName);
    if (d1Floor) {
      return {
        ...d1Floor,
        floorUsd: Number(d1Floor.floorTon || 0) * tonRate,
        tonUsdRate: tonRate,
      };
    }
    try {
      const payload = await marketJson("https://proxy.thermos.gifts/api/v1/gifts", {
        method: "POST",
        body: {
          ordering: "PRICE_ASC",
          page: 1,
          per_page: 1,
          query: "",
          collections: [collectionName],
          models: [modelName],
          backdrops: [backdropName],
          markets: [],
        },
      }, 10000);
      const item = Array.isArray(payload?.items) ? payload.items[0] : null;
      const floorTon = nanoTon(item?.price);
      if (!(floorTon > 0)) return null;
      const record = {
        collectionKey: giftSnapshotKey(collectionName),
        collectionName,
        modelKey: giftSnapshotKey(modelName),
        modelName,
        backdropKey: giftSnapshotKey(backdropName),
        backdropName,
        symbolKey: "",
        symbolName: "",
        timestamp: new Date().toISOString(),
        floorTon,
        floorUsd: floorTon * tonRate,
        tonUsdRate: tonRate,
        source: "thermos-combo",
        listedCount: Number(payload?.count || 0),
        marketUpdatedAt: new Date().toISOString(),
      };
      await appendGiftComboFloorSnapshot(record);
      return record;
    } catch {
      return null;
    }
  }

  function estimatedComboFloorPayload({ estimate = null, collectionName = "", modelName = "", backdropName = "", tonRate = 0, comboHistory = [], ignoredFloor = null } = {}) {
    if (!estimate) return null;
    const latestStoredEstimate = comboHistory
      .filter((point) => point?.estimate === true && Number(point.floorTon || 0) > 0)
      .sort((left, right) => new Date(left.timestamp || 0) - new Date(right.timestamp || 0))
      .at(-1);
    const effectiveEstimate = latestStoredEstimate
      ? {
          ...estimate,
          floorTon: Number(latestStoredEstimate.floorTon || 0),
          floorUsd: Number(latestStoredEstimate.floorTon || 0) * tonRate,
          snapshotAt: latestStoredEstimate.timestamp || estimate.snapshotAt,
          marketUpdatedAt: latestStoredEstimate.timestamp || estimate.marketUpdatedAt,
        }
      : estimate;
    return {
      ...effectiveEstimate,
      volume24hTon: 0,
      volume24hUsd: 0,
      change24hPct: 0,
      recentSales: [],
      canonicalName: collectionName,
      modelName,
      backdropName,
      tonUsdRate: tonRate,
      listedCount: ignoredFloor ? Number(ignoredFloor.listedCount || 0) : Number(effectiveEstimate.listedCount || 0),
      ignoredFloorTon: ignoredFloor ? Number(ignoredFloor.floorTon || 0) : 0,
      ignoredFloorReason: ignoredFloor ? "single-active-listing" : "",
      floorHistory: comboHistory,
      floorHistorySource: comboHistory.length >= 2 ? "tontrack-estimate-history" : "",
    };
  }

  async function estimatedComboFloorPayloadWithHistory({ estimate = null, collectionName = "", modelName = "", backdropName = "", symbolName = "", tonRate = 0, comboHistory = [], ignoredFloor = null } = {}) {
    if (!estimate) return null;
    if (!comboHistory.length && Number(estimate.floorTon || 0) > 0) {
      await ingestD1GiftEstimateHistory({
        collectionName,
        modelName,
        backdropName,
        symbolName,
        floorTon: estimate.floorTon,
        snapshotAt: estimate.snapshotAt || new Date().toISOString(),
      });
      comboHistory = await d1GiftComboHistory(collectionName, modelName, backdropName, symbolName, { preferDirect: true });
    }
    return estimatedComboFloorPayload({ estimate, collectionName, modelName, backdropName, tonRate, comboHistory, ignoredFloor });
  }

  function bestThermosGiftCollection(collections = [], aliases = []) {
    const aliasKeys = aliases.map(giftSnapshotKey).filter(Boolean);
    const singularKeys = aliasKeys.map((key) => key.endsWith("s") ? key.slice(0, -1) : key);
    const pluralKeys = aliasKeys.map((key) => `${key}s`);
    const allKeys = [...new Set([...aliasKeys, ...singularKeys, ...pluralKeys])].filter(Boolean);
    return collections.find((item) => allKeys.includes(giftSnapshotKey(thermosCollectionName(item))))
      || collections.find((item) => collectibleAliasMatches(aliases, thermosCollectionName(item)))
      || collections.find((item) => collectibleAliasIncludes(aliases, thermosCollectionName(item)))
      || collections.find((item) => {
        const nameKey = giftSnapshotKey(thermosCollectionName(item));
        return allKeys.some((key) => key && (nameKey.includes(key) || key.includes(nameKey)));
      })
      || null;
  }

  async function thermosGiftFloorLookup(aliasObject = {}, aliases = [], tonRate = 0) {
    const traits = giftTraitLookup(aliasObject.attributes || []);
    const requestedCollectionName = [aliasObject.name, aliasObject.item, aliasObject.title, ...aliases]
      .find((value) => value && !/^(?:0:|EQ|UQ)[A-Za-z0-9_:-]+$/.test(String(value))) || "";
    const requestedModelName = traits.model || "";
    const requestedBackdropName = traits.backdrop || "";
    const requestedSymbolName = traits.symbol || "";
    if (requestedCollectionName && requestedModelName && requestedBackdropName) {
      const [d1Floor, comboHistory] = await Promise.all([
        d1GiftComboFloor(requestedCollectionName, requestedModelName, requestedBackdropName),
        d1GiftComboHistory(requestedCollectionName, requestedModelName, requestedBackdropName),
      ]);
      const singleListingFloor = d1Floor && Number(d1Floor.floorTon || 0) > 0 && Number(d1Floor.listedCount || 0) <= 1;
      if (d1Floor && !singleListingFloor) {
        return {
          floorTon: Number(d1Floor.floorTon || 0),
          floorUsd: Number(d1Floor.floorTon || 0) * tonRate,
          volume24hTon: 0,
          volume24hUsd: 0,
          change24hPct: 0,
          sales24h: 0,
          totalSupply: 0,
          holders: 0,
          listedCount: Number(d1Floor.listedCount || 0),
          athFloorUsd: 0,
          recentSales: [],
          canonicalName: d1Floor.collection || requestedCollectionName,
          modelName: d1Floor.model || requestedModelName,
          backdropName: d1Floor.backdrop || requestedBackdropName,
          marketPlatform: d1Floor.marketplace || "D1 Backdrop Floor",
          marketUrl: d1Floor.listingUrl || "",
          source: d1Floor.source || "thermos-combo",
          tonUsdRate: tonRate,
          floorHistory: comboHistory,
          floorHistorySource: comboHistory.length >= 2 ? "tontrack-combo-registry" : "",
        };
      }
      const coverage = await d1GiftComboFloors([{
        collection: requestedCollectionName,
        model: requestedModelName,
        backdrop: requestedBackdropName,
      }]);
      if (coverage.coverage?.length) {
        const estimate = estimatedGiftComboFloorFromRegistry({
          ...(giftFloorPairFromItem({ collection: requestedCollectionName, attributes: aliasObject.attributes || [] }) || {}),
          collection: requestedCollectionName,
          model: requestedModelName,
          backdrop: requestedBackdropName,
          symbol: requestedSymbolName,
          collectionKey: giftSnapshotKey(requestedCollectionName),
          collectionKeys: giftCollectionAliasKeys(requestedCollectionName),
          modelKey: giftSnapshotKey(requestedModelName),
          backdropKey: giftSnapshotKey(requestedBackdropName),
          symbolKey: giftSnapshotKey(requestedSymbolName),
        }, coverage.collections || [], tonRate);
        if (estimate) {
          return estimatedComboFloorPayload({
            estimate,
            collectionName: requestedCollectionName,
            modelName: requestedModelName,
            backdropName: requestedBackdropName,
            tonRate,
            comboHistory,
            ignoredFloor: singleListingFloor ? d1Floor : null,
          });
        }
        return {
          floorTon: 0,
          floorUsd: 0,
          volume24hTon: 0,
          volume24hUsd: 0,
          change24hPct: 0,
          recentSales: [],
          canonicalName: requestedCollectionName,
          modelName: requestedModelName,
          backdropName: requestedBackdropName,
          marketPlatform: "",
          source: "d1-combo-missing",
          tonUsdRate: tonRate,
          floorHistory: comboHistory,
          floorHistorySource: comboHistory.length >= 2 ? "tontrack-combo-registry" : "",
        };
      }
    }
    const collections = await thermosGiftCollections();
    const collectionRow = bestThermosGiftCollection(collections, aliases);
    const collectionName = thermosCollectionName(collectionRow)
      || aliases.find((value) => value && !/^(?:0:|EQ|UQ)[A-Za-z0-9_:-]+$/.test(String(value))) || "";
    const base = collectionRow ? normalizeThermosCollection(collectionRow, tonRate) : {};
    const modelName = traits.model || "";
    const backdropName = traits.backdrop || "";
    const symbolName = traits.symbol || "";
    let modelFloor = null;
    let comboFloor = null;
    let comboHistory = [];
    if (collectionName && modelName) {
      const modelPayload = await thermosGiftModelPayload(collectionName, { tonRate });
      modelFloor = modelPayload.models.find((model) => giftSnapshotKey(model.model) === giftSnapshotKey(modelName)) || null;
      if (modelPayload.models.length) appendGiftModelFloorSnapshots(collectionName, modelPayload).catch(() => null);
      if (backdropName) {
        [comboFloor, comboHistory] = await Promise.all([
          thermosGiftComboFloor(collectionName, modelName, backdropName, "", tonRate),
          d1GiftComboHistory(collectionName, modelName, backdropName),
        ]);
      }
    }
    if (modelName && backdropName && !comboFloor) {
      const coverage = await d1GiftComboFloors([{
        collection: collectionName,
        model: modelName,
        backdrop: backdropName,
        symbol: symbolName,
      }]);
      const estimate = estimatedGiftComboFloorFromRegistry({
        ...(giftFloorPairFromItem({ collection: collectionName, attributes: aliasObject.attributes || [] }) || {}),
        collection: collectionName,
        model: modelName,
        backdrop: backdropName,
        collectionKey: giftSnapshotKey(collectionName),
        collectionKeys: giftCollectionAliasKeys(collectionName),
        modelKey: giftSnapshotKey(modelName),
        backdropKey: giftSnapshotKey(backdropName),
        symbolKey: giftSnapshotKey(symbolName),
      }, coverage.collections || [], tonRate);
      if (estimate) {
        return estimatedComboFloorPayloadWithHistory({
          estimate,
          collectionName,
          modelName,
          backdropName,
          symbolName,
          tonRate,
          comboHistory,
        });
      }
      return {
        floorTon: 0,
        floorUsd: 0,
        volume24hTon: 0,
        volume24hUsd: 0,
        change24hPct: 0,
        recentSales: [],
        canonicalName: collectionName,
        modelName,
        backdropName,
        marketPlatform: "",
        source: "thermos-combo-missing",
        tonUsdRate: tonRate,
        floorHistory: comboHistory,
        floorHistorySource: comboHistory.length >= 2 ? "tontrack-combo-registry" : "",
      };
    }
    if (modelName && backdropName && comboFloor && Number(comboFloor.floorTon || 0) > 0 && Number(comboFloor.listedCount || 0) <= 1) {
      const coverage = await d1GiftComboFloors([{
        collection: collectionName,
        model: modelName,
        backdrop: backdropName,
        symbol: symbolName,
      }]);
      const estimate = estimatedGiftComboFloorFromRegistry({
        ...(giftFloorPairFromItem({ collection: collectionName, attributes: aliasObject.attributes || [] }) || {}),
        collection: collectionName,
        model: modelName,
        backdrop: backdropName,
        collectionKey: giftSnapshotKey(collectionName),
        collectionKeys: giftCollectionAliasKeys(collectionName),
        modelKey: giftSnapshotKey(modelName),
        backdropKey: giftSnapshotKey(backdropName),
        symbolKey: giftSnapshotKey(symbolName),
      }, coverage.collections || [], tonRate);
      if (estimate) {
        return estimatedComboFloorPayloadWithHistory({
          estimate,
          collectionName,
          modelName,
          backdropName,
          symbolName,
          tonRate,
          comboHistory,
          ignoredFloor: comboFloor,
        });
      }
    }
    const floorTon = Number(comboFloor?.floorTon || modelFloor?.floorTon || base.floorTon || 0);
    const floorUsd = floorTon > 0 ? floorTon * tonRate : Number(comboFloor?.floorUsd || modelFloor?.floorUsd || base.floorUsd || 0);
    const floorHistory = comboHistory.length
      ? comboHistory
      : (modelFloor
        ? await giftModelSnapshotHistory(collectionName, modelFloor.model, aliasObject.period || "7d")
        : await giftSnapshotHistory(collectionName, aliasObject.period || "7d"));
    return {
      floorTon,
      floorUsd,
      volume24hTon: Number(base.volume24hTon || 0),
      volume24hUsd: Number(base.volume24hTon || 0) > 0 ? Number(base.volume24hTon || 0) * tonRate : Number(base.volume24hUsd || 0),
      change24hPct: Number(base.change24hPct || 0),
      sales24h: Number(base.sales24h || 0),
      totalSupply: Number(base.totalSupply || 0),
      holders: Number(base.holders || 0),
      listedCount: Number(comboFloor?.listedCount || modelFloor?.listedCount || base.listedCount || 0),
      athFloorUsd: Number(base.athFloorUsd || 0),
      recentSales: Array.isArray(base.recentSales) ? base.recentSales : [],
      canonicalName: collectionName,
      modelName: modelFloor?.model || modelName,
      backdropName,
      marketPlatform: "Thermos",
      source: comboFloor ? "thermos-combo" : (modelFloor ? "thermos-model" : "thermos-proxy"),
      tonUsdRate: tonRate,
      floorHistory,
      floorHistorySource: comboHistory.length >= 2 ? "tontrack-combo-registry" : (floorHistory.length >= 2 ? "tontrack-model-snapshots" : ""),
    };
  }

  function classifyNft(item = {}) {
    if (isExcludedIdentityNft(item)) return "other";
    if (isDeniedCollectible(item.collection?.name || "", item.metadata?.name || "")) return "other";
    if (isSuspiciousStickerCandidate(item.collection?.name || "", item.metadata?.name || "", item.metadata?.description || item.collection?.description || "")) return "other";
    const attributes = Array.isArray(item.metadata?.attributes) ? item.metadata.attributes : [];
    const traitNames = attributes.map((attr) => String(attr?.trait_type || ""));
    const traitValues = attributes.map((attr) => String(attr?.value || ""));
    const hasTrait = (name) => traitNames.includes(name);
    if (hasTrait("Model") && hasTrait("Backdrop") && hasTrait("Symbol")) return "gift";
    const collectionAddress = String(item.collection?.address || "").toLowerCase();
    const buttons = Array.isArray(item.metadata?.buttons) ? item.metadata.buttons : [];
    const hasAddStickersButton = buttons.some((button) => String(button?.uri || "").includes("t.me/addstickers/"));
    const hasStickerPackButton = buttons.some((button) => /sticker pack|emoji/i.test(String(button?.label || "")));
    const image = String(bestNftImage(item));
    const isStickerdomAsset = image.includes("cdn.stickerdom.store");
    const nameText = `${item.metadata?.name || ""} ${item.collection?.name || ""} ${item.metadata?.description || ""}`.toLowerCase();
    const imageText = image.toLowerCase();
    const packTrait = traitNames.some((trait) => /pack number|rarity|edition/i.test(trait));
    const packName = /\b(pack|stickers?|sticker collection|react pack|avatar|avatars|origins|mythics?)\b/i.test(nameText);
    const stickerHost = /stickerdom|goodies-api-prod|cdn\.city-holder|sticker/i.test(imageText);
    const mintPack = buttons.some((button) => /@mint|mint/i.test(`${button?.label || ""} ${button?.uri || ""}`)) && (packTrait || packName);
    const cityHolder = /city holder\s*\|\s*sticker collection/i.test(nameText);
    const hasPackNumber = traitNames.some((trait) => /pack number/i.test(trait));
    const hasKnownRarity = traitValues.some((value) => /common|uncommon|rare|epic|legendary|mythic|ultimate/i.test(value));
    const isVerifiedCollection = Boolean(item.collection?.address && (item.verified || item.approved_by?.length));
    const knownStickerCollection = /\b(dogs origins|lost dogs|notcoin og|ton of memes|the meme ogs|good vibes club|gold vibes club|tapps|og icons|random memes|mememania|cool cat react pack|cool cats|doodles|snoop dogg x bayc avatars|bored ape originals|chimpers x jarritos|shib: army infantry|ruyui|gamee|city holder|moonbirds originals)\b/i.test(nameText);
    if (
      (collectionAddress && STICKER_COLLECTION_ADDRESSES.has(collectionAddress)) ||
      hasAddStickersButton ||
      hasStickerPackButton ||
      isStickerdomAsset ||
      cityHolder ||
      knownStickerCollection ||
      (isVerifiedCollection && (packName || packTrait || hasPackNumber)) ||
      stickerHost ||
      mintPack ||
      (hasPackNumber && hasKnownRarity) ||
      (packName && (packTrait || stickerHost))
    ) return "sticker";
    return "other";
  }

  function filterGiftHistoryRange(history = [], range = "7d", now = Date.now()) {
    const normalized = String(range || "7d").toLowerCase();
    const days = ({ "7d": 7, "30d": 30, "90d": 90, "1y": 365 })[normalized];
    if (!days) return Array.isArray(history) ? history : [];
    const cutoff = Number(now) - days * 86400000;
    return (Array.isArray(history) ? history : []).filter((point) => {
      const timestamp = new Date(point.timestamp || point.date || point.snapshotAt || 0).getTime();
      return Number.isFinite(timestamp) && timestamp >= cutoff;
    });
  }

  return { classifyNft, d1GiftComboFloor, d1GiftComboFloors, d1GiftComboHistory, d1GiftSales, estimatedGiftComboFloorFromRegistry, filterGiftHistoryRange, findGiftComboForPair, giftComboPairKey, giftFloorPairFromItem, giftTraitMetricsFromRegistry, giftTraitMetricsFromStoredAttributes, hasRecentGiftComboExactMiss, ingestD1GiftEstimateHistory, isDeniedCollectible, nanoTon, normalizeGetgemsNft, normalizeThermosCollection, priceWalletGiftsFromD1, scheduleGiftComboFloorHeal, scheduleStaleGiftComboFloorHeal, thermosCollectionName, thermosGiftAttributeBucket, thermosGiftAttributes, thermosGiftCollections, thermosGiftFloorLookup, thermosGiftModelPayload, thermosGiftModelPayloadFromAttributes, warmGiftComboHistoryCache };
}

module.exports = { createGiftPricing };
