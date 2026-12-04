const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

// Cloudflare Builds offers to "fix" a name mismatch by renaming wrangler.jsonc.
// That once deployed the gift registry's code over the app. Each config must
// keep naming its own Worker.
test("each Wrangler config names its own Worker", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.match(read("wrangler.jsonc"), /"name":\s*"tontrack-gift-registry"/);
  assert.match(read("wrangler.jsonc"), /"main":\s*"cloudflare\/gift-registry-worker\.mjs"/);
  assert.match(read("wrangler-app.jsonc"), /"name":\s*"tontrack-app-edge"/);
  assert.match(read("wrangler-app.jsonc"), /"main":\s*"cloudflare\/tontrack-app-edge\.mjs"/);
});
