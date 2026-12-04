"use strict";

// A per-UTC-day allowance. The gift sales backfill uses it to cap how many
// rows it writes to Cloudflare D1 each day, so a long history import can run
// on the free plan instead of exhausting the daily read/write limits.
function utcDay(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function createDailyBudget(limit, now = () => Date.now()) {
  const cap = Math.max(0, Math.floor(Number(limit) || 0));
  let day = utcDay(now());
  let used = 0;
  function roll() {
    const today = utcDay(now());
    if (today !== day) {
      day = today;
      used = 0;
    }
  }
  return {
    get limit() { return cap; },
    remaining() {
      roll();
      return Math.max(0, cap - used);
    },
    spend(amount) {
      roll();
      used += Math.max(0, Math.floor(Number(amount) || 0));
      return Math.max(0, cap - used);
    },
    exhausted() {
      roll();
      return used >= cap;
    },
    msUntilReset() {
      const current = now();
      const next = new Date(utcDay(current) + "T00:00:00.000Z").getTime() + 24 * 60 * 60 * 1000;
      return Math.max(0, next - current);
    },
  };
}

module.exports = { createDailyBudget, utcDay };
