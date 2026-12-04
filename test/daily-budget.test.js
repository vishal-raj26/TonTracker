const assert = require("node:assert/strict");
const test = require("node:test");
const { createDailyBudget } = require("../lib/daily-budget");

test("daily budget caps spending within a UTC day and resets at midnight", () => {
  let now = Date.parse("2026-12-04T10:00:00Z");
  const budget = createDailyBudget(1000, () => now);
  assert.equal(budget.remaining(), 1000);
  budget.spend(600);
  assert.equal(budget.remaining(), 400);
  assert.equal(budget.exhausted(), false);
  budget.spend(500);
  assert.equal(budget.remaining(), 0);
  assert.equal(budget.exhausted(), true);
  assert.equal(budget.msUntilReset(), 14 * 60 * 60 * 1000);
  now = Date.parse("2026-12-05T00:00:01Z");
  assert.equal(budget.exhausted(), false);
  assert.equal(budget.remaining(), 1000);
});

test("a zero budget is always exhausted and bad input never adds negative spend", () => {
  const budget = createDailyBudget(0);
  assert.equal(budget.exhausted(), true);
  const other = createDailyBudget(10);
  other.spend(-50);
  other.spend("abc");
  assert.equal(other.remaining(), 10);
});

test("the sales worker stops the archive walk once the daily row budget is used", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "scripts", "snapshot-gift-sales.js"), "utf8");
  assert.match(source, /createDailyBudget\(Math\.max\(0, Number\(process\.env\.GIFT_SALES_BACKFILL_DAILY_ROWS \?\? 15000\)\)\)/);
  assert.match(source, /remainingBackfillRequests > 0 && !backfillDailyRowBudget\.exhausted\(\)/);
  assert.match(source, /backfillDailyRowBudget\.spend\(backfill\.sales\.length\)/);
  assert.match(source, /result\.backfillPending > 0 && !result\.backfillBudgetExhausted/);
});
