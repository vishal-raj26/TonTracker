"use strict";

// One pass of the Telegram market scan: take the gift combinations wallets
// hold that have no fresh price, look each up on Telegram's resale market and
// send the result to the gift registry. Requests are spaced out, and the pass
// stops at the first flood-wait so the Telegram account is never pushed.

function floodWaitSeconds(error) {
  const match = /FLOOD_WAIT_(\d+)|FLOOD_WAIT.*?(\d+)/.exec(String(error?.message || error || ""));
  return match ? Number(match[1] || match[2]) : 0;
}

async function runTelegramMarketScan({ fetchTargets, exactFloor, postResult, sleep, intervalMs = 2000, log = () => {} }) {
  const targets = await fetchTargets();
  const summary = { targets: targets.length, found: 0, empty: 0, failed: 0, floodWaitSeconds: 0 };
  for (const [index, target] of targets.entries()) {
    if (index > 0) await sleep(intervalMs);
    let result;
    try {
      result = await exactFloor(target);
    } catch (error) {
      const wait = floodWaitSeconds(error);
      if (wait) {
        summary.floodWaitSeconds = wait;
        log(`[telegram-market] flood wait ${wait}s; stopping this pass`);
        break;
      }
      summary.failed += 1;
      log(`[telegram-market] ${target.collection} / ${target.model} / ${target.backdrop} failed: ${String(error?.message || error).slice(0, 160)}`);
      continue;
    }
    if (result.status === "found") summary.found += 1;
    else summary.empty += 1;
    await postResult({
      collection: target.collection,
      model: target.model,
      backdrop: target.backdrop,
      symbol: target.symbol || "",
      floorTon: result.floorTon,
      floorStars: result.floorStars,
      listedCount: result.status === "found" ? result.listedCount : 0,
      listingUrl: result.listingUrl,
      listingId: result.listingId,
      snapshotAt: new Date().toISOString(),
    });
  }
  return summary;
}

module.exports = { floodWaitSeconds, runTelegramMarketScan };
