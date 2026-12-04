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

module.exports = { settleWithin };
