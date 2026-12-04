const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { createTelegramMiniApp } = require("../lib/telegram-miniapp");

const BOT_TOKEN = "123456:TEST-TOKEN";
const app = createTelegramMiniApp({
  giftLayeredMediaPayload: () => null,
  giftTraitLookup: () => null,
  priceWalletGiftsFromD1: async (gifts) => gifts,
  tonUsdRate: async () => 5,
});

function signedInitData(fields, token = BOT_TOKEN) {
  const params = new URLSearchParams(fields);
  const dataCheck = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", crypto.createHmac("sha256", secret).update(dataCheck).digest("hex"));
  return params.toString();
}

test("a Telegram Mini App session signed with the bot token is accepted", (t) => {
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  t.after(() => { delete process.env.TELEGRAM_BOT_TOKEN; });
  const initData = signedInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 42, first_name: "Vix" }) });
  const session = app.verifyTelegramWebAppInitData(initData);
  assert.equal(session.userId, "42");
});

test("sessions signed by another bot, tampered or expired are rejected", (t) => {
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  t.after(() => { delete process.env.TELEGRAM_BOT_TOKEN; });
  const fresh = String(Math.floor(Date.now() / 1000));
  const otherBot = signedInitData({ auth_date: fresh, user: JSON.stringify({ id: 42 }) }, "999:OTHER");
  assert.throws(() => app.verifyTelegramWebAppInitData(otherBot), /could not be verified/);
  const tampered = signedInitData({ auth_date: fresh, user: JSON.stringify({ id: 42 }) }).replace("42", "43");
  assert.throws(() => app.verifyTelegramWebAppInitData(tampered), /could not be verified/);
  const old = signedInitData({ auth_date: String(Math.floor(Date.now() / 1000) - 3 * 24 * 3600), user: JSON.stringify({ id: 42 }) });
  assert.throws(() => app.verifyTelegramWebAppInitData(old), /expired/);
});

test("without a bot token the server refuses Telegram sign-in", () => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  assert.throws(() => app.verifyTelegramWebAppInitData("hash=x"), /not configured/);
});
