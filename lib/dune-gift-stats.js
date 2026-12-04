"use strict";

// Gift collection and model statistics from Dune (holders, supply, mint price).
// Pauses itself when Dune runs out of credits; see noteDuneFailure.

function createDuneGiftStats({ duneApiKey, duneGiftCollectionStatsQueryId, duneGiftModelStatsQueryId, giftCollectionAliasKeys, giftSnapshotKey, requestedGiftModelPairs, settleWithin }) {
  let duneGiftModelStatsCache = { rows: [], expiresAt: 0, promise: null };
  let duneGiftCollectionStatsCache = { rows: [], expiresAt: 0, promise: null };
  const duneGiftCollectionHolderCache = new Map();
  let duneGiftCollectionHolderRefresh = null;
  function modelStatsNumber(...values) {
    for (const value of values) {
      if (value === undefined || value === null || value === "") continue;
      const numeric = Number(String(value).replace(/%$/, ""));
      if (Number.isFinite(numeric) && numeric >= 0) return numeric;
    }
    return null;
  }

  // Dune answers 401/402/403 when the key is invalid or its credits are used up.
  // Stop calling it for a day instead of failing every 15 minutes, and keep any
  // stats already loaded. The UI shows unavailable stats rather than guesses.
  let duneSuspendedUntil = 0;
  function duneAvailable() {
    return Boolean(duneApiKey) && Date.now() >= duneSuspendedUntil;
  }
  function noteDuneFailure(status) {
    const code = Number(status || 0);
    const pauseMs = [401, 402, 403].includes(code) ? 24 * 60 * 60 * 1000 : code === 429 ? 60 * 60 * 1000 : 0;
    if (!pauseMs) return;
    const wasActive = Date.now() >= duneSuspendedUntil;
    duneSuspendedUntil = Date.now() + pauseMs;
    if (wasActive) console.warn(`[dune] paused for ${Math.round(pauseMs / 3600000)}h after HTTP ${code}`);
  }

  function duneSqlString(value = "") {
    return `'${String(value || "").replace(/'/g, "''")}'`;
  }

  async function executeDuneSql(sql = "", { timeoutMs = 30000 } = {}) {
    if (!duneAvailable() || !sql.trim()) return [];
    const executeResponse = await fetch("https://api.dune.com/api/v1/sql/execute", {
      method: "POST",
      headers: {
        "x-dune-api-key": duneApiKey,
        "content-type": "application/json",
        "accept": "application/json",
      },
      body: JSON.stringify({ sql, performance: "small" }),
    });
    if (!executeResponse.ok) {
      noteDuneFailure(executeResponse.status);
      throw new Error(`Dune SQL execute failed (${executeResponse.status})`);
    }
    const execution = await executeResponse.json();
    const executionId = execution?.execution_id;
    if (!executionId) throw new Error("Dune SQL execute did not return an execution id");
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const resultResponse = await fetch(`https://api.dune.com/api/v1/execution/${encodeURIComponent(executionId)}/results`, {
        headers: { "x-dune-api-key": duneApiKey, "accept": "application/json" },
      });
      if (!resultResponse.ok) throw new Error(`Dune SQL results failed (${resultResponse.status})`);
      const result = await resultResponse.json();
      if (result?.state === "QUERY_STATE_COMPLETED") return Array.isArray(result?.result?.rows) ? result.result.rows : [];
      if (String(result?.state || "").includes("FAILED")) throw new Error(`Dune SQL ${result.state}`);
    }
    throw new Error("Dune SQL timed out");
  }

  function normalizeDuneGiftModelStatsRow(row = {}) {
    const collection = String(row.collection || row.collection_name || row.gift || row.gift_name || row.collectionName || "").trim();
    const model = String(row.model || row.model_name || row.trait_model || row.modelName || "").trim();
    if (!collection || !model) return null;
    return {
      collection,
      model,
      modelCount: modelStatsNumber(row.model_count, row.count, row.supply, row.model_supply),
      supplyPct: modelStatsNumber(row.model_supply_pct, row.supply_pct, row.rarity_pct, row.percent),
      holderCount: modelStatsNumber(row.holder_count, row.holders, row.unique_holders),
      transferCount7d: modelStatsNumber(row.transfer_count_7d, row.transfers_7d, row.activity_7d),
      transferCount30d: modelStatsNumber(row.transfer_count_30d, row.transfers_30d, row.activity_30d),
      upgradedCount: modelStatsNumber(row.upgraded_count, row.onchain_count, row.minted_count, row.nft_count),
      source: "dune",
    };
  }

  function normalizeDuneGiftCollectionStatsRow(row = {}) {
    const collection = String(row.collection || row.collection_name || row.gift || row.gift_name || row.collectionName || "").trim();
    if (!collection) return null;
    const collectionAddress = String(row.collection_address || row.collectionAddress || row.address || "").trim();
    const initialSupply = modelStatsNumber(row.initial_supply, row.total_minted, row.minted_total, row.total_supply, row.supply);
    const currentSupply = modelStatsNumber(row.current_supply, row.upgraded_supply, row.upgraded_count, row.onchain_supply, row.onchain_count, row.nft_count);
    const maxSupply = modelStatsNumber(row.max_supply, row.current_max_supply);
    const burnedFromSupply = initialSupply !== null && maxSupply !== null && initialSupply >= maxSupply ? initialSupply - maxSupply : null;
    const unupgradedFromSupply = maxSupply !== null && currentSupply !== null && maxSupply >= currentSupply ? maxSupply - currentSupply : null;
    const unupgradedSupply = modelStatsNumber(row.unupgraded_supply, row.telegram_supply, row.tg_supply, row.offchain_supply, unupgradedFromSupply);
    const activeSupply = currentSupply !== null && unupgradedSupply !== null ? currentSupply + unupgradedSupply : maxSupply;
    const holdOnchainPct = activeSupply > 0 && currentSupply !== null ? (currentSupply / activeSupply) * 100 : null;
    const holdTelegramPct = activeSupply > 0 && unupgradedSupply !== null ? (unupgradedSupply / activeSupply) * 100 : null;
    return {
      collection,
      collectionAddress,
      mintPriceStars: modelStatsNumber(row.mint_price_stars, row.mint_stars, row.price_stars, row.initial_price_stars),
      mintPriceTon: modelStatsNumber(row.mint_price_ton, row.mint_ton, row.price_ton, row.initial_price_ton, row.price_ton),
      mintPriceUsd: modelStatsNumber(row.mint_price_usd, row.mint_usd, row.price_usd, row.initial_price_usd, row.price_usd),
      upgradedSupply: currentSupply,
      unupgradedSupply,
      burnedCount: modelStatsNumber(row.burned_count, row.total_burned, row.burned_supply, row.burn_count, burnedFromSupply),
      holdOnchainPct: modelStatsNumber(row.hold_onchain_pct, row.hold_onchain, row.onchain_hold_pct, holdOnchainPct),
      holdTelegramPct: modelStatsNumber(row.hold_tg_pct, row.hold_in_tg, row.hold_telegram_pct, row.telegram_hold_pct, holdTelegramPct),
      onchainHolders: modelStatsNumber(row.onchain_holders, row.holders_onchain, row.nft_holders, row.unique_onchain_holders),
      tgHolders: modelStatsNumber(row.tg_holders, row.telegram_holders, row.holders_tg, row.unique_tg_holders),
      totalMinted: initialSupply,
      source: "dune",
    };
  }

  async function duneGiftCollectionOnchainHolders(rows = []) {
    // Saved Dune result sets already provide the collection statistics used by
    // the product. This separate ad-hoc SQL query is paid on some Dune plans;
    // keep it explicit rather than repeatedly failing a prewarm cycle.
    if (!duneApiKey || process.env.DUNE_COLLECTION_HOLDERS_ENABLED !== "1") return new Map();
    const addresses = [...new Set(rows.map((row) => String(row?.collectionAddress || "").trim()).filter(Boolean))];
    if (!addresses.length) return new Map();
    const now = Date.now();
    const result = new Map();
    const missing = [];
    addresses.forEach((address) => {
      const key = address.toLowerCase();
      const cached = duneGiftCollectionHolderCache.get(key);
      if (cached?.expiresAt > now) {
        result.set(key, cached.value);
        return;
      }
      missing.push(address);
    });
    if (!missing.length) return result;
    const valuesSql = missing.map((address) => `(${duneSqlString(address)})`).join(",\n");
    const sql = `
  WITH target(collection_address) AS (
    VALUES ${valuesSql}
  ),
  latest_owner AS (
    SELECT collection_address, owner_address
    FROM (
      SELECT
        lower(collection_address) AS collection_address,
        nft_item_address,
        owner_address,
        row_number() OVER (
          PARTITION BY nft_item_address
          ORDER BY timestamp DESC, lt DESC
        ) AS rn
      FROM ton.nft_events
      WHERE lower(collection_address) IN (SELECT lower(collection_address) FROM target)
        AND owner_address IS NOT NULL
    )
    WHERE rn = 1
  )
  SELECT collection_address, count(DISTINCT owner_address) AS onchain_holders
  FROM latest_owner
  GROUP BY 1`;
    try {
      const holderRows = await executeDuneSql(sql, { timeoutMs: 85000 });
      holderRows.forEach((row) => {
        const key = String(row.collection_address || "").toLowerCase();
        const value = modelStatsNumber(row.onchain_holders);
        if (!key || value === null) return;
        result.set(key, value);
        duneGiftCollectionHolderCache.set(key, { value, expiresAt: now + 6 * 60 * 60 * 1000 });
      });
      missing.forEach((address) => {
        const key = address.toLowerCase();
        if (result.has(key)) return;
        duneGiftCollectionHolderCache.set(key, { value: null, expiresAt: now + 30 * 60 * 1000 });
      });
    } catch (error) {
      console.warn(`[dune-collection-holders] ${error.message}`);
    }
    return result;
  }

  async function latestDuneGiftModelStatsRows() {
    if (!duneGiftModelStatsQueryId) return [];
    if (!duneAvailable()) return duneGiftModelStatsCache.rows || [];
    if (duneGiftModelStatsCache.expiresAt > Date.now()) return duneGiftModelStatsCache.rows;
    if (duneGiftModelStatsCache.promise) return duneGiftModelStatsCache.promise;
    duneGiftModelStatsCache.promise = fetch(`https://api.dune.com/api/v1/query/${encodeURIComponent(duneGiftModelStatsQueryId)}/results`, {
      headers: { "x-dune-api-key": duneApiKey, "accept": "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) {
          noteDuneFailure(response.status);
          throw new Error(`Dune model stats failed (${response.status})`);
        }
        const payload = await response.json();
        const rows = Array.isArray(payload?.result?.rows) ? payload.result.rows : [];
        const normalized = rows.map(normalizeDuneGiftModelStatsRow).filter(Boolean);
        duneGiftModelStatsCache = { rows: normalized, expiresAt: Date.now() + 15 * 60 * 1000, promise: null };
        return normalized;
      })
      .catch((error) => {
        duneGiftModelStatsCache.promise = null;
        if (duneAvailable()) console.warn(`[dune-model-stats] ${error.message}`);
        return duneGiftModelStatsCache.rows || [];
      });
    return duneGiftModelStatsCache.promise;
  }

  async function latestDuneGiftCollectionStatsRows() {
    if (!duneGiftCollectionStatsQueryId) return [];
    if (!duneAvailable()) return duneGiftCollectionStatsCache.rows || [];
    if (duneGiftCollectionStatsCache.expiresAt > Date.now()) return duneGiftCollectionStatsCache.rows;
    if (duneGiftCollectionStatsCache.promise) return duneGiftCollectionStatsCache.promise;
    duneGiftCollectionStatsCache.promise = fetch(`https://api.dune.com/api/v1/query/${encodeURIComponent(duneGiftCollectionStatsQueryId)}/results`, {
      headers: { "x-dune-api-key": duneApiKey, "accept": "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) {
          noteDuneFailure(response.status);
          throw new Error(`Dune collection stats failed (${response.status})`);
        }
        const payload = await response.json();
        const rows = Array.isArray(payload?.result?.rows) ? payload.result.rows : [];
        const normalized = rows.map(normalizeDuneGiftCollectionStatsRow).filter(Boolean);
        duneGiftCollectionStatsCache = { rows: normalized, expiresAt: Date.now() + 15 * 60 * 1000, promise: null };
        return normalized;
      })
      .catch((error) => {
        duneGiftCollectionStatsCache.promise = null;
        if (duneAvailable()) console.warn(`[dune-collection-stats] ${error.message}`);
        return duneGiftCollectionStatsCache.rows || [];
      });
    return duneGiftCollectionStatsCache.promise;
  }

  function normalizedGiftCollectionStats(collection = "", dune = null) {
    const holderCacheKey = String(dune?.collectionAddress || "").toLowerCase();
    const cachedHolder = holderCacheKey ? duneGiftCollectionHolderCache.get(holderCacheKey) : null;
    return {
      collection,
      mintPriceStars: modelStatsNumber(dune?.mintPriceStars),
      mintPriceTon: modelStatsNumber(dune?.mintPriceTon),
      mintPriceUsd: modelStatsNumber(dune?.mintPriceUsd),
      upgradedSupply: modelStatsNumber(dune?.upgradedSupply),
      unupgradedSupply: modelStatsNumber(dune?.unupgradedSupply),
      burnedCount: modelStatsNumber(dune?.burnedCount),
      holdOnchainPct: modelStatsNumber(dune?.holdOnchainPct),
      holdTelegramPct: modelStatsNumber(dune?.holdTelegramPct),
      onchainHolders: modelStatsNumber(
        dune?.onchainHolders,
        cachedHolder?.expiresAt > Date.now() ? cachedHolder.value : null
      ),
      tgHolders: modelStatsNumber(dune?.tgHolders),
      totalMinted: modelStatsNumber(dune?.totalMinted),
      source: dune ? "dune" : "unavailable",
      updatedAt: dune?.updatedAt || "",
    };
  }

  function refreshDuneGiftCollectionHoldersInBackground(rows = []) {
    if (duneGiftCollectionHolderRefresh || !rows.length) return;
    duneGiftCollectionHolderRefresh = duneGiftCollectionOnchainHolders(rows)
      .catch((error) => console.warn(`[dune-collection-holders] background refresh failed: ${error.message}`))
      .finally(() => {
        duneGiftCollectionHolderRefresh = null;
      });
  }

  async function giftCollectionStatsSnapshotForPairs(pairs = [], { waitMs = 0 } = {}) {
    const requested = requestedGiftModelPairs(pairs);
    if (!requested.length) return [];
    let duneRows = duneGiftCollectionStatsCache.rows;
    if (!duneRows.length && waitMs > 0) {
      duneRows = await settleWithin(latestDuneGiftCollectionStatsRows(), waitMs, []);
    } else if (duneGiftCollectionStatsCache.expiresAt <= Date.now()) {
      latestDuneGiftCollectionStatsRows().catch(() => []);
    }
    const duneByKey = new Map();
    duneRows.forEach((row) => {
      giftCollectionAliasKeys(row.collection).forEach((key) => duneByKey.set(key, row));
    });
    const unique = new Map();
    requested.forEach((pair) => {
      if (unique.has(pair.collectionKey)) return;
      const dune = pair.collectionKeys.map((key) => duneByKey.get(key)).find(Boolean);
      unique.set(pair.collectionKey, normalizedGiftCollectionStats(pair.collection, dune));
    });
    refreshDuneGiftCollectionHoldersInBackground(duneRows);
    return [...unique.values()];
  }

  async function giftModelStatsSnapshotForPairs(pairs = [], { waitMs = 0 } = {}) {
    const requested = requestedGiftModelPairs(pairs);
    if (!requested.length) return [];
    let duneRows = duneGiftModelStatsCache.rows;
    if (!duneRows.length && waitMs > 0) {
      duneRows = await settleWithin(latestDuneGiftModelStatsRows(), waitMs, []);
    } else if (duneGiftModelStatsCache.expiresAt <= Date.now()) {
      latestDuneGiftModelStatsRows().catch(() => []);
    }
    const duneByKey = new Map();
    duneRows.forEach((row) => {
      giftCollectionAliasKeys(row.collection).forEach((collectionKey) => {
        duneByKey.set(`${collectionKey}:${giftSnapshotKey(row.model)}`, row);
      });
    });
    const unique = new Map();
    requested.forEach((pair) => {
      const key = `${pair.collectionKey}:${pair.modelKey}`;
      if (unique.has(key)) return;
      const dune = pair.collectionKeys
        .map((collectionKey) => duneByKey.get(`${collectionKey}:${pair.modelKey}`))
        .find(Boolean);
      unique.set(key, {
        collection: pair.collection,
        model: pair.model,
        modelCount: modelStatsNumber(dune?.modelCount),
        supplyPct: modelStatsNumber(dune?.supplyPct),
        holderCount: modelStatsNumber(dune?.holderCount),
        transferCount7d: modelStatsNumber(dune?.transferCount7d),
        transferCount30d: modelStatsNumber(dune?.transferCount30d),
        upgradedCount: modelStatsNumber(dune?.upgradedCount),
        source: dune ? "dune" : "unavailable",
        updatedAt: dune?.updatedAt || "",
      });
    });
    return [...unique.values()];
  }

  return { duneAvailable, giftCollectionStatsSnapshotForPairs, giftModelStatsSnapshotForPairs, latestDuneGiftCollectionStatsRows, latestDuneGiftModelStatsRows, modelStatsNumber, normalizedGiftCollectionStats, refreshDuneGiftCollectionHoldersInBackground, noteDuneFailure };
}

module.exports = { createDuneGiftStats };
