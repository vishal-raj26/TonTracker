const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const start = app.indexOf("const HISTORY_STATUS_FIRST_DELAY_MS");
const end = app.indexOf("function stopHistoryStatusPolling");
const snippet = app.slice(start, end);

function loadPolling() {
  const timers = [];
  const context = {
    timers,
    historyStatusTimer: 0,
    pollHistoryStatus: () => {},
    setTimeout: (fn, ms) => { timers.push(ms); return timers.length; },
  };
  vm.createContext(context);
  vm.runInContext(`${snippet}; this.api = { nextHistoryStatusDelay, scheduleHistoryStatusPoll, max: HISTORY_STATUS_MAX_POLLS };`, context);
  return context;
}

test("history status polling backs off and stops after a bounded number of checks", () => {
  const context = loadPolling();
  assert.ok(start > 0 && end > start, "polling helpers must exist in app.js");
  for (let i = 0; i < 100; i += 1) context.api.scheduleHistoryStatusPoll();
  assert.equal(context.timers.length, context.api.max, "polling must stop after the cap");
  for (let i = 1; i < context.timers.length; i += 1) assert.ok(context.timers[i] >= context.timers[i - 1], "gaps must never shrink");
  assert.equal(context.timers[0], 3500);
  assert.equal(Math.max(...context.timers), 60_000);
  const dailyRequests = context.timers.length;
  assert.ok(dailyRequests < 100, "one open wallet must not poll thousands of times");
});

test("history status polling pauses while the app is hidden", () => {
  assert.match(app, /if \(typeof document !== "undefined" && document\.hidden\) return;/);
  assert.match(app, /document\.addEventListener\("visibilitychange"/);
});
