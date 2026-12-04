"use strict";

// Wallet activity feed and transaction details (TON Center actions, TonAPI events).
function createWalletActivity({ canonicalAddressKey, dnsNameCache, friendlyTonAddress, jettonAddressKey, nativeTonLogo, parseTonAddress, rawTonAddress, settleWithin, stonAssetMap, tonApi, tonApiKey, tonCenter, tonUsdRate, getUsdTonRate }) {
  const walletActivityCache = new Map();
  const txActionCache = new Map();
  function normalizeEvents(payload) {
    return (payload?.events || [])
      .map((event) => ({
      id: event.event_id,
      timestamp: event.timestamp,
      date: event.timestamp ? new Date(event.timestamp * 1000).toISOString() : null,
      actions: (event.actions || []).map((action) => ({
        type: action.type,
        status: action.status,
        simplePreview: action.simple_preview || null,
      })),
    }))
      .filter((event) => event.actions.some((action) => {
        const preview = action.simplePreview || {};
        const text = `${action.type || ""} ${preview.name || ""} ${preview.value || ""} ${preview.description || ""}`.toLowerCase();
        if (!/(tontransfer|jettontransfer|jettonswap|ton|jetton|token|swap)/i.test(text)) return false;
        if (/nft|gift|sticker/i.test(text)) return false;
        if (String(preview.value || "").includes("<")) return false;
        const tonMatch = String(preview.value || "").match(/[-+]?\d+(?:\.\d+)?\s*TON/i);
        if (!tonMatch) return true;
        return Math.abs(Number.parseFloat(tonMatch[0])) > 0;
      }))
      .slice(0, 15);
  }

  async function tokenMetadataMap(addresses) {
    const unique = [...new Set(addresses.filter(Boolean))];
    if (!unique.length) return new Map();
    const map = new Map(await stonAssetMap());
    const batchSize = 20;
    for (let index = 0; index < unique.length; index += batchSize) {
      const batch = unique.slice(index, index + batchSize);
      try {
        const payload = await tonCenter(`/metadata?${batch.map((address) => `address=${encodeURIComponent(address)}`).join("&")}`);
        Object.entries(payload || {}).forEach(([address, item]) => {
          const info = item?.token_info?.[0] || {};
          map.set(jettonAddressKey(address), {
            symbol: map.get(jettonAddressKey(address))?.symbol || info.symbol || "JETTON",
            decimals: Number(info.extra?.decimals || info.decimals || 9),
            name: map.get(jettonAddressKey(address))?.name || info.name || info.symbol || "Jetton",
            image: map.get(jettonAddressKey(address))?.image || info.image || info.extra?._image_medium || info.extra?._image_small || "",
          });
        });
      } catch (error) {
        console.warn(`TonCenter metadata unavailable: ${error.message}`);
      }
    }
    return map;
  }

  function formatTokenAmount(raw, decimals = 9) {
    const amount = Number(raw || 0) / 10 ** (Number(decimals) || 0);
    if (!Number.isFinite(amount)) return "0";
    return amount.toLocaleString(undefined, { maximumFractionDigits: amount >= 10 ? 2 : 4 });
  }

  function actionTonUsd(valueText, tonUsdRate) {
    const match = String(valueText || "").match(/([-+]?\d+(?:\.\d+)?)\s*(?:GRAM|TON)/i);
    if (!match) return "";
    const usd = Math.abs(Number.parseFloat(match[1])) * tonUsdRate;
    return Number.isFinite(usd) ? `â‰ˆ $${usd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "";
  }

  function actionCounterparty(type, details, direction, walletRaw) {
    if (/swap/i.test(type)) return details.dex_outgoing_transfer?.source || details.dex_incoming_transfer?.destination || details.sender || "";
    if (direction === "Sent") return details.destination || details.receiver || "";
    if (direction === "Received") return details.source || details.sender || "";
    return details.source || details.sender || details.destination || details.receiver || "";
  }

  function actionDirection(type, details, walletRaw) {
    if (/swap/i.test(type)) return "Swap";
    const source = jettonAddressKey(details.source || details.sender);
    const destination = jettonAddressKey(details.destination || details.receiver);
    if (source === walletRaw) return "Sent";
    if (destination === walletRaw) return "Received";
    return "Received";
  }

  function collectActionAssets(actions) {
    const assets = [];
    actions.forEach((action) => {
      const details = action.details || {};
      if (details.asset) assets.push(details.asset);
      if (details.asset_in) assets.push(details.asset_in);
      if (details.asset_out) assets.push(details.asset_out);
      if (details.dex_incoming_transfer?.asset) assets.push(details.dex_incoming_transfer.asset);
      if (details.dex_outgoing_transfer?.asset) assets.push(details.dex_outgoing_transfer.asset);
    });
    return assets;
  }

  function signedAmountDisplay(value, direction) {
    if (direction === "Swap") return value || "0 GRAM";
    if (!value) return "0 GRAM";
    if (/^[+\-âˆ’]/.test(value)) return value;
    return `${direction === "Sent" ? "âˆ’" : "+"}${value}`;
  }

  function tokenLogo(symbol = "GRAM", image = "") {
    return { symbol: String(symbol || "TOK").slice(0, 8), image: image || "" };
  }

  async function resolveTonName(address) {
    const friendly = friendlyTonAddress(address);
    if (!friendly) return "";
    const key = friendly.toLowerCase();
    if (dnsNameCache.has(key)) return dnsNameCache.get(key);
    const resolveWithTonCenter = async () => {
      const payload = await tonCenter(`/dns/records?wallet=${encodeURIComponent(friendly)}&limit=10`);
      return (payload?.records || []).map((record) => String(record?.domain || "")).find((domain) => domain.endsWith(".ton")) || "";
    };
    if (!tonApiKey) {
      try { dnsNameCache.set(key, await resolveWithTonCenter()); }
      catch { dnsNameCache.set(key, ""); }
      return dnsNameCache.get(key);
    }
    try {
      const payload = await tonApi(`/accounts/${encodeURIComponent(friendly)}`);
      const name = payload?.name || payload?.dns || "";
      dnsNameCache.set(key, name && name.endsWith(".ton") ? name : "");
    } catch {
      try {
        dnsNameCache.set(key, await resolveWithTonCenter());
      } catch {
        dnsNameCache.set(key, "");
      }
    }
    return dnsNameCache.get(key);
  }

  async function normalizeTonCenterActions(actions, walletAddress, tonUsdRate = getUsdTonRate(), { enrichMetadata = true } = {}) {
    const walletRaw = rawTonAddress(walletAddress);
    // The first visible Activity response must not wait on per-asset metadata
    // endpoints. They are optional presentation enrichment and frequently rate
    // limited; native/NFT events remain complete without them.
    const metadata = enrichMetadata ? await tokenMetadataMap(collectActionAssets(actions)) : new Map();
    const tonLogo = nativeTonLogo;
    const normalized = actions
      .filter((action) => /^(ton_transfer|jetton_transfer|jetton_swap|nft_transfer|nft_purchase|nft_sale)$/i.test(action.type || ""))
      .map((action) => {
        const type = String(action.type || "");
        const details = action.details || {};
        const direction = actionDirection(type, details, walletRaw);
        const sender = details.source || details.sender || details.dex_incoming_transfer?.source || "";
        const recipient = details.destination || details.receiver || details.dex_outgoing_transfer?.destination || "";
        const counterparty = actionCounterparty(type, details, direction, walletRaw);
        let name = "Ton Transfer";
        let value = "";
        let logos = [tokenLogo("GRAM", tonLogo)];
        if (type === "ton_transfer") {
          const ton = Number(details.value || 0) / 1e9;
          if (ton <= 0) return null;
          value = `${ton.toLocaleString(undefined, { maximumFractionDigits: ton >= 10 ? 2 : 4 })} GRAM`;
        } else if (type === "jetton_transfer") {
          const meta = metadata.get(jettonAddressKey(details.asset)) || {};
          name = `${meta.symbol || "Jetton"} Transfer`;
          value = `${formatTokenAmount(details.amount, meta.decimals)} ${meta.symbol || "JETTON"}`;
          logos = [tokenLogo(meta.symbol || "JET", meta.image)];
        } else if (type === "jetton_swap") {
          name = "Swap Tokens";
          const incoming = details.dex_incoming_transfer || {};
          const outgoing = details.dex_outgoing_transfer || {};
          const inMeta = incoming.asset ? (metadata.get(jettonAddressKey(incoming.asset)) || {}) : { symbol: "GRAM", decimals: 9 };
          const outMeta = outgoing.asset ? (metadata.get(jettonAddressKey(outgoing.asset)) || {}) : { symbol: "GRAM", decimals: 9 };
          value = `${formatTokenAmount(incoming.amount, inMeta.decimals)} ${inMeta.symbol || "JETTON"} â†’ ${formatTokenAmount(outgoing.amount, outMeta.decimals)} ${outMeta.symbol || "GRAM"}`;
        } else if (/^nft_(transfer|purchase|sale)$/i.test(type)) {
          const nft = details.nft || details.item || details.nft_item || {};
          const metadata = nft.metadata || details.metadata || {};
          name = metadata.name || nft.name || details.name || (/transfer/i.test(type) ? "Collectible transfer" : "Collectible sale");
          value = details.price
            ? `${formatTokenAmount(details.price, 9)} GRAM`
            : "1 collectible";
          logos = [tokenLogo("NFT", metadata.image || nft.image || details.image || "")];
        }
        if (type === "jetton_swap") {
          const incoming = details.dex_incoming_transfer || {};
          const outgoing = details.dex_outgoing_transfer || {};
          const inMeta = incoming.asset ? (metadata.get(jettonAddressKey(incoming.asset)) || {}) : { symbol: "GRAM", decimals: 9, image: tonLogo };
          const outMeta = outgoing.asset ? (metadata.get(jettonAddressKey(outgoing.asset)) || {}) : { symbol: "GRAM", decimals: 9, image: tonLogo };
          logos = [tokenLogo(inMeta.symbol || "JET", inMeta.image), tokenLogo(outMeta.symbol || "GRAM", outMeta.image || tonLogo)];
        }
        if (String(value).includes("<")) return null;
        txActionCache.set(String(action.trace_id || action.action_id), {
          hash: action.trace_id || action.action_id,
          type: direction,
          description: name,
          amount: signedAmountDisplay(value, direction),
          usdValue: actionTonUsd(value, tonUsdRate) || "n/a",
          sender: friendlyTonAddress(sender || walletAddress),
          recipient: friendlyTonAddress(recipient || counterparty || walletAddress),
          feeRecipient: friendlyTonAddress(counterparty || recipient || sender || walletAddress),
          assetLogos: logos,
          timestamp: (action.end_utime || action.trace_end_utime || action.start_utime) ? new Date((action.end_utime || action.trace_end_utime || action.start_utime) * 1000).toISOString() : new Date().toISOString(),
          status: action.success ? "Success" : "Failed",
        });
        return {
          id: action.action_id,
          timestamp: action.end_utime || action.trace_end_utime || action.start_utime,
          date: (action.end_utime || action.trace_end_utime || action.start_utime) ? new Date((action.end_utime || action.trace_end_utime || action.start_utime) * 1000).toISOString() : null,
          actions: [{
            type,
            status: action.success ? "ok" : "failed",
            simplePreview: {
              name,
              value,
              direction,
              usdValue: actionTonUsd(value, tonUsdRate),
              transactionHash: action.trace_id || action.action_id,
              sender: friendlyTonAddress(sender),
              recipient: friendlyTonAddress(recipient),
              counterparty: friendlyTonAddress(counterparty),
              assetLogos: logos,
              gasFee: "$0.00",
              searchText: [
                type,
                name,
                value,
                direction,
                action.trace_id,
                action.action_id,
                details.source,
                details.destination,
                details.sender,
                details.receiver,
                details.asset,
                details.asset_in,
                details.asset_out,
              ].filter(Boolean).join(" "),
            },
          }],
        };
      })
      .filter(Boolean);
    return normalized;
  }

  async function walletActivity(address, limit = 1000) {
    address = parseTonAddress(address);
    const boundedLimit = Math.max(1, Math.min(500, Number(limit) || 200));
    const cacheKey = `${canonicalAddressKey(address)}:${boundedLimit}`;
    const cached = walletActivityCache.get(cacheKey);
    if (cached?.value && cached.expiresAt > Date.now()) return cached.value;
    if (cached?.promise) return cached.promise;
    const promise = (async () => {
    const [payload, currentTonUsd] = await Promise.all([
      tonCenter(`/actions?account=${encodeURIComponent(address)}&limit=${boundedLimit}&sort=desc`),
      settleWithin(tonUsdRate(), 650, 0),
    ]);
    const value = {
      source: "toncenter",
      address,
      activity: await normalizeTonCenterActions(payload?.actions || [], address, currentTonUsd, { enrichMetadata: false }),
    };
    walletActivityCache.set(cacheKey, { value, expiresAt: Date.now() + 30 * 1000 });
    return value;
    })().catch((error) => {
      walletActivityCache.delete(cacheKey);
      throw error;
    });
    walletActivityCache.set(cacheKey, { promise, expiresAt: Date.now() + 30 * 1000 });
    return promise;
  }

  async function transactionDetail(hash) {
    const payload = await tonCenter(`/transactions?hash=${encodeURIComponent(hash)}&limit=1`);
    const tx = payload?.transactions?.[0] || null;
    if (!tx) throw new Error("Transaction not found");
    const cached = txActionCache.get(String(hash)) || {};
    const feeTon = `${formatTokenAmount(tx.total_fees || 0, 9)} GRAM`;
    const feeUsd = actionTonUsd(feeTon, await tonUsdRate()) || "$0.00";
    const sender = cached.sender || friendlyTonAddress(tx.in_msg?.source || tx.account || "");
    const recipient = cached.recipient || friendlyTonAddress(tx.in_msg?.destination || tx.account || "");
    const recipientAddress = cached.feeRecipient || cached.recipient || friendlyTonAddress(tx.in_msg?.destination || tx.account || "");
    const [senderName, recipientName] = await Promise.all([resolveTonName(sender), resolveTonName(recipient)]);
    return {
      hash: tx.hash || hash,
      sender,
      senderName,
      recipient,
      recipientName,
      recipientAddress,
      amount: cached.amount || `${formatTokenAmount(tx.in_msg?.value || 0, 9)} GRAM`,
      usdValue: cached.usdValue || actionTonUsd(`${formatTokenAmount(tx.in_msg?.value || 0, 9)} GRAM`, await tonUsdRate()) || "n/a",
      gasFee: `${feeTon} Â· ${feeUsd}`,
      timestamp: tx.now ? new Date(tx.now * 1000).toISOString() : "",
      status: cached.status || (tx.description?.aborted ? "Failed" : "Success"),
      type: cached.type || "Transaction",
      description: cached.description || "TON Transaction",
      assetLogos: cached.assetLogos || [tokenLogo("TON", nativeTonLogo)],
      tonscanUrl: `https://tonscan.org/tx/${encodeURIComponent(tx.hash || hash)}`,
    };
  }

  function sameAddress(a, b) {
    return jettonAddressKey(a) === jettonAddressKey(b);
  }


  return { normalizeTonCenterActions, resolveTonName, sameAddress, transactionDetail, walletActivity };
}

module.exports = { createWalletActivity };
