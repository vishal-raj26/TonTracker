"use strict";

// GeckoTerminal (CoinGecko's on-chain DEX data): free, no key, 30 calls a
// minute. Used for jetton price charts and market stats now that the tonscan,
// DeDust and STON.fi chart endpoints are gone.

const BASE = "https://api.geckoterminal.com/api/v2/networks/ton";
const CALLS_PER_MINUTE = 25; // stay under the published 30/min

// Candle size and count for each chart range the app asks for.
const RANGE_CANDLES = {
  "24h": { timeframe: "minute", aggregate: 15, limit: 96 },
  day: { timeframe: "minute", aggregate: 15, limit: 96 },
  "7d": { timeframe: "hour", aggregate: 1, limit: 168 },
  week: { timeframe: "hour", aggregate: 1, limit: 168 },
  "30d": { timeframe: "hour", aggregate: 4, limit: 180 },
  month: { timeframe: "hour", aggregate: 4, limit: 180 },
  year: { timeframe: "day", aggregate: 1, limit: 365 },
  all: { timeframe: "day", aggregate: 1, limit: 1000 },
};

function createGeckoTerminal({ fetchJson, friendlyAddress = (address) => address, now = Date.now }) {
  const callTimes = [];
  const poolCache = new Map();

  function takeCall() {
    const cutoff = now() - 60_000;
    while (callTimes.length && callTimes[0] < cutoff) callTimes.shift();
    if (callTimes.length >= CALLS_PER_MINUTE) throw new Error("geckoterminal rate budget used");
    callTimes.push(now());
  }

  async function get(path) {
    takeCall();
    return fetchJson(`${BASE}${path}`);
  }

  async function tokenInfo(address) {
    const token = friendlyAddress(address);
    const payload = await get(`/tokens/${encodeURIComponent(token)}`);
    const attributes = payload?.data?.attributes || {};
    const number = (value) => (Number(value) > 0 ? Number(value) : null);
    return {
      priceUsd: number(attributes.price_usd),
      marketCap: number(attributes.market_cap_usd),
      fdv: number(attributes.fdv_usd),
      volume24h: number(attributes.volume_usd?.h24),
      liquidityUsd: number(attributes.total_reserve_in_usd),
    };
  }

  // The most liquid pool for the token; cached for an hour because pools
  // rarely change and every lookup costs part of the rate budget.
  async function topPool(token) {
    const cached = poolCache.get(token);
    if (cached && cached.expiresAt > now()) return cached.pool;
    const payload = await get(`/tokens/${encodeURIComponent(token)}/pools?page=1`);
    const pools = (Array.isArray(payload?.data) ? payload.data : [])
      .map((pool) => ({ address: pool?.attributes?.address, reserve: Number(pool?.attributes?.reserve_in_usd || 0) }))
      .filter((pool) => pool.address)
      .sort((a, b) => b.reserve - a.reserve);
    const pool = pools[0]?.address || "";
    poolCache.set(token, { pool, expiresAt: now() + 60 * 60 * 1000 });
    return pool;
  }

  async function tokenChart(address, range = "24h") {
    const token = friendlyAddress(address);
    const pool = await topPool(token);
    if (!pool) return [];
    const { timeframe, aggregate, limit } = RANGE_CANDLES[range] || RANGE_CANDLES["24h"];
    const params = new URLSearchParams({ aggregate: String(aggregate), limit: String(limit), currency: "usd", token });
    const payload = await get(`/pools/${encodeURIComponent(pool)}/ohlcv/${timeframe}?${params}`);
    const candles = payload?.data?.attributes?.ohlcv_list;
    return (Array.isArray(candles) ? candles : [])
      .map(([seconds, , , , close]) => ({ timestamp: Number(seconds) * 1000, price: Number(close) }))
      .filter((point) => Number.isFinite(point.timestamp) && point.price > 0)
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  return { tokenChart, tokenInfo };
}

module.exports = { RANGE_CANDLES, createGeckoTerminal };
