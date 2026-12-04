"use strict";

// Sticker pack market data (Stickerdom, stickers.tools, Thermos) and the
// collectibles registry. Caches live here; the server reads two of them through getters.
const crypto = require("crypto");
const path = require("path");
const zlib = require("zlib");

const stickerMediaWarnings = new Set();

function createStickerMarket({ Address, STICKER_COLLECTION_ADDRESSES, collectiblesRegistry, dataDir, externalJson, fs, mapLimit, marketJson, marketSourceLabel, stickerCollectionsRegistryFile, thermosJwtEnv }) {
  let liveCollectiblesRegistryExpiresAt = 0;
  let liveCollectiblesRegistryPromise = null;
  const stickerAnimationPayloadCache = new Map();
  let stickerCategoryExpiresAt = 0;
  let stickerCategoryPromise = null;
  let stickerCollectionsRegistryPromise = null;
  let stickerCollectionsSnapshotCache = null;
  let stickerCollectionsSnapshotMtimeMs = 0;
  let stickerCollectionsSnapshotUpdatedAt = 0;
  let stickerdomStatsCache = null;
  let stickerdomStatsExpiresAt = 0;
  let stickerdomStatsPromise = null;
  let stickersToolsStatsCache = null;
  let stickersToolsStatsExpiresAt = 0;
  let stickersToolsStatsPromise = null;
  const thermosApiToken = String(process.env.THERMOS_API_TOKEN || "");
  const thermosBackendApiBase = String(process.env.THERMOS_BACKEND_API_BASE || "https://backend.thermos.gifts").replace(/\/+$/, "");
  let thermosBackendJwtCache = { token: thermosJwtEnv, expiresAt: thermosJwtEnv ? Date.now() + 20 * 60 * 60 * 1000 : 0, promise: null };
  const thermosStickerCollectionCache = new Map();
  let thermosStickerStatsCache = null;
  let thermosStickerStatsExpiresAt = 0;
  let thermosStickerStatsPromise = null;
  let stickerCategoryCache = null;
  let liveCollectiblesRegistryCache = null;
  function getStickerCategoryCache() {
    return stickerCategoryCache;
  }
  function getLiveCollectiblesRegistryCache() {
    return liveCollectiblesRegistryCache;
  }
  async function thermosBackendJwt() {
    if (thermosBackendJwtCache.token && thermosBackendJwtCache.expiresAt > Date.now() + 60 * 1000) {
      return thermosBackendJwtCache.token;
    }
    if (!thermosApiToken) return "";
    if (thermosBackendJwtCache.promise) return thermosBackendJwtCache.promise;
    thermosBackendJwtCache.promise = marketJson(`${thermosBackendApiBase}/api/v1/auth/api-token?api_token=${encodeURIComponent(thermosApiToken)}`, {
      method: "POST",
      headers: {
        origin: "https://thermos.gifts",
        referer: "https://thermos.gifts/",
      },
    }, 7000)
      .then((payload) => {
        const token = String(payload?.token || payload?.jwt || payload?.access_token || payload?.accessToken || "");
        if (!token) throw new Error("Thermos auth did not return a JWT");
        thermosBackendJwtCache = { token, expiresAt: Date.now() + 20 * 60 * 60 * 1000, promise: null };
        return token;
      })
      .catch((error) => {
        thermosBackendJwtCache.promise = null;
        throw error;
      });
    return thermosBackendJwtCache.promise;
  }

  async function thermosBackendJson(pathname = "", options = {}, timeoutMs = 7000) {
    const jwt = await thermosBackendJwt();
    if (!jwt) throw new Error("Thermos backend auth is not configured");
    const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
    return marketJson(`${thermosBackendApiBase}${path}`, {
      ...options,
      headers: {
        authorization: jwt.startsWith("Bearer ") ? jwt : `Bearer ${jwt}`,
        origin: "https://thermos.gifts",
        referer: "https://thermos.gifts/",
        ...(options.headers || {}),
      },
    }, timeoutMs);
  }

  function registryItems(payload) {
    if (Array.isArray(payload)) return payload;
    return payload?.items || payload?.collections || payload?.data || payload?.result || payload?.rows || [];
  }

  const STICKERDOM_XTR_USD = 0.015;

  async function stickerdomStatsFeed(force = false) {
    const now = Date.now();
    if (!force && stickerdomStatsCache && stickerdomStatsExpiresAt > now) return stickerdomStatsCache;
    if (!force && stickerdomStatsPromise) return stickerdomStatsPromise;
    stickerdomStatsPromise = marketJson("https://data.stickerdom.store/data/web-stats.json", {}, 7000)
      .then((payload) => {
        const rows = Array.isArray(payload) ? payload : [];
        stickerdomStatsCache = rows;
        stickerdomStatsExpiresAt = Date.now() + 30 * 60 * 1000;
        return rows;
      })
      .catch(() => [])
      .finally(() => {
        stickerdomStatsPromise = null;
      });
    return stickerdomStatsPromise;
  }

  function stickerdomPrice(character = {}, tonRate = 0) {
    const raw = Number(character.price || 0);
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const currency = String(character.currency || "XTR").toUpperCase();
    if (currency === "TON") {
      const floorTon = raw > 1e6 ? raw / 1e9 : raw;
      return { floorTon, floorUsd: floorTon * tonRate };
    }
    const floorUsd = raw * STICKERDOM_XTR_USD;
    return { floorUsd, floorTon: tonRate > 0 ? floorUsd / tonRate : 0 };
  }

  async function thermosStickerStats(force = false) {
    const now = Date.now();
    if (!force && thermosStickerStatsCache && thermosStickerStatsExpiresAt > now) return thermosStickerStatsCache;
    if (!force && thermosStickerStatsPromise) return thermosStickerStatsPromise;
    thermosStickerStatsPromise = marketJson("https://proxy.thermos.gifts/api/v1/stickers/stats/collection", {}, 7000)
      .then((payload) => {
        const rows = Array.isArray(payload) ? payload : [];
        thermosStickerStatsCache = rows;
        thermosStickerStatsExpiresAt = Date.now() + 3 * 60 * 1000;
        return rows;
      })
      .catch(() => [])
      .finally(() => {
        thermosStickerStatsPromise = null;
      });
    return thermosStickerStatsPromise;
  }

  async function thermosStickerCollectionDetails(collectionId, { force = false } = {}) {
    const id = String(collectionId || "").trim();
    if (!id || !/^[a-z0-9_-]{1,80}$/i.test(id)) throw new Error("Invalid sticker collection id");
    const cached = thermosStickerCollectionCache.get(id);
    if (!force && cached?.value && cached.expiresAt > Date.now()) return cached.value;
    if (!force && cached?.promise) return cached.promise;
    const promise = marketJson(`https://proxy.thermos.gifts/api/v1/stickers/collections/${encodeURIComponent(id)}`, {}, 8000)
      .then((value) => {
        thermosStickerCollectionCache.set(id, {
          value,
          expiresAt: Date.now() + 6 * 60 * 60 * 1000,
          promise: null,
        });
        return value;
      })
      .catch((error) => {
        thermosStickerCollectionCache.delete(id);
        throw error;
      });
    thermosStickerCollectionCache.set(id, {
      value: cached?.value || null,
      expiresAt: cached?.expiresAt || 0,
      promise,
    });
    return promise;
  }

  function stickerRepresentativeMedia(details = {}, characterId = "", characterName = "") {
    const characters = Array.isArray(details.characters) ? details.characters : [];
    const requestedId = String(characterId || "").trim();
    const requestedName = normalizeStickerKey(characterName);
    const character = characters.find((item) => requestedId && String(item.id || "") === requestedId)
      || characters.find((item) => requestedName && normalizeStickerKey(item.name) === requestedName)
      || characters[0];
    if (!character) return null;
    const stickers = Array.isArray(character.stickers) ? character.stickers : [];
    const sticker = stickers.find((item) => ["animated", "video"].includes(String(item.format || "").toLowerCase()))
      || stickers[0];
    if (!sticker) return null;
    const media = Array.isArray(sticker.media) ? sticker.media : [];
    const preview = String(media.find((item) => item.type === "preview")?.url || "");
    const format = String(sticker.format || "").toLowerCase();
    const fallback = String(media.find((item) => item.type === "fallback")?.url || "");
    if (format === "animated" && fallback) {
      const params = new URLSearchParams({
        collection: String(details.collection?.id || ""),
        character: String(character.id || ""),
        sticker: String(sticker.id || ""),
      });
      return {
        characterId: character.id,
        characterName: character.name || "",
        stickerId: sticker.id,
        format,
        preview,
        animationUrl: `/api/sticker-animation?${params.toString()}`,
        mediaType: "lottie",
      };
    }
    if (format === "video" && fallback) {
      return {
        characterId: character.id,
        characterName: character.name || "",
        stickerId: sticker.id,
        format,
        preview,
        animationUrl: fallback,
        mediaType: "video",
      };
    }
    return {
      characterId: character.id,
      characterName: character.name || "",
      stickerId: sticker.id,
      format: format || "static",
      preview,
      animationUrl: "",
      mediaType: "image",
    };
  }

  async function stickerAnimationPayload(collectionId, characterId, stickerId = "") {
    const key = [collectionId, characterId, stickerId].map((value) => String(value || "")).join(":");
    const cached = stickerAnimationPayloadCache.get(key);
    if (cached?.value && cached.expiresAt > Date.now()) return cached.value;
    if (cached?.promise) return cached.promise;
    const promise = (async () => {
      const details = await thermosStickerCollectionDetails(collectionId);
      const character = (details.characters || []).find((item) => String(item.id || "") === String(characterId || ""))
        || (details.characters || [])[0];
      if (!character) throw new Error("Sticker character was not found");
      const sticker = (character.stickers || []).find((item) => String(item.id || "") === String(stickerId || ""))
        || (character.stickers || []).find((item) => String(item.format || "").toLowerCase() === "animated");
      if (!sticker || String(sticker.format || "").toLowerCase() !== "animated") throw new Error("Sticker does not provide a TGS animation");
      const source = String((sticker.media || []).find((item) => item.type === "fallback")?.url || "");
      if (!source || !/^https:\/\//i.test(source)) throw new Error("Sticker animation source is unavailable");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch(source, { signal: controller.signal });
        if (!response.ok) throw new Error(`Sticker animation request failed (${response.status})`);
        const compressed = Buffer.from(await response.arrayBuffer());
        if (compressed.length > 2 * 1024 * 1024) throw new Error("Sticker animation is too large");
        const decoded = compressed[0] === 0x1f && compressed[1] === 0x8b ? zlib.gunzipSync(compressed) : compressed;
        return JSON.parse(decoded.toString("utf8"));
      } finally {
        clearTimeout(timeout);
      }
    })().then((value) => {
      stickerAnimationPayloadCache.set(key, { value, expiresAt: Date.now() + 24 * 60 * 60 * 1000, promise: null });
      return value;
    }).catch((error) => {
      stickerAnimationPayloadCache.delete(key);
      throw error;
    });
    stickerAnimationPayloadCache.set(key, { value: cached?.value || null, expiresAt: cached?.expiresAt || 0, promise });
    return promise;
  }

  async function thermosStickerCharacterStats(collectionId) {
    if (!collectionId) return [];
    try {
      const payload = await marketJson(`https://proxy.thermos.gifts/api/v1/stickers/stats/${encodeURIComponent(collectionId)}/characters`, {}, 7000);
      return Array.isArray(payload) ? payload : [];
    } catch {
      return [];
    }
  }

  async function stickersToolsFloor(collectionId, characterId) {
    if (!collectionId || !characterId) return null;
    try {
      const payload = await externalJson(`https://stickers.tools/api/v1/stickers/${encodeURIComponent(collectionId)}/${encodeURIComponent(characterId)}/floor`, 7000);
      const data = payload?.data || payload;
      const platforms = Array.isArray(data?.platforms) ? data.platforms : [];
      const priced = platforms
        .map((platform) => ({
          ...platform,
          price_ton: Number(platform.price_ton),
          price_usd: Number(platform.price_usd),
        }))
        .filter((platform) => platform.price_ton > 0 || platform.price_usd > 0)
        .sort((a, b) => (a.price_usd || Number.MAX_VALUE) - (b.price_usd || Number.MAX_VALUE));
      if (!priced.length) return null;
      return { data, platform: priced[0], platforms: priced };
    } catch {
      return null;
    }
  }

  async function stickersToolsMarketStats(force = false) {
    const now = Date.now();
    if (!force && stickersToolsStatsCache && stickersToolsStatsExpiresAt > now) return stickersToolsStatsCache;
    if (!force && stickersToolsStatsPromise) return stickersToolsStatsPromise;
    stickersToolsStatsPromise = externalJson("https://stickers.tools/api/v1/market/stats", 7000)
      .then((payload) => {
        stickersToolsStatsCache = payload?.data?.collections || {};
        stickersToolsStatsExpiresAt = Date.now() + 3 * 60 * 1000;
        return stickersToolsStatsCache;
      })
      .catch(() => ({}))
      .finally(() => {
        stickersToolsStatsPromise = null;
      });
    return stickersToolsStatsPromise;
  }

  function stickerToolsPriceResult(collection = {}, sticker = null, tonRate = 0, source = "stickers-tools-stats") {
    const current = sticker?.current || collection;
    const price = current?.price || collection?.price || {};
    const floorUsd = Number(price?.floor?.usd || price?.median?.usd || 0);
    const floorTon = Number(price?.floor?.ton || price?.median?.ton || (tonRate > 0 ? floorUsd / tonRate : 0));
    if (!isPlausibleStickerFloor(floorUsd, floorTon, tonRate)) return null;
    const prevFloorUsd = Number(sticker?.["24h"]?.price?.floor?.usd || floorUsd);
    return {
      floorTon,
      floorUsd: floorUsd || floorTon * tonRate,
      volume24hTon: Number(sticker?.["24h"]?.volume?.ton || collection?.total_volume?.ton || 0),
      volume24hUsd: Number(sticker?.["24h"]?.volume?.usd || collection?.total_volume?.usd || 0),
      change24hPct: prevFloorUsd > 0 ? ((floorUsd - prevFloorUsd) / prevFloorUsd) * 100 : 0,
      sales24h: Number(sticker?.["24h"]?.trades || 0),
      totalSupply: Number(sticker?.supply?.current || sticker?.supply?.initial || collection?.supply?.current || 0),
      holders: 0,
      listedCount: 0,
      athFloorUsd: null,
      initUsd: Number(sticker?.init_price_usd || 0),
      initTon: Number(sticker?.init_price_ton || 0),
      marketPlatform: "Stickers Tools",
      marketUrl: "",
      collectionId: collection.id,
      characterId: sticker?.id || "",
      characterName: sticker?.name || "",
      recentSales: [],
      source,
    };
  }

  function isPlausibleStickerFloor(floorUsd = 0, floorTon = 0, tonRate = 0) {
    const usd = Number(floorUsd || (tonRate > 0 ? Number(floorTon || 0) * tonRate : 0));
    const ton = Number(floorTon || (tonRate > 0 ? Number(floorUsd || 0) / tonRate : 0));
    if (!Number.isFinite(usd) || !Number.isFinite(ton) || (usd <= 0 && ton <= 0)) return false;
    return usd <= 10000 && ton <= 5000;
  }

  async function stickersToolsStatsFloor(aliases = [], tonRate = 0, allowCollectionFallback = true) {
    const collections = await stickersToolsMarketStats();
    const aliasKeys = aliases.map((value) => normalizeStickerKey(String(value || "").replace(/\s+#\d+.*$/i, ""))).filter((key) => key.length > 3);
    const keyMatches = (value) => {
      const key = normalizeStickerKey(String(value || "").replace(/\s+#\d+.*$/i, ""));
      if (!key) return false;
      if (aliasKeys.includes(key)) return true;
      if (key.length < 8) return false;
      return aliasKeys.some((alias) => alias.length >= 8 && (alias.includes(key) || key.includes(alias)));
    };
    for (const collection of Object.values(collections || {})) {
      const stickers = Object.values(collection.stickers || {});
      const sticker = stickers.find((item) => keyMatches(item.name));
      if (sticker) return stickerToolsPriceResult(collection, sticker, tonRate);
    }
    const collection = Object.values(collections || {}).find((item) => keyMatches(item.name));
    if (collection && allowCollectionFallback) return stickerToolsPriceResult(collection, null, tonRate, "stickers-tools-collection");
    return null;
  }

  function normalizeStickerKey(value = "") {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  }

  function stickerAddressKeys(address = "") {
    const raw = String(address || "").trim();
    if (!raw) return [];
    const keys = new Set([raw.toLowerCase()]);
    try {
      const parsed = Address.parse(raw);
      keys.add(parsed.toRawString().toLowerCase());
      keys.add(parsed.toString({ urlSafe: true, bounceable: false }).toLowerCase());
      keys.add(parsed.toString({ urlSafe: true, bounceable: true }).toLowerCase());
    } catch {}
    return [...keys];
  }

  function stickerCollectionsSnapshot() {
    try {
      const stat = fs.statSync(stickerCollectionsRegistryFile);
      if (stickerCollectionsSnapshotCache && stickerCollectionsSnapshotMtimeMs === stat.mtimeMs) return stickerCollectionsSnapshotCache;
      const payload = JSON.parse(fs.readFileSync(stickerCollectionsRegistryFile, "utf8"));
      stickerCollectionsSnapshotCache = Array.isArray(payload.collections) ? payload.collections : [];
      stickerCollectionsSnapshotUpdatedAt = Date.parse(payload.updatedAt || "") || 0;
      stickerCollectionsSnapshotMtimeMs = stat.mtimeMs;
      return stickerCollectionsSnapshotCache;
    } catch {
      return [];
    }
  }

  function stickerCategoryRegistryFromSnapshot() {
    const registry = { address: new Map(), name: new Map() };
    try {
      const collections = stickerCollectionsSnapshot();
      const add = (keys = [], value = {}) => {
        const brand = value.brand || value.creator || value.category || value.name || value.collectionName;
        if (!brand) return;
        keys.filter(Boolean).forEach((key) => registry.name.set(normalizeStickerKey(key), { ...value, brand }));
        stickerAddressKeys(value.address).forEach((key) => registry.address.set(key, { ...value, brand }));
      };
      collections.forEach((collection) => {
        const primaryName = collection.names?.[0] || collection.name || collection.id;
        add([primaryName, ...(collection.names || [])], {
          brand: primaryName,
          categorySource: (collection.source || []).join(", ") || "snapshot",
          collectionId: Number(collection.id || 0),
          address: collection.address,
          image: collection.preview,
          animationUrl: collection.animationUrl || "",
          mediaType: collection.mediaType || "",
        });
        (collection.stickers || []).forEach((sticker) => add([sticker.name, primaryName], {
          brand: primaryName,
          categorySource: (collection.source || []).join(", ") || "snapshot",
          collectionId: Number(collection.id || 0),
          characterId: Number(sticker.id || 0),
          characterName: sticker.name || "",
          address: sticker.address,
          image: sticker.preview || collection.preview,
          animationUrl: sticker.animationUrl || collection.animationUrl || "",
          mediaType: sticker.mediaType || collection.mediaType || "",
        }));
      });
    } catch {}
    return registry;
  }

  function stickerSnapshotFloor(aliases = [], tonRate = 0, meta = {}) {
    const collections = stickerCollectionsSnapshot();
    // The registry is also a classification/media source. Its old market
    // observations must not be presented as a current executable floor.
    if (!collections.length || !stickerCollectionsSnapshotUpdatedAt
      || Date.now() - stickerCollectionsSnapshotUpdatedAt > 60 * 60 * 1000) return null;
    const clean = (value) => normalizeStickerKey(String(value || "").replace(/\s+#\d+.*$/i, ""));
    const aliasKeys = expandStickerAliases(aliases).map(clean).filter((key) => key.length > 2);
    const itemKeys = expandStickerAliases([meta.item, meta.title, meta.characterName]).map(clean).filter((key) => key.length > 2);
    const collectionKeys = expandStickerAliases([meta.address, meta.collection, meta.collectionName, meta.name, ...aliases]).map(clean).filter((key) => key.length > 2);
    const hasSpecificItem = Boolean(meta.item || meta.title || meta.characterName);
    const exactMatchesKey = (value, keys = aliasKeys) => {
      const key = clean(value);
      if (!key) return false;
      return keys.includes(key);
    };
    const fuzzyMatchesKey = (value, keys = aliasKeys) => {
      const key = clean(value);
      if (!key) return false;
      if (keys.includes(key)) return true;
      if (key.length < 6) return false;
      return keys.some((alias) => alias.length >= 8 && key.length >= 6 && (alias.includes(key) || key.includes(alias)));
    };
    const resultFromSticker = (collection, sticker, source = "snapshot") => {
      const price = sticker?.current?.price || {};
      const fallbackPrice = !price?.floor && sticker?.price ? stickerdomPrice(sticker, tonRate) : null;
      const floorUsd = Number(price?.floor?.usd || price?.median?.usd || fallbackPrice?.floorUsd || 0);
      const floorTon = Number(price?.floor?.ton || price?.median?.ton || fallbackPrice?.floorTon || (tonRate > 0 ? floorUsd / tonRate : 0));
      if (!isPlausibleStickerFloor(floorUsd, floorTon, tonRate)) return null;
      const prevFloorUsd = Number(sticker?.volume24h?.price?.floor?.usd || sticker?.["24h"]?.price?.floor?.usd || floorUsd);
      return {
        floorTon,
        floorUsd: floorUsd || floorTon * tonRate,
        volume24hTon: Number(sticker?.volume24h?.volume?.ton || sticker?.["24h"]?.volume?.ton || 0),
        volume24hUsd: Number(sticker?.volume24h?.volume?.usd || sticker?.["24h"]?.volume?.usd || 0),
        change24hPct: prevFloorUsd > 0 && floorUsd > 0 ? ((floorUsd - prevFloorUsd) / prevFloorUsd) * 100 : 0,
        sales24h: Number(sticker?.volume24h?.trades || sticker?.["24h"]?.trades || 0),
        totalSupply: Number(sticker?.supply?.current || sticker?.supply?.initial || collection?.supply?.current || 0),
        holders: 0,
        listedCount: 0,
        athFloorUsd: null,
        initUsd: Number(sticker?.initPriceUsd || sticker?.init_price_usd || 0),
        initTon: Number(sticker?.initPriceTon || sticker?.init_price_ton || 0),
        marketPlatform: `${marketSourceLabel((collection.source || []).filter((value) => !/mrkt|tgmrkt/i.test(String(value))).join(", ") || source) || "Sticker Registry"}`,
        marketUrl: "",
        collectionId: collection.id,
        characterId: sticker?.id || "",
        characterName: sticker?.name || "",
        recentSales: [],
        source: `snapshot-${source}`,
      };
    };
    const exactStickerMatches = [];
    const collectionMatches = [];
    collections.forEach((collection) => {
      const names = [collection.id, collection.name, ...(collection.names || [])];
      const collectionMatch = names.some((name) => fuzzyMatchesKey(name, collectionKeys));
      if (collectionMatch) collectionMatches.push(collection);
      (collection.stickers || []).forEach((sticker) => {
        const stickerNameMatch = itemKeys.length
          ? exactMatchesKey(sticker.name, itemKeys)
          : fuzzyMatchesKey(sticker.name, aliasKeys);
        if (stickerNameMatch || exactMatchesKey(sticker.address, aliasKeys)) {
          exactStickerMatches.push({ collection, sticker });
        }
      });
    });
    for (const match of exactStickerMatches) {
      const result = resultFromSticker(match.collection, match.sticker, "exact");
      if (result) return result;
    }
    if (hasSpecificItem) return null;
    const priced = collectionMatches
      .flatMap((collection) => (collection.stickers || []).map((sticker) => resultFromSticker(collection, sticker, "collection")).filter(Boolean))
      .sort((a, b) => Number(a.floorUsd || 0) - Number(b.floorUsd || 0));
    return priced[0] || null;
  }

  function stickerCategoryRows(payload) {
    if (Array.isArray(payload)) return payload;
    return payload?.collections || payload?.items || payload?.data?.collections || payload?.data || [];
  }

  async function stickerCategoryRegistry(force = false) {
    const now = Date.now();
    if (!force && stickerCategoryCache && stickerCategoryExpiresAt > now) return stickerCategoryCache;
    if (!force && stickerCategoryPromise) return stickerCategoryPromise;
    stickerCategoryPromise = (async () => {
      const registry = { address: new Map(), name: new Map() };
      const add = (keys = [], value = {}) => {
        const brand = value.brand || value.creator || value.category || value.name;
        if (!brand) return;
        keys.filter(Boolean).forEach((key) => registry.name.set(normalizeStickerKey(key), { ...value, brand }));
        stickerAddressKeys(value.address).forEach((key) => registry.address.set(key, { ...value, brand }));
      };

      const [toolsMeta, toolsStats, thermosStats, goodies] = await Promise.allSettled([
        externalJson("https://stickers.tools/api/v1/market/metadata", 7000),
        externalJson("https://stickers.tools/api/v1/market/stats", 7000),
        thermosStickerStats(),
        marketJson("https://goodies-9c55.onrender.com/api/collections", {}, 7000),
      ]);

      const toolsCollections = toolsStats.status === "fulfilled" ? toolsStats.value?.data?.collections || {} : {};
      Object.entries(toolsCollections).forEach(([collectionId, collection]) => {
        add([collection.name], {
          brand: collection.name,
          categorySource: "stickers.tools",
          collectionId: Number(collectionId),
          address: collection.address,
          image: collection.preview_url,
        });
      });

      const toolsMetadata = toolsMeta.status === "fulfilled" ? toolsMeta.value?.data || {} : {};
      Object.entries(toolsMetadata).forEach(([collectionId, characters]) => {
        const collection = toolsCollections[collectionId] || {};
        Object.entries(characters || {}).forEach(([characterId, character]) => {
          add([character.name, collection.name], {
            brand: collection.name || character.issuer,
            categorySource: "stickers.tools",
            collectionId: Number(collectionId),
            characterId: Number(characterId),
            address: character.address,
            image: character.preview_url || collection.preview_url,
          });
        });
      });

      const thermosRows = thermosStats.status === "fulfilled" ? thermosStats.value : [];
      await Promise.allSettled(thermosRows.slice(0, 80).map(async (row) => {
        try {
          const details = await marketJson(`https://proxy.thermos.gifts/api/v1/stickers/collections/${encodeURIComponent(row.collection_id)}`, {}, 5000);
          const c = details.collection || details;
          const existing = registry.name.get(normalizeStickerKey(c.title)) || registry.name.get(normalizeStickerKey(c.creator?.name));
          if (existing) {
            add([c.title, c.creator?.name], {
              ...existing,
              brand: existing.brand,
              categorySource: [existing.categorySource, "thermos"].filter(Boolean).join(", "),
              collectionId: existing.collectionId || Number(c.id || row.collection_id),
              image: existing.image || c.media?.[0]?.url,
            });
          }
        } catch {}
      }));

      const goodiesRows = goodies.status === "fulfilled" ? stickerCategoryRows(goodies.value) : [];
      goodiesRows.forEach((item) => {
        const existing = registry.name.get(normalizeStickerKey(item.name))
          || registry.name.get(normalizeStickerKey(item.title))
          || registry.name.get(normalizeStickerKey(item.collectionName))
          || registry.name.get(normalizeStickerKey(item.brand))
          || registry.name.get(normalizeStickerKey(item.project));
        if (existing) {
          add([item.name, item.title, item.collectionName], {
            ...existing,
            brand: existing.brand,
            categorySource: [existing.categorySource, "goodies"].filter(Boolean).join(", "),
            address: existing.address || item.address || item.collectionAddress,
            image: existing.image || item.image || item.preview_url,
          });
        }
      });

      const snapshotRegistry = stickerCategoryRegistryFromSnapshot();
      snapshotRegistry.address.forEach((value, key) => {
        const existing = registry.address.get(key);
        registry.address.set(key, existing ? { ...value, ...existing, animationUrl: existing.animationUrl || value.animationUrl, mediaType: existing.mediaType || value.mediaType } : value);
      });
      snapshotRegistry.name.forEach((value, key) => {
        const existing = registry.name.get(key);
        registry.name.set(key, existing ? { ...value, ...existing, animationUrl: existing.animationUrl || value.animationUrl, mediaType: existing.mediaType || value.mediaType } : value);
      });

      stickerCategoryCache = registry;
      stickerCategoryExpiresAt = Date.now() + 30 * 60 * 1000;
      return registry;
    })().catch(() => ({ address: new Map(), name: new Map() })).finally(() => {
      stickerCategoryPromise = null;
    });
    return stickerCategoryPromise;
  }

  async function refreshStickerCollectionsRegistryFile(force = false) {
    if (!force && stickerCollectionsRegistryPromise) return stickerCollectionsRegistryPromise;
    stickerCollectionsRegistryPromise = (async () => {
      const [toolsStats, toolsMeta, stickerdom, thermos] = await Promise.allSettled([
        externalJson("https://stickers.tools/api/v1/market/stats", 7000),
        externalJson("https://stickers.tools/api/v1/market/metadata", 7000),
        stickerdomStatsFeed(true),
        thermosStickerStats(true),
      ]);
      const collections = new Map();
      const toolsCollectionIds = new Set();
      const addCollection = (id, row = {}) => {
        const key = String(id || row.id || row.collection_id || row.name || "").trim();
        if (!key) return null;
        const existing = collections.get(key) || { id: key, names: [], source: [], stickers: [] };
        [row.name, row.title, row.collection_name].filter(Boolean).forEach((name) => {
          if (!existing.names.includes(name)) existing.names.push(name);
        });
        [row.source, row.issuer].filter(Boolean).forEach((source) => {
          if (!existing.source.includes(source)) existing.source.push(source);
        });
        existing.preview = existing.preview || row.preview_url || row.cover || row.image;
        existing.supply = existing.supply || row.supply;
        existing.volume = existing.volume || row.total_volume;
        existing.mcap = existing.mcap || row.mcap;
        collections.set(key, existing);
        return existing;
      };
      stickerCollectionsSnapshot().forEach((collection) => {
        const key = String(collection.id || collection.names?.[0] || "").trim();
        if (key) collections.set(key, JSON.parse(JSON.stringify(collection)));
      });
      const addSticker = (collection, sticker) => {
        if (!collection || !sticker?.name) return;
        const existing = collection.stickers.find((item) =>
          (String(item.id || "") === String(sticker.id || "") && String(item.name || "") === String(sticker.name || ""))
          || (item.address && sticker.address && String(item.address).toLowerCase() === String(sticker.address).toLowerCase())
        );
        if (existing) {
          Object.assign(existing, {
            ...sticker,
            current: sticker.current || existing.current,
            volume24h: sticker.volume24h || existing.volume24h,
            initPriceUsd: sticker.initPriceUsd ?? existing.initPriceUsd,
            initPriceTon: sticker.initPriceTon ?? existing.initPriceTon,
            preview: sticker.preview || existing.preview,
            address: sticker.address || existing.address,
          });
        } else {
          collection.stickers.push(sticker);
        }
      };
      const statsCollections = toolsStats.status === "fulfilled" ? toolsStats.value?.data?.collections || {} : {};
      Object.entries(statsCollections).forEach(([id, collection]) => {
        toolsCollectionIds.add(String(id));
        const c = addCollection(id, { ...collection, source: collection.issuer || "stickers.tools" });
        Object.values(collection.stickers || {}).forEach((sticker) => addSticker(c, {
          id: sticker.id,
          name: sticker.name,
          address: sticker.address,
          preview: sticker.preview_url,
          current: sticker.current,
          volume24h: sticker["24h"],
          initPriceUsd: sticker.init_price_usd,
          initPriceTon: sticker.init_price_ton,
        }));
      });
      const meta = toolsMeta.status === "fulfilled" ? toolsMeta.value?.data || {} : {};
      Object.entries(meta).forEach(([id, stickers]) => {
        toolsCollectionIds.add(String(id));
        const c = addCollection(id, { name: statsCollections[id]?.name, source: statsCollections[id]?.issuer || "stickers.tools" });
        Object.values(stickers || {}).forEach((sticker) => {
          if (!c?.stickers.some((item) => item.id === sticker.id || item.address === sticker.address)) addSticker(c, {
            id: sticker.id,
            name: sticker.name,
            address: sticker.address,
            preview: sticker.preview_url,
            initPriceUsd: sticker.init_price_usd,
            initPriceTon: sticker.init_price_ton,
          });
        });
      });
      (stickerdom.status === "fulfilled" ? stickerdom.value : []).forEach((collection) => {
        if (!toolsCollectionIds.has(String(collection.id))) return;
        const c = addCollection(collection.id, { ...collection, source: "stickerdom" });
        (collection.characters || []).forEach((character) => addSticker(c, {
          id: character.id,
          name: character.name,
          preview: character.preview,
          price: character.price,
          currency: character.currency,
          supply: character.supply,
          originalSupply: character.originalSupply,
        }));
      });
      (thermos.status === "fulfilled" ? thermos.value : []).forEach((row) => {
        if (!toolsCollectionIds.has(String(row.collection_id))) return;
        const c = addCollection(row.collection_id, { name: row.collection_name, source: "thermos" });
        c.thermosStats = row.stats;
      });
      const thermosRows = thermos.status === "fulfilled" ? thermos.value : [];
      const thermosRowsById = new Map(thermosRows.map((row) => [String(row.collection_id || ""), row]));
      const mediaRefreshBefore = Date.now() - 6 * 60 * 60 * 1000;
      const mediaRows = [...collections.values()].filter((collection) => {
        if (!/^\d+$/.test(String(collection.id || ""))) return false;
        return force || !collection.mediaCheckedAt || new Date(collection.mediaCheckedAt).getTime() < mediaRefreshBefore;
      }).map((collection) => ({ collection, row: thermosRowsById.get(String(collection.id)) || null }));
      await mapLimit(mediaRows, 6, async ({ collection, row }) => {
        try {
          const details = await thermosStickerCollectionDetails(collection.id, { force: true });
          const characters = Array.isArray(details.characters) ? details.characters : [];
          characters.forEach((character) => {
            const media = stickerRepresentativeMedia(details, character.id, character.name);
            if (!media) return;
            addSticker(collection, {
              id: character.id,
              name: character.name,
              preview: media.preview,
              animationUrl: media.animationUrl,
              mediaType: media.mediaType,
              format: media.format,
              representativeStickerId: media.stickerId,
            });
          });
          const representative = stickerRepresentativeMedia(details);
          collection.animationUrl = representative?.animationUrl || collection.animationUrl || "";
          collection.mediaType = representative?.mediaType || collection.mediaType || "";
          collection.mediaCheckedAt = new Date().toISOString();
        } catch (error) {
          // The registry refreshes every 30 minutes; report each broken source once
          // per process instead of on every refresh.
          const label = row?.collection_name || collection.names?.[0] || collection.id;
          const warningKey = `${label}:${error.message}`;
          if (!stickerMediaWarnings.has(warningKey)) {
            stickerMediaWarnings.add(warningKey);
            console.warn(`[sticker-media] ${label}: ${error.message} (further repeats suppressed)`);
          }
        }
      });
      const payload = {
        updatedAt: new Date().toISOString(),
        count: collections.size,
        collections: [...collections.values()].sort((a, b) => (a.names[0] || "").localeCompare(b.names[0] || "")),
      };
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(stickerCollectionsRegistryFile, JSON.stringify(payload, null, 2));
      console.log(`[STICKERS] ${payload.count} collections stored`);
      return payload;
    })().catch((error) => {
      console.warn("Sticker registry snapshot failed", error.message);
      return null;
    }).finally(() => {
      stickerCollectionsRegistryPromise = null;
    });
    return stickerCollectionsRegistryPromise;
  }

  function inferStickerBrandName(collection = "", name = "") {
    const raw = String(collection || name || "Sticker Pack").replace(/\s+#\d+.*$/i, "").replace(/\s{2,}/g, " ").trim();
    const haystack = `${name || ""} ${collection || ""}`.replace(/\s+#\d+.*$/i, "").replace(/\s{2,}/g, " ").trim();
    const prefix = raw.split(":")[0].trim();
    if (prefix && prefix !== raw && /^[a-z0-9 .&'â€™â€“-]{2,32}$/i.test(prefix)) return prefix;
    const pairs = [
      ["Snoop Dogg x BAYC", "BAYC"],
      ["Bored Ape", "BAYC"],
      ["BAYC", "BAYC"],
      ["Cool Cat", "Cool Cat"],
      ["Doodles", "Doodles"],
      ["Shib", "Shib"],
      ["Ruyui", "Ruyui"],
      ["Lamborghini", "Lamborghini"],
      ["DOGS Origins", "DOGS Origins"],
      ["Lost Dogs", "Lost Dogs"],
      ["Notcoin OG", "Notcoin OG"],
      ["TON of Memes", "TON of Memes"],
      ["The Meme OGs", "TON of Memes"],
      ["Gold Vibes Club", "Gold Vibes Club"],
      ["Good Vibes Club", "Good Vibes Club"],
      ["TApps", "TApps"],
      ["OG Icons", "OG Icons"],
      ["Random memes", "Sticker Memes"],
      ["Mememania", "Mememania"],
      ["GAMEE", "GAMEE"],
      ["Moonbirds", "Moonbirds"],
      ["City Holder", "CITY Holder"],
    ];
    const hit = pairs.find(([needle]) => haystack.toLowerCase().includes(needle.toLowerCase()));
    if (hit) return hit[1];
    return raw.split(":")[0].replace(/\b(set|pack)\s*\d+$/i, "").trim() || raw;
  }

  function expandStickerAliases(values = []) {
    const raw = values.filter(Boolean).map((value) => String(value).trim()).filter(Boolean);
    const expanded = new Set(raw);
    const text = raw.join(" ").toLowerCase();
    if (/bored ape classics|bayc classic/.test(text)) {
      ["Bored Ape Originals", "Bored Ape Yacht Club", "BAYC"].forEach((value) => expanded.add(value));
    }
    if (/snoop\s*x\s*bayc mythics|snoop dogg x bayc avatars|snoop x bayc mythic/.test(text)) {
      ["Snoop Dogg x BAYC Avatars", "Snoop x BAYC Mythics", "BAYC", "Bored Ape Yacht Club", "Bored Ape Originals", "Ape Edition"].forEach((value) => expanded.add(value));
    }
    if (/cool cat react pack|cool cats/.test(text)) {
      ["Cool Cats", "Cool Cat React Pack I", "Cool Cat React Pack II"].forEach((value) => expanded.add(value));
    }
    if (/dogs origins|dogs ny|lost dogs/.test(text)) {
      ["DOGS Origins", "DOGS NY", "Lost Dogs"].forEach((value) => expanded.add(value));
    }
    if (/good vibes club|gold vibes club|ton of memes|the meme ogs/.test(text)) {
      ["Gold Vibes Club", "Good Vibes Club", "TON of Memes", "The Meme OGs"].forEach((value) => expanded.add(value));
    }
    return [...expanded];
  }

  function inferStickerBrandName(collection = "", name = "") {
    const raw = String(collection || name || "Sticker Pack").replace(/\s+#\d+.*$/i, "").replace(/\s{2,}/g, " ").trim();
    const haystack = `${name || ""} ${collection || ""}`.replace(/\s+#\d+.*$/i, "").replace(/\s{2,}/g, " ").trim();
    const pairs = [
      ["Snoop Dogg x BAYC", "BAYC"],
      ["Bored Ape", "BAYC"],
      ["BAYC", "BAYC"],
      ["Cool Cat", "Cool Cat"],
      ["Doodles", "Doodles"],
      ["Not Pixel", "Not Pixel"],
      ["NotPixel", "Not Pixel"],
      ["DOGS Pixel", "Not Pixel"],
      ["Vice Pixel", "Not Pixel"],
      ["Pixel Earth", "Not Pixel"],
      ["Diamond Pixel", "Not Pixel"],
      ["Retro Pixel", "Not Pixel"],
      ["Error Pixel", "Not Pixel"],
      ["Pixel Knight", "Not Pixel"],
      ["SuperPixel", "Not Pixel"],
      ["Pixel phrases", "Not Pixel"],
      ["Grass Pixel", "Not Pixel"],
      ["MacPixel", "Not Pixel"],
      ["NOT Wise", "NOT Wise"],
      ["Notcoin OG", "Notcoin"],
      ["Notcoin", "Notcoin"],
      ["Shib", "Shib"],
      ["Ruyui", "Ruyui"],
      ["Lamborghini", "Lamborghini"],
      ["DOGS Origins", "DOGS Origins"],
      ["DOGS NY", "DOGS"],
      ["DOGS OG", "DOGS"],
      ["DOGS Rewards", "DOGS"],
      ["DOGS Unleashed", "DOGS"],
      ["Lost Dogs", "DOGS"],
      ["TON of Memes", "TON of Memes"],
      ["The Meme OGs", "TON of Memes"],
      ["Gold Vibes Club", "Gold Vibes Club"],
      ["Good Vibes Club", "Good Vibes Club"],
      ["TApps", "TApps"],
      ["OG Icons", "OG Icons"],
      ["Random memes", "Sticker Memes"],
      ["Mememania", "Mememania"],
      ["GAMEE", "GAMEE"],
      ["Moonbirds", "Moonbirds"],
      ["City Holder", "CITY Holder"],
      ["Goodies", "Goodies"],
      ["Legends of the Alley", "Goodies"],
      ["Teddie", "Goodies"],
      ["Goodies Intern", "Goodies"],
      ["Blindbox", "Goodies"],
    ];
    const hit = pairs.find(([needle]) => haystack.toLowerCase().includes(needle.toLowerCase()));
    if (hit) return hit[1];
    if (/\bgoodies\b/i.test(haystack)) return "Goodies";
    if (/\b(fuse|ton of memes|good vibes club|gold vibes club|the meme ogs|tapps)\b/i.test(haystack)) return "Fuse";
    const prefix = raw.split(":")[0].trim();
    if (prefix && prefix !== raw && /^[a-z0-9 .&'â€™-]{2,32}$/i.test(prefix)) return prefix;
    return raw.split(":")[0].replace(/\b(set|pack)\s*\d+$/i, "").trim() || raw;
  }

  function isSuspiciousStickerCandidate(collection = "", name = "", description = "") {
    const text = `${collection} ${name} ${description}`.toLowerCase();
    return !text.trim()
      || /unknown collection/.test(text)
      || /telegram usernames?/.test(text)
      || /voucher|coupon|airdrop|claim|won\s+\d|win[-.]|spin|bonus|reward/i.test(text)
      || /nomis ton score|nomissian|ton score/.test(text)
      || /@[\w.-]+|https?:\/\/|\.me\b|\.biz\b|\.com\b/.test(text)
      || /giftbox|giftboxes|scratch cards?/.test(text)
      || /tmail|dns|domain/.test(text);
  }

  function registryName(item = {}) {
    return item.name || item.title || item.collectionName || item.collection_name || item.slug || item.id || "";
  }

  function registryTypeText(item = {}) {
    return [
      item.type,
      item.category,
      item.kind,
      item.collectionType,
      item.collection_type,
      item.nftType,
      item.nft_type,
      item.section,
    ].filter(Boolean).join(" ").toLowerCase();
  }

  function applyRegistryRows(rows = [], result, { gifts = true, stickers = true } = {}) {
    rows.forEach((item) => {
      const name = String(registryName(item) || "").trim();
      if (!name) return;
      const typeText = registryTypeText(item);
      if (stickers && /sticker/.test(typeText)) result.validStickerCollectionNames.push(name);
      if (gifts && /gift|telegram_gift|collectible_gift/.test(typeText)) result.validGiftCollectionNames.push(name);
    });
  }

  function applyStickerRegistryRows(rows = []) {
    rows.forEach((item) => {
      const typeText = registryTypeText(item);
      const isSticker = item.type === "sticker"
        || item.type === "sticker_pack"
        || /sticker/.test(typeText);
      if (!isSticker) return;
      const address = String(item.collection_address || item.address || item.collectionAddress || item.collectionAddressRaw || "").trim();
      if (address) STICKER_COLLECTION_ADDRESSES.add(address.toLowerCase());
    });
  }

  async function fetchThermosRegistry() {
    try {
      return await marketJson("https://api.thermos.tg/api/collections?limit=100", {}, 5000);
    } catch {
      return marketJson("https://thermos.tg/api/v1/collections?limit=100", {}, 5000);
    }
  }

  async function refreshCollectiblesRegistry(force = false) {
    if (!force && liveCollectiblesRegistryCache && liveCollectiblesRegistryExpiresAt > Date.now()) return liveCollectiblesRegistryCache;
    if (!force && liveCollectiblesRegistryPromise) return liveCollectiblesRegistryPromise;
    liveCollectiblesRegistryPromise = Promise.allSettled([
      marketJson("https://api.tgmrkt.io/api/v1/collections?limit=200", {}, 5000),
      fetchThermosRegistry(),
    ]).then((results) => {
      const registry = { validGiftCollectionNames: [], validStickerCollectionNames: [], updatedAt: new Date().toISOString() };
      STICKER_COLLECTION_ADDRESSES.clear();
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          const rows = registryItems(result.value);
          const isMrkt = index === 0;
          applyRegistryRows(rows, registry, { gifts: true, stickers: !isMrkt });
          if (!isMrkt) applyStickerRegistryRows(rows);
        }
      });
      registry.validGiftCollectionNames = [...new Set(registry.validGiftCollectionNames)];
      registry.validStickerCollectionNames = [...new Set(registry.validStickerCollectionNames)];
      collectiblesRegistry.validGiftCollectionNames = registry.validGiftCollectionNames;
      collectiblesRegistry.validStickerCollectionNames = registry.validStickerCollectionNames;
      collectiblesRegistry.stickerCollectionAddresses = [...STICKER_COLLECTION_ADDRESSES];
      liveCollectiblesRegistryCache = registry;
      liveCollectiblesRegistryExpiresAt = Date.now() + 30 * 60 * 1000;
      console.log(`[REGISTRY] ${STICKER_COLLECTION_ADDRESSES.size} sticker collections loaded`);
      return registry;
    }).finally(() => {
      liveCollectiblesRegistryPromise = null;
    });
    return liveCollectiblesRegistryPromise;
  }


  return { expandStickerAliases, getLiveCollectiblesRegistryCache, getStickerCategoryCache, inferStickerBrandName, isPlausibleStickerFloor, isSuspiciousStickerCandidate, normalizeStickerKey, refreshCollectiblesRegistry, refreshStickerCollectionsRegistryFile, stickerAddressKeys, stickerAnimationPayload, stickerCategoryRegistry, stickerCategoryRegistryFromSnapshot, stickerSnapshotFloor, stickerdomPrice, stickerdomStatsFeed, stickersToolsFloor, stickersToolsMarketStats, stickersToolsStatsFloor, thermosStickerCharacterStats, thermosStickerCollectionDetails, thermosStickerStats };
}

module.exports = { createStickerMarket };
