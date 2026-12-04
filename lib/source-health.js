"use strict";

// Live check of every outside data source the app depends on. Each probe makes
// one small read-only request, the same way the app does, and reports whether
// the source still answers. Results are cached so the page cannot be used to
// hammer providers.

const USDT = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
const UA = "Mozilla/5.0 TonTrack/1.0";
const jsonPost = (body, extra = {}) => ({
  method: "POST",
  headers: { accept: "application/json", "content-type": "application/json", "user-agent": UA, ...extra },
  body: JSON.stringify(body),
});

const PROBES = [
  // Gift market data
  { name: "thermos-collections", purpose: "gift collection floors", url: "https://proxy.thermos.gifts/api/v1/collections" },
  { name: "thermos-tg-collections", purpose: "sticker collections", url: "https://api.thermos.tg/api/collections?limit=2" },
  { name: "mrkt-collections", purpose: "gift/sticker collections", url: "https://api.tgmrkt.io/api/v1/collections?limit=2" },
  { name: "mrkt-feed", purpose: "recent gift sales", url: "https://api.tgmrkt.io/api/v1/feed", init: jsonPost({ count: 2, cursor: "" }, { origin: "https://cdn.tgmrkt.io", referer: "https://cdn.tgmrkt.io/" }) },
  { name: "portal-market-collections", purpose: "Portals collections (new host)", url: "https://portal-market.com/api/collections?limit=2" },
  { name: "portal-market-floors", purpose: "Portals floors (new host)", url: "https://portal-market.com/api/collections/floors" },
  { name: "portal-market-search", purpose: "Portals cheapest listings (new host)", url: "https://portal-market.com/api/nfts/search?offset=0&limit=2&sort_by=price+asc&filter_by_collections=Plush+Pepe&status=listed" },
  { name: "portal-market-actions", purpose: "Portals sale history (new host)", url: "https://portal-market.com/api/market/actions/?offset=0&limit=2&sort_by=latest&action_types=buy" },
  { name: "tonnel-sales", purpose: "gift sale history", url: "https://gifts2.tonnel.network/api/saleHistory", init: jsonPost({ page: 1, limit: 2 }, { origin: "https://market.tonnel.network", referer: "https://market.tonnel.network/" }) },
  { name: "gift-satellite", purpose: "sales archive (worker)", url: "https://gift-satellite.dev/api" },
  { name: "poso-see-tg", purpose: "gift listings", url: "https://poso.see.tg/api/gifts?limit=1" },
  { name: "fragment-gift-json", purpose: "gift metadata", url: "https://nft.fragment.com/gift/plushpepe-1.json" },
  { name: "tggifts-floors", purpose: "candidate: free daily Fragment floors", url: "https://tggifts.com/data/floors-daily.json" },
  { name: "changes-tg-backdrops", purpose: "gift backdrop layers", url: "https://cdn.changes.tg/gifts/backdrops.json" },
  // Stickers
  { name: "stickers-tools", purpose: "sticker floors", url: "https://stickers.tools/api/v1/market/stats" },
  { name: "stickerdom", purpose: "sticker stats", url: "https://data.stickerdom.store/data/web-stats.json" },
  { name: "goodies", purpose: "Goodies sticker collections", url: "https://goodies-9c55.onrender.com/api/collections" },
  // Coin and token prices
  { name: "coingecko-the-open-network", purpose: "GRAM/USD price", url: "https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd" },
  { name: "defillama", purpose: "GRAM/USD history fallback", url: "https://coins.llama.fi/prices/current/coingecko:the-open-network" },
  { name: "tonapi-rates", purpose: "GRAM/USD from TonAPI", url: "https://tonapi.io/v2/rates?tokens=ton&currencies=usd" },
  { name: "dexscreener", purpose: "jetton prices", url: `https://api.dexscreener.com/tokens/v1/ton/${USDT}` },
  { name: "stonfi-assets", purpose: "jetton list and prices", url: `https://api.ston.fi/v1/assets/${USDT}` },
  { name: "stonfi-chart", purpose: "jetton chart", url: `https://api.ston.fi/v1/assets/${USDT}/chart?period=1d` },
  { name: "dedust-chart", purpose: "jetton chart", url: `https://api.dedust.io/v2/assets/${USDT}/chart?period=1d` },
  { name: "dedust-prices", purpose: "jetton prices", url: "https://api.dedust.io/v2/prices" },
  { name: "tonscan-dyor", purpose: "jetton info and chart", url: `https://jetton-index.tonscan.org/public-dyor/jettons/${USDT}` },
  { name: "geckoterminal", purpose: "candidate: jetton prices/charts", url: `https://api.geckoterminal.com/api/v2/networks/ton/tokens/${USDT}` },
  { name: "geckoterminal-pools", purpose: "candidate: jetton pools for charts", url: `https://api.geckoterminal.com/api/v2/networks/ton/tokens/${USDT}/pools?page=1` },
  // Chain data
  { name: "toncenter-v3", purpose: "wallet, NFTs, jettons", url: "https://toncenter.com/api/v3/masterchainInfo" },
  { name: "tonapi-status", purpose: "wallet, NFTs, jettons", url: "https://tonapi.io/v2/status" },
  { name: "getgems-graphql", purpose: "wallet NFTs", url: "https://api.getgems.io/graphql", init: jsonPost({ query: "{__typename}" }) },
  { name: "tonstat", purpose: "network stats (HTML scrape)", url: "https://tonstat.com/" },
];

function createSourceHealth({ fetchImpl = (...args) => fetch(...args), now = Date.now, cacheMs = 5 * 60 * 1000, timeoutMs = 8000, probes = PROBES } = {}) {
  let cached = null;
  let running = null;

  async function probe({ name, purpose, url, init = {} }) {
    const started = now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        ...init,
        headers: init.headers || { accept: "application/json", "user-agent": UA },
        signal: controller.signal,
      });
      const text = await response.text();
      return {
        name, purpose, url,
        status: response.status,
        ok: response.ok,
        ms: now() - started,
        bytes: text.length,
        sample: text.slice(0, 200).replace(/\s+/g, " "),
      };
    } catch (error) {
      return { name, purpose, url, status: 0, ok: false, ms: now() - started, error: error.name === "AbortError" ? "timeout" : error.message };
    } finally {
      clearTimeout(timer);
    }
  }

  async function check({ force = false } = {}) {
    if (!force && cached && now() - cached.at < cacheMs) return cached.value;
    if (running) return running;
    running = Promise.all(probes.map(probe)).then((results) => {
      const value = {
        checkedAt: new Date(now()).toISOString(),
        up: results.filter((result) => result.ok).length,
        down: results.filter((result) => !result.ok).map((result) => result.name),
        results,
      };
      cached = { at: now(), value };
      return value;
    }).finally(() => { running = null; });
    return running;
  }

  return { check };
}

module.exports = { PROBES, createSourceHealth };
