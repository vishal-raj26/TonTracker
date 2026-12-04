"use strict";

// Portfolio value history: wallet snapshots, balance reconstruction per range
// (1D/7D/1M), the on-disk history cache and background build jobs.
const path = require("path");

function createWalletHistory({ canonicalAddressKey, dataDir, enrichJettonRates, fetchJettonHistory, fs, getRateChart, historyJettonsFromOperations, historyRanges, jettonBalanceAtDate, nanoToTon, priceAt, tonApi, tonUsdRate, walletHistoryJobs }) {
  const snapshotsFile = path.join(dataDir, "wallet-snapshots.json");
  const historyCacheDir = path.join(dataDir, "history-cache");
  const diffCache = new Map();
  const walletHistoryCache = new Map();
  const historyCacheVersion = "short-ranges-v3";
  const walletHistoryTtl = 15 * 60 * 1000;
  let historyBuildQueue = Promise.resolve();
  function readSnapshots() {
    try {
      return JSON.parse(fs.readFileSync(snapshotsFile, "utf8"));
    } catch {
      return [];
    }
  }

  function writeSnapshots(snapshots) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(snapshotsFile, JSON.stringify(snapshots, null, 2));
  }

  function historyCacheKey(address, range) {
    return `${canonicalAddressKey(address)}:${historyCacheVersion}:${range}`;
  }

  function historyCachePath(address, range) {
    const safeAddress = canonicalAddressKey(address).replace(/[^a-z0-9_-]/gi, "_");
    return path.join(historyCacheDir, safeAddress, `${historyCacheVersion}-${range}.json`);
  }

  function readHistoryDiskCache(address, range) {
    try {
      const payload = JSON.parse(fs.readFileSync(historyCachePath(address, range), "utf8"));
      return Array.isArray(payload.points) ? payload.points : [];
    } catch {
      return [];
    }
  }

  function writeHistoryDiskCache(address, range, points) {
    const filePath = historyCachePath(address, range);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({
      version: historyCacheVersion,
      address: String(address).toLowerCase(),
      range,
      cachedAt: new Date().toISOString(),
      points,
    }, null, 2));
  }

  function saveWalletSnapshot(address, summary) {
    const snapshots = readSnapshots();
    const normalizedAddress = canonicalAddressKey(address);
    const snapshot = {
      address: normalizedAddress,
      walletAddress: String(address || ""),
      timestamp: new Date().toISOString(),
      valueUsd: summary.totalUsd,
      tonBalance: summary.tonBalance,
      tonValueUsd: summary.tonValueUsd,
      jettonsValueUsd: summary.jettonsValueUsd,
      tokenCount: summary.tokenCount,
      nftCount: summary.nftCount,
      source: "tonapi-import",
    };
    snapshots.push(snapshot);
    writeSnapshots(snapshots.slice(-5000));
    return snapshot;
  }

  function rangeStart(range, now = new Date()) {
    return new Date(now.getTime() - ({ "1D": 1, "7D": 7, "1M": 30, "3M": 92, "1Y": 366 }[range] || 1) * 86400000);
  }

  function historySampleBuckets(range, now = new Date()) {
    const shift = (date, amount, unit) => unit === "month"
      ? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + amount, date.getUTCDate(), date.getUTCHours()))
      : new Date(date.getTime() + amount * (unit === "day" ? 86400000 : 3600000));
    const dayStart = (date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const monthStart = (date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
    const candidates = (start, end, stepHours) => {
      const rows = [];
      for (let date = new Date(start); date < end && date <= now; date = shift(date, stepHours, "hour")) rows.push(date);
      return rows.length ? rows : [start];
    };
    const spaced = (start, count, stepHours) => Array.from({ length: count }, (_, index) => {
      if (index === count - 1) return [now];
      const from = new Date(start.getTime() + ((now - start) * index) / (count - 1));
      const to = new Date(start.getTime() + ((now - start) * (index + 1)) / (count - 1));
      return candidates(from, to, stepHours);
    });
    if (range === "1D" || range === "7D" || range === "3M") {
      const config = { "1D": [25, 1], "7D": [15, 1], "3M": [17, 24] }[range];
      return spaced(range === "3M" ? dayStart(rangeStart(range, now)) : rangeStart(range, now), ...config);
    }
    if (range === "1M") {
      const today = dayStart(now);
      return Array.from({ length: 31 }, (_, index) => {
        const start = shift(today, index - 30, "day");
        const rows = candidates(start, shift(start, 1, "day"), 6).filter((date) => date <= now);
        if (start <= now && now < shift(start, 1, "day") && rows.at(-1)?.getTime() !== now.getTime()) rows.push(now);
        return rows;
      });
    }
    if (range === "1Y") {
      const current = monthStart(now);
      const buckets = Array.from({ length: 13 }, (_, index) => {
        const start = shift(current, index - 12, "month");
        const end = shift(start, 1, "month") < now ? shift(start, 1, "month") : now;
        const rows = candidates(start, end, 6);
        if (start <= now && now < shift(start, 1, "month") && rows.at(-1)?.getTime() !== now.getTime()) rows.push(now);
        return rows;
      });
      historySampleBuckets("3M", now).concat(historySampleBuckets("1M", now), historySampleBuckets("7D", now)).flat().forEach((date) => {
        const bucket = buckets.find((rows) => rows[0] && monthStart(rows[0]).getTime() === monthStart(date).getTime());
        if (bucket && date <= now) bucket.push(date);
      });
      return buckets.map((rows) => [...new Map(rows.sort((a, b) => a - b).map((date) => [date.getTime(), date])).values()]);
    }
    return Array.from({ length: 7 }, (_, index) => [new Date(now.getTime() - (6 - index) * 14 * 86400000)]);
  }

  function unix(date) {
    return Math.floor(date.getTime() / 1000);
  }

  function unixHour(date) {
    return Math.floor(date.getTime() / 3600000) * 3600;
  }

  async function accountBalanceChange(address, start, end) {
    const key = `${address}:${unix(start)}:${unix(end)}`;
    if (diffCache.has(key)) return diffCache.get(key);
    const payload = await tonApi(`/accounts/${encodeURIComponent(address)}/diff?start_date=${unix(start)}&end_date=${unix(end)}`);
    diffCache.set(key, Number(payload?.balance_change ?? payload?.balanceChange ?? 0));
    return diffCache.get(key);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function accountBalanceChangeWithRetry(address, start, end) {
    try {
      return await accountBalanceChange(address, start, end);
    } catch (error) {
      if (!String(error.message).toLowerCase().includes("rate limit")) throw error;
      await sleep(1800);
      return accountBalanceChange(address, start, end);
    }
  }

  function chartStaleness(range) {
    return range === "1D" ? 6 * 3600000 : 48 * 3600000;
  }

  function currentPortfolioPoint(address, date, tonBalance, tonPrice, jettonValueUsd, jettons, source = "current-prices") {
    const held = jettons.filter((item) => Number(item.balance || 0) > 0);
    return {
      address: address.toLowerCase(), timestamp: date.toISOString(), valueUsd: tonBalance * tonPrice + jettonValueUsd,
      tonBalance, jettonValueUsd, tonUsdRate: tonPrice,
      assetCount: held.length + (tonBalance > 0 ? 1 : 0),
      pricedAssetCount: held.filter((item) => Number(item.valueUsd || 0) > 0).length + (tonBalance > 0 ? 1 : 0),
      source,
    };
  }

  function activeHistoryBuckets(range, operations, now) {
    const buckets = historySampleBuckets(range, now);
    const activity = operations.map((row) => Number(row.utime || 0)).filter(Boolean).map((time) => new Date(time * 1000)).filter((date) => date <= now).sort((a, b) => a - b);
    const first = activity[0];
    const rows = buckets.map((bucket, index) => {
      const base = bucket.filter((date) => date <= now).sort((a, b) => a - b);
      if (!base.length) return [];
      const end = buckets[index + 1]?.[0] || now;
      return [...new Map([...base, ...activity.filter((date) => date >= base[0] && date < end)].sort((a, b) => a - b).map((date) => [date.getTime(), date])).values()];
    }).map((bucket) => first ? bucket.filter((date) => date >= first) : bucket).filter((bucket) => bucket.length);
    if (!rows.length) return [[now]];
    if (rows.at(-1).at(-1).getTime() < now.getTime()) rows.at(-1).push(now);
    return rows;
  }

  async function buildWalletHistory(address, currentTonBalance, range = "1D", jettons = [], { exact = false, onPoint } = {}) {
    const now = new Date();
    const currentTonUsd = await tonUsdRate();
    let currentJettonValueUsd = jettons.reduce((sum, item) => sum + Number(item.valueUsd || 0), 0);
    if (exact && !currentJettonValueUsd && jettons.some((item) => Number(item.balance || 0) > 0)) {
      currentJettonValueUsd = jettons.reduce((sum, item) => sum + Number(item.balance || 0) * Number(item.priceUsd || 0), 0);
    }
    const currentPoint = currentPortfolioPoint(address, now, currentTonBalance, currentTonUsd, currentJettonValueUsd, jettons);
    const operations = exact ? await fetchJettonHistory(address, rangeStart(range, now)) : [];
    const historyJettons = exact ? await enrichJettonRates(historyJettonsFromOperations(jettons, operations), true) : jettons;
    const firstActivity = operations.reduce((earliest, row) => {
      const timestamp = Number(row.utime || 0);
      return timestamp && (!earliest || timestamp < earliest) ? timestamp : earliest;
    }, 0);
    const buckets = exact ? activeHistoryBuckets(range, operations, now) : historySampleBuckets(range, now).map((bucket) => bucket.slice(0, 1));
    const start = buckets.flat()[0] || rangeStart(range, now);
    const tonChart = await getRateChart("TON", start, now);
    if (!tonChart.length) console.warn(`TON chart empty for ${range}; using current TON/USD rate for all points.`);
    const points = [];
    for (const bucket of buckets) {
      try {
        const candidates = [];
        for (const date of bucket) {
          if (date >= now) { candidates.push(currentPoint); continue; }
          let tonBalance = currentTonBalance;
          if (exact && firstActivity && date.getTime() < firstActivity * 1000) tonBalance = 0;
          if (exact && currentTonBalance > 0 && !["3M", "1Y"].includes(range)) {
            try { tonBalance = Math.max(0, nanoToTon(Math.round(currentTonBalance * 1e9) - await accountBalanceChangeWithRetry(address, date, now))); }
            catch (error) { console.warn(`TON diff unavailable for ${date.toISOString()}: ${error.message}`); }
          }
          const tonPrice = priceAt(tonChart, date, currentTonUsd, chartStaleness(range));
          if (!exact) { candidates.push(currentPortfolioPoint(address, date, tonBalance, tonPrice, currentJettonValueUsd, jettons, "approx-current-holdings")); continue; }
          let jettonValueUsd = 0;
          let assetCount = tonBalance > 0 ? 1 : 0;
          let pricedAssetCount = tonBalance > 0 && tonPrice > 0 ? 1 : 0;
          historyJettons.forEach((jetton) => {
            const balance = jettonBalanceAtDate(jetton, date, address, operations);
            const value = balance * Number(jetton.priceUsd || 0);
            if (balance > 0) assetCount += 1;
            if (value > 0) pricedAssetCount += 1;
            jettonValueUsd += value;
          });
          candidates.push({ address: address.toLowerCase(), timestamp: date.toISOString(), valueUsd: tonBalance * tonPrice + jettonValueUsd, tonBalance, jettonValueUsd, tonUsdRate: tonPrice, assetCount, pricedAssetCount, source: "portfolio-at-time" });
        }
        const best = candidates.sort((a, b) => Number(b.valueUsd || 0) - Number(a.valueUsd || 0))[0];
        if (best) points.push(best);
        onPoint?.(points.slice());
      } catch (error) {
        console.warn(`Skipping history bucket ${bucket[0]?.toISOString() || "unknown"}: ${error.message}`);
      }
    }
    if (!points.length) points.push(currentPoint);
    else points[points.length - 1] = currentPoint;
    onPoint?.(points.slice());
    return points;
  }

  function approximateWalletHistory(address, currentTonBalance, range, jettons) {
    return buildWalletHistory(address, currentTonBalance, range, jettons);
  }

  function reconstructWalletHistory(address, currentTonBalance, range, jettons, options = {}) {
    return buildWalletHistory(address, currentTonBalance, range, jettons, { exact: true, onPoint: options.onPoint });
  }

  function cacheHistoryPoints(address, range, points, source = "memory") {
    const key = historyCacheKey(address, range);
    walletHistoryCache.set(key, { points, expiresAt: Date.now() + walletHistoryTtl, source });
    return points;
  }

  function clearWalletHistoryCache(address) {
    const prefix = `${canonicalAddressKey(address)}:`;
    for (const key of walletHistoryCache.keys()) {
      if (key.startsWith(prefix)) walletHistoryCache.delete(key);
    }
  }

  function historyJobStatus(address, range) {
    const key = historyCacheKey(address, range);
    const cached = walletHistoryCache.get(key);
    if (cached?.points) return { status: "ready", points: cached.points, source: cached.source || "memory" };
    const diskPoints = readHistoryDiskCache(address, range);
    if (diskPoints.length) return { status: "ready", points: cacheHistoryPoints(address, range, diskPoints, "disk"), source: "disk" };
    const job = walletHistoryJobs.get(key);
    if (job) return { status: job.status, points: [], error: job.error || null, source: "job" };
    return { status: "missing", points: [], source: "none" };
  }

  function startHistoryJob(address, currentTonBalance, range, jettons) {
    const existing = historyJobStatus(address, range);
    if (existing.status === "ready") return existing;
    const key = historyCacheKey(address, range);
    const activeJob = walletHistoryJobs.get(key);
    if (activeJob && ["queued", "building"].includes(activeJob.status)) return activeJob;
    const job = {
      status: "queued", points: [], error: null, address, range, currentTonBalance, jettons, approxPoints: [],
      queuedAt: new Date().toISOString(), startedAt: null, finishedAt: null,
    };
    walletHistoryJobs.set(key, job);
    approximateWalletHistory(address, currentTonBalance, range, jettons)
      .then((points) => { job.approxPoints = points; })
      .catch((error) => console.warn(`Approx history failed for ${range}: ${error.message}`));
    job.promise = historyBuildQueue.then(async () => {
      job.status = "building";
      job.startedAt = new Date().toISOString();
      try {
        job.points = await reconstructWalletHistory(address, currentTonBalance, range, jettons, { onPoint: (points) => { job.points = points; } });
        writeHistoryDiskCache(address, range, job.points);
        cacheHistoryPoints(address, range, job.points);
        job.status = "ready";
        job.finishedAt = new Date().toISOString();
        return job.points;
      } catch (error) {
        job.status = "error";
        job.error = error.message;
        job.finishedAt = new Date().toISOString();
        throw error;
      }
    });
    historyBuildQueue = job.promise.catch(() => {});
    job.promise.catch((error) => console.warn(`History job failed for ${range}: ${error.message}`));
    return job;
  }

  function startWalletHistoryJobs(address, currentTonBalance, jettons) {
    historyRanges.forEach((range) => startHistoryJob(address, currentTonBalance, range, jettons));
  }


  return { approximateWalletHistory, clearWalletHistoryCache, historyCacheKey, historyJobStatus, saveWalletSnapshot, sleep, startHistoryJob, startWalletHistoryJobs, unix, unixHour };
}

module.exports = { createWalletHistory };
