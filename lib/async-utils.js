"use strict";

// Resolve with the promise's value, or with `fallback` if it rejects or does
// not settle within `timeoutMs`. Used so one slow upstream never stalls a
// whole response.
function settleWithin(promise, timeoutMs, fallback = null) {
  let timeout = 0;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => {
      timeout = setTimeout(() => resolve(fallback), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeout));
}

// Run `mapper` over `items` with at most `limit` calls in flight, keeping order.
async function mapLimit(items = [], limit = 4, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

module.exports = { mapLimit, settleWithin };
