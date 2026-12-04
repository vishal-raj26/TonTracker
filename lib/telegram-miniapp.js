"use strict";

// Telegram Mini App sign-in, gift import and signed media tickets.
// Dependencies on the rest of the server are passed in so this file can be
// read and tested on its own.
const crypto = require("crypto");
const path = require("path");
const zlib = require("zlib");

function createTelegramMiniApp({ giftLayeredMediaPayload, giftTraitLookup, priceWalletGiftsFromD1, tonUsdRate }) {
  function telegramWebAppConfigured() {
    return Boolean(String(process.env.TELEGRAM_BOT_TOKEN || "").trim());
  }

  function telegramProfile(user = {}) {
    return {
      id: String(user.id || ""),
      firstName: String(user.first_name || user.firstName || "Telegram"),
      lastName: String(user.last_name || user.lastName || ""),
      username: String(user.username || ""),
      photoUrl: String(user.photo_url || user.photoUrl || ""),
    };
  }

  function verifyTelegramWebAppInitData(initData) {
    if (!telegramWebAppConfigured()) throw new Error("Telegram Mini App auth is not configured on this server");
    const params = new URLSearchParams(String(initData || ""));
    const receivedHash = String(params.get("hash") || "");
    const authDate = Number(params.get("auth_date") || 0);
    const userJson = params.get("user");
    if (!receivedHash || !userJson || !Number.isFinite(authDate) || authDate <= 0) throw new Error("Telegram did not provide a valid Mini App session");
    if ((Date.now() / 1000) - authDate > 24 * 60 * 60) throw new Error("Your Telegram session expired. Reopen TonTrack from Telegram.");

    params.delete("hash");
    const dataCheckString = [...params.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    const secret = crypto.createHmac("sha256", "WebAppData").update(String(process.env.TELEGRAM_BOT_TOKEN)).digest();
    const expectedHash = crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex");
    if (receivedHash.length !== expectedHash.length || !crypto.timingSafeEqual(Buffer.from(receivedHash), Buffer.from(expectedHash))) {
      throw new Error("Telegram session could not be verified");
    }

    const user = JSON.parse(userJson);
    if (!user?.id) throw new Error("Telegram did not provide an account identity");
    return { userId: String(user.id), profile: telegramProfile(user) };
  }

  async function telegramBotApi(method, body) {
    const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload?.ok) throw new Error(payload?.description || `Telegram ${method} failed`);
    return payload.result;
  }

  function telegramGiftTrait(gift = {}, label = "") {
    const key = String(label || "").toLowerCase();
    const direct = gift?.[key];
    const attribute = (Array.isArray(gift?.attributes) ? gift.attributes : []).find((item) => (
      String(item?.type || item?.trait_type || item?.name || "").toLowerCase() === key
    ));
    const value = direct || attribute || {};
    const name = String(value?.name || value?.value || "").trim();
    if (!name) return null;
    const rarityPerMille = Number(value?.rarity_per_mille ?? value?.rarityPerMille ?? 0);
    return {
      trait_type: label,
      label,
      value: name,
      rarity_per_mille: Number.isFinite(rarityPerMille) ? rarityPerMille : 0,
      rarity: rarityPerMille > 0 ? `${rarityPerMille / 10}%` : "",
    };
  }

  function telegramGiftAttributes(gift = {}) {
    return ["Model", "Backdrop", "Symbol"]
      .map((label) => telegramGiftTrait(gift, label))
      .filter(Boolean);
  }

  function telegramGiftCollectionName(gift = {}) {
    const raw = String(gift?.base_name || gift?.collection_name || gift?.collection?.name || gift?.title || gift?.name || "Telegram Gift").trim();
    return raw.replace(/\s+#\d+\s*$/i, "").trim() || "Telegram Gift";
  }

  function telegramGiftMedia(...candidates) {
    const usableStickerMedia = (sticker) => {
      if (!sticker) return null;
      if (!sticker?.file_id) return null;
      const previewFileId = sticker?.thumbnail?.file_id ? String(sticker.thumbnail.file_id) : "";
      // Keep a thumbnail for immediate paint and the source sticker for the
      // real animation. Both are Telegram-issued file ids, never guessed URLs.
      if (sticker.is_animated) return { previewFileId, fileId: String(sticker.file_id), mediaType: "lottie" };
      if (sticker.is_video) return { previewFileId, fileId: String(sticker.file_id), mediaType: "video" };
      return { previewFileId, fileId: String(sticker.file_id), mediaType: "image" };
    };
    for (const gift of candidates) {
      if (!gift || typeof gift !== "object") continue;
      const media = usableStickerMedia(gift?.sticker)
        || usableStickerMedia(gift?.model?.sticker)
        || (gift?.thumbnail?.file_id ? { fileId: String(gift.thumbnail.file_id), mediaType: "image" } : null)
        || (gift?.photo?.file_id ? { fileId: String(gift.photo.file_id), mediaType: "image" } : null);
      if (media) return media;
    }
    return null;
  }

  const telegramWebAppMediaTickets = new Map();
  const telegramWebAppMediaCache = new Map();

  function telegramWebAppMediaTicket(fileId) {
    const now = Date.now();
    for (const [ticket, entry] of telegramWebAppMediaTickets) {
      if (entry.expiresAt <= now) telegramWebAppMediaTickets.delete(ticket);
    }
    const ticket = crypto.randomBytes(18).toString("base64url");
    telegramWebAppMediaTickets.set(ticket, {
      fileId,
      expiresAt: now + 60 * 60 * 1000,
    });
    const payload = Buffer.from(JSON.stringify({
      fileId,
      expiresAt: now + 60 * 60 * 1000,
    })).toString("base64url");
    const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
    const signature = botToken
      ? crypto.createHmac("sha256", botToken).update(payload).digest("base64url")
      : "";
    return `/api/telegram/webapp/file?ticket=${encodeURIComponent(ticket)}&payload=${encodeURIComponent(payload)}&signature=${encodeURIComponent(signature)}`;
  }

  async function telegramMiniAppAssets(initData) {
    const identity = verifyTelegramWebAppInitData(initData);
    const entries = [];
    let offset = "";

    // Telegram returns a cursor; follow it so an account with more than 100 gifts is complete.
    for (let pageNumber = 0; pageNumber < 50; pageNumber += 1) {
      const page = await telegramBotApi("getUserGifts", {
        user_id: identity.userId,
        // Import every owned Telegram gift. Only unique gifts with model/backdrop
        // traits are eligible for exact-combo pricing further below.
        exclude_unlimited: false,
        exclude_limited_upgradable: false,
        exclude_limited_non_upgradable: false,
        exclude_from_blockchain: false,
        exclude_unique: false,
        offset,
        limit: 100,
      });
      entries.push(...(page?.gifts || []));
      const nextOffset = String(page?.next_offset || "");
      if (!nextOffset || nextOffset === offset) break;
      offset = nextOffset;
    }

    const normalization = {
      entries: entries.length,
      unique: 0,
      regular: 0,
      missingMedia: 0,
      layered: 0,
      backdrops: 0,
      symbols: 0,
      symbolSamples: [],
    };
    const gifts = entries.map((entry, index) => {
      // getUserGifts returns an OwnedGift wrapper. Its documented `type` tells
      // us whether `gift` is unique; unique_gift is not a Bot API field.
      const ownedGift = entry && typeof entry === "object" ? entry : {};
      const gift = ownedGift.gift && typeof ownedGift.gift === "object" ? ownedGift.gift : {};
      const isUnique = ownedGift.type === "unique";
      const collection = telegramGiftCollectionName(gift);
      const attributes = telegramGiftAttributes(gift);
      const traits = giftTraitLookup(attributes);
      // Match TON-wallet imports: a floor is model + backdrop level. Symbols
      // remain visible traits, but must never decide whether this gift can use
      // the shared backdrop floor.
      const hasPriceTraits = Boolean(traits.model && traits.backdrop);
      if (isUnique) normalization.unique += 1;
      else normalization.regular += 1;
      // Keep Telegram's complete sticker only as the normal static fallback.
      // Layered rendering must use the same model-only input as wallet gifts.
      const media = telegramGiftMedia(
        { sticker: gift?.sticker },
        gift,
        ownedGift,
      );
      const imageFileId = media?.fileId || "";
      const previewFileId = media?.previewFileId || "";
      if (!imageFileId) normalization.missingMedia += 1;
      const mediaType = media?.mediaType || "image";
      const image = mediaType === "image"
        ? (imageFileId ? telegramWebAppMediaTicket(imageFileId) : "")
        : (previewFileId ? telegramWebAppMediaTicket(previewFileId) : "");
      const animationUrl = mediaType === "image" || !imageFileId ? "" : telegramWebAppMediaTicket(imageFileId);
      // Use the exact same composer input contract as a TON-wallet gift. The
      // registry resolves model, backdrop, and symbol layers; Telegram's owned
      // gift media is only the normal fallback when a layer is unregistered.
      const layeredMedia = giftLayeredMediaPayload({
        collectionName: collection,
        attributes,
        image,
        animationUrl,
        mediaType,
      });
      if (layeredMedia) normalization.layered += 1;
      if (layeredMedia?.backdropPalette) normalization.backdrops += 1;
      if (layeredMedia?.patternImageUrl) normalization.symbols += 1;
      if (normalization.symbolSamples.length < 8) {
        normalization.symbolSamples.push(`${traits.symbol || "(missing)"}:${layeredMedia?.patternImageUrl ? "resolved" : "unresolved"}`);
      }
      const identity = String(ownedGift.owned_gift_id || gift.name || gift.gift_id || index);
      return {
        type: "gift",
        id: `telegram:${identity}:${gift.number || index + 1}`,
        name: collection,
        collection,
        collectionAddress: collection,
        tokenAddress: `telegram:${identity}:${gift.number || index + 1}`,
        mintIndex: Number(gift.number || index + 1),
        modelName: hasPriceTraits ? traits.model : "",
        backdropName: hasPriceTraits ? traits.backdrop : "",
        symbolName: traits.symbol || "",
        attributes,
        telegramImageFileId: imageFileId,
        image,
        previewUrl: image,
        iconUrl: image,
        // `image` is only the immediate thumbnail. The source can still be a
        // Telegram Lottie/video sticker and must keep its real media type.
        mediaType,
        animationUrl,
        layeredMedia,
        marketUrl: gift.name ? `https://t.me/nft/${encodeURIComponent(gift.name)}` : "",
        source: "telegram-mini-app",
        uniqueGift: isUnique,
        // Retain owned gifts even when Telegram omits a priceable trait. The
        // asset is real; only exact-combo price enrichment is unavailable.
        floorStatus: hasPriceTraits ? undefined : "unavailable",
        priceLoading: false,
      };
    }).filter(Boolean);
    console.info(`[telegram-miniapp] normalized gifts=${gifts.length}/${normalization.entries} unique=${normalization.unique} regular=${normalization.regular} missingMedia=${normalization.missingMedia} layered=${normalization.layered} backdrops=${normalization.backdrops} symbols=${normalization.symbols} symbolSamples=${normalization.symbolSamples.join(",")}`);

    // Match the TON-wallet import contract: resolve known exact-combo prices before
    // returning so the first Telegram render is not a collection of empty cards.
    // Telegram and TON-wallet imports must use the same verified pricing policy.
    // A Telegram account is a different ownership source, not a weaker market
    // data source.
    const rate = await tonUsdRate();
    const pricedGifts = await priceWalletGiftsFromD1(gifts, rate, "telegram-miniapp-import");
    const totalUsd = pricedGifts.reduce((sum, gift) => sum + Math.max(0, Number(gift.floorUsd || 0)), 0);
    const accountLabel = identity.profile.username ? `@${identity.profile.username}` : (identity.profile.firstName || "Telegram");
    return {
      // Keep the wallet-import shape available to every shared client consumer.
      account: {
        address: "",
        displayAddress: accountLabel,
        tonName: identity.profile.firstName || "Telegram account",
      },
      summary: {
        totalUsd,
        tonUsdRate: rate,
        tokenCount: 0,
        giftCount: pricedGifts.length,
        stickerCount: 0,
        nftCount: pricedGifts.length,
      },
      assets: {
        ton: null,
        jettons: [],
        collectibles: pricedGifts,
      },
      profile: identity.profile,
      gifts: pricedGifts,
      stickers: [],
      diagnostics: {
        giftsFound: normalization.entries,
        giftsReturned: pricedGifts.length,
        uniqueGifts: normalization.unique,
        regularGifts: normalization.regular,
        missingMedia: normalization.missingMedia,
      },
    };
  }

  async function telegramWebAppFile(ticket, payload = "", signature = "") {
    const now = Date.now();
    let entry = telegramWebAppMediaTickets.get(String(ticket || ""));
    if (!entry || entry.expiresAt <= now) {
      telegramWebAppMediaTickets.delete(String(ticket || ""));
      const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
      const expectedSignature = botToken && payload
        ? crypto.createHmac("sha256", botToken).update(payload).digest("base64url")
        : "";
      const provided = Buffer.from(String(signature || ""));
      const expected = Buffer.from(expectedSignature);
      if (!expected.length || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
        throw new Error("Telegram media link expired");
      }
      try {
        const parsed = JSON.parse(Buffer.from(String(payload), "base64url").toString("utf8"));
        if (!parsed?.fileId || Number(parsed.expiresAt || 0) <= now) throw new Error("expired");
        entry = { fileId: String(parsed.fileId), expiresAt: Number(parsed.expiresAt) };
      } catch {
        throw new Error("Telegram media link expired");
      }
    }
    const safeFileId = String(entry.fileId || "").trim();
    if (!safeFileId) throw new Error("Missing Telegram file id");
    const cached = telegramWebAppMediaCache.get(safeFileId);
    if (cached?.expiresAt > now) return cached.value;
    const file = await telegramBotApi("getFile", { file_id: safeFileId });
    const filePath = String(file?.file_path || "").replace(/^\/+/, "");
    if (!filePath) throw new Error("Telegram file is unavailable");
    const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
    if (!botToken) throw new Error("Telegram Mini App auth is not configured on this server");
    const response = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`);
    if (!response.ok) throw new Error(`Telegram file download failed (${response.status})`);
    let bytes = Buffer.from(await response.arrayBuffer());
    const fileExtension = path.extname(filePath).toLowerCase();
    let contentType = response.headers.get("content-type") || "";
    // Telegram stores animated stickers as gzipped TGS files. Browsers cannot
    // render TGS directly, but the uncompressed payload is standard Lottie JSON.
    if (fileExtension === ".tgs") {
      bytes = zlib.gunzipSync(bytes);
      contentType = "application/json; charset=utf-8";
    } else if (fileExtension === ".webm") {
      contentType = "video/webm";
    } else if (fileExtension === ".webp") {
      contentType = "image/webp";
    } else if (fileExtension === ".png") {
      contentType = "image/png";
    } else if (/\.jpe?g$/i.test(fileExtension)) {
      contentType = "image/jpeg";
    }
    const result = { bytes, contentType: contentType || "application/octet-stream" };
    if (telegramWebAppMediaCache.size >= 160) {
      const oldest = telegramWebAppMediaCache.keys().next().value;
      if (oldest) telegramWebAppMediaCache.delete(oldest);
    }
    telegramWebAppMediaCache.set(safeFileId, { value: result, expiresAt: now + 15 * 60 * 1000 });
    return result;
  }


  return { telegramMiniAppAssets, telegramWebAppFile, verifyTelegramWebAppInitData };
}

module.exports = { createTelegramMiniApp };
