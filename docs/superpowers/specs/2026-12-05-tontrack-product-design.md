# TonTrack — product design

Status: draft for approval · 5 Dec 2026
Scope: what the TonTrack Mini App is and does, and the Wrapped 2026 launch. Screen-by-screen design comes after this is approved.

## Intent and why

TonTrack is a Telegram Mini App for people who hold Telegram and TON assets: Telegram gifts, collectible usernames, +888 numbers, GRAM and jettons, and NFT stickers.

The person it serves wants two things:
1. **To flex** — show off what they hold and what it's worth.
2. **To stay updated** — know what their holdings are doing without digging.

The product has to make that person come back on their own, be interactive, carry a revenue model, and spread: TonTrack cards should become something people post, and the values on them must be accurate and provably real. Nothing gets added that this doesn't require.

**Who actually shows up:** most people will not connect a wallet at first, and many don't have a public wallet they trade from. **The Telegram account is the primary source.** A wallet is an optional extra that unlocks more.

## Launch plan

1. **December 2026 — TonTrack Wrapped 2026.** A Spotify-Wrapped-level year recap that works from the Telegram account alone. It is the marketing launch: it builds the audience before the year ends.
2. **New year — the full app** (everything in "The product" below). Wrapped users land in it.

## Goals

- Wrapped 2026 that people genuinely want to post, live before 31 Dec.
- A portfolio view that is accurate, fast and good-looking enough to be proud of.
- A shareable flex card that is the main way TonTrack spreads, verifiable by anyone for free.
- A daily reason to open the app (digest + moment alerts).
- Income from one Pro subscription.

## Non-goals

- No public profile pages or personal share links. Holdings details belong only to the owner.
- No social feed, followers or leaderboards.
- No trading, buying or selling inside TonTrack.
- No chat-first experience: TonTrack is the app (see "Bot" below for the one exception).
- No features added "because portfolio apps have them".

## Anti-goals (would be failure even if it works)

- **Any estimated number, anywhere.** Every value shown is a real fact from Telegram, the chain or a live market. No "est.", no guessed values, no "—" placeholders standing in for missing prices.
- Showing half data (e.g. a profit figure that covers only some items).
- Anyone's wallet or holdings exposed without them opting in.
- A card that can be faked.
- Free tier so thin that people have nothing worth flexing.
- Notifications that people mute in the first week.
- UI that looks templated or AI-made (see Design direction).

## Where the data comes from

**From the Telegram account (no wallet needed)** — the primary source:
- The TonTrack bot's `getUserGifts`: every gift shown on the user's profile, with send date and sender (when not hidden).
- The bot's `getChat`: Telegram buyer rating level (`rating`), Premium status, birthday (if public), profile song, and the user's native Telegram wallet card (`ton_wallet_card`: address, balance, NFTs on the card) if they display it.
- Telegram's own data per gift (MTProto, cached per gift): Telegram's value incl. USD, first sale price and date, last sale, floor, edition number of total issued, trait rarity.
- Fragment purchase price and date for collectible usernames and numbers (`fragment.getCollectibleInfo`).

**From a wallet (optional)** — a public Telegram wallet card, or a wallet the user connects: on-chain history, GRAM, jettons, staking, stickers, gifts held on-chain.

**What we can't see, and so never show:** gifts the user hid from their profile, gifts they sent to others, Stars balance or spending, and the account's join date (Telegram only shows it to chat partners, not to bots).

## Valuation rules (no estimates)

- **Gifts:** Telegram's own value for that gift and real floor prices (collection + model + backdrop). Telegram's value is the fallback when a floor is thin, so every gift has a real number. *(This replaces the old thin-listing estimation model in AGENTS.md — that rule must be updated when building.)*
- **+888 numbers:** the live floor for that exact type (digit count / pattern) — the real cheapest listing.
- **Usernames:** no estimated value. Each shows exact facts: its live listing price if listed, otherwise "Bought for X GRAM · date" from Fragment. **Usernames are not counted in the portfolio total;** they sit beside it. The total includes only items with a live price.
- **Tokens:** live market prices (existing pipeline).
- *(Usernames and numbers are currently excluded in code and AGENTS.md; bringing them back is part of this design.)*

## TonTrack Wrapped 2026

Full-screen story slides, each with the asset's own 3D art. Which slides a user sees depends on what they have, and the parts **mix**: someone with gifts and a public wallet gets both sets.

**Collector slides** (has gifts or usernames on the profile):
1. **Your first 2026 keeper** — the earliest gift from 2026 still in the collection, with its exact date and sender (if not hidden).
2. **Your collection's value** — today's value, and "worth N× what these first sold for" (first sale price is known for every gift).
3. **Your rarest piece** — trading-card style: rarest trait and edition ("#2201 of 3,000 · backdrop held by 0.3%").
4. **Biggest glow-up** — the collection that rose most this year (real floor history).
5. **Gifts that came your way** — count in 2026, top sender, busiest month.
6. **Your collector type** — Rarity Hunter / Loyalist / Upgrader / Show-off / Name Holder, from what they actually hold and did.
7. **Your username** — "Bought on 3 Mar for 500 GRAM", if they own one.

**Telegram basics** (everyone who has them): Premium badge, Telegram buyer level, birthday gifts, profile song.

**Wallet year** (public wallet card or connected wallet): transactions made, busiest day, first move of 2026, GRAM start-of-year vs now, staking rewards earned, best and worst token, favourite app.

**Newcomer slides** (no gifts, usernames or wallet):
- Telegram's economy in 2026 (gift market size, record username sale, top-rising collection, GRAM's year).
- "What if…" — pick a gift, see what buying it in January would be worth today (real prices).
- Collector-type quiz — tap 3 gifts you love → your type and your "dream collection" at today's real prices.

**Interactive, for everyone:**
- Guess first — guess your year's change before the reveal.
- Call 2027 — predict GRAM's price at end of 2027; revealed in next year's Wrapped.

**The final card (everyone):** summary card with a check code, one tap to post to Telegram Stories, and an optional "unlock more slides" wallet connect. At app launch it hands off into "Start your 2027" (alerts on your items or dream gifts).

## The product (full app, new year)

### 0. Accounts and wallets
- The Telegram account is the base: its gifts, usernames and wallet card are the user's by definition.
- A user can add several wallets. One combined total by default, with a per-wallet filter.
- Any address can be added to view. Only wallets proven with a TON Connect signature (or the user's own Telegram wallet card) count as "theirs" for cards, privacy and inspect.

### 1. Portfolio (free)
Gifts, usernames, numbers, tokens, staking and stickers, with live value and 24h change. Total value is the most important thing on screen. Valuation rules above apply.

### 2. Flex cards (free, Pro styles extra)
- The user makes a card image and posts it wherever they like, including one tap to Telegram Stories. TonTrack does not post for them.
- TonTrack's look and name, no personal link. Who made it: nothing by default; the owner can add their Telegram name or .ton domain.
- *(Claude's call)* The user picks which sections or items go on it and can hide the total, but can never edit a number. The card states what it covers (e.g. "Gifts · 12 items").
- Frozen at the moment it is made and dated.
- A check code printed small. *(Claude's call)* About 8 characters, random, no look-alike characters (e.g. `TT-7K4Q-M9XD`), never reused.

### 3. Card check (free, for anyone)
- Enter a code in TonTrack → see the card exactly as made + "Real · made <date>". Shows only what was on the card.
- Owner can delete a card → "This card was removed".
- A deep link opens the Mini App's check screen; checking is a front door into TonTrack.
- *(Claude's call)* The server stores the snapshot data and rendered image under the code; the check shows that stored image, so an edited screenshot won't match. Lookups are rate-limited. Cards stay valid until deleted; deleting the account removes all cards.

### 4. Privacy
- Off by default. Nobody can look at a user's collection unless they opt in, and then only Pro users can look.
- A Pro user reaches someone's collection by @username; it works only if that person opted in, and they get an anonymous "someone looked" alert.
- TonTrack never links a Telegram identity to a wallet without consent.

### 5. Weekly recap card (free)
A recap of the week as a postable card. *(Claude's call)* Stored with a check code only when shared or saved.

### 6. Daily digest and moment alerts (free, more with Pro)
- **Daily digest** at a time the user picks (default 9 PM local); one short line on flat days.
- **Moment alerts:** a big move (±10%), a new all-time high of the total (price-driven, deposits don't count), someone checking one of your card codes (anonymous, grouped).
- *(Claude's call)* Free: digest, total-value alerts, alerts on up to 5 pinned items. Every message opens the app on the thing it's about; one-tap mute.

### 7. Staking
Staked GRAM and rewards earned (credited every ~18 hours), in the portfolio and the digest.

### 8. Prediction market positions (when Telemarket launches)
Track the user's positions on TON's prediction market. No launch date yet.

### 9. Pro (one subscription)
Monthly in Stars or GRAM; cheaper yearly option. Includes:
- Inspecting opted-in collections; comparing with friends by @username (both opted in).
- *(Claude's call)* Alerts on any item with custom thresholds.
- *(Claude's call)* History beyond the free 30-day window.
- **Profit and loss** — gain since you got each item, using the real price on the day you got it. Shown only when complete for every item in view.
- Premium card styles/frames and a Pro badge on cards.

*(Claude's call)* Payments: Stars monthly via Telegram Star subscription; yearly as a one-time 365-day purchase; GRAM per period via TON Connect transfer with a reminder. 7-day trial, once per account. Prices set later.

## Bot (the one exception to "app only")
Mini Apps can't notify on their own, so the TonTrack bot delivers the digest and alerts (short line + button into the app) and supplies the Telegram-account data above. Nothing else happens in chat.

## Approaches considered
- **A. App at the centre, bot for delivery and data — chosen.** Builds on what exists (Mini App, Railway API, Cloudflare edge, D1 registry).
- **B. Bot at the centre.** Rejected: flex inside chat bubbles can't feel premium.
- **C. Cards-first phased launch.** Not chosen as such; replaced by the Wrapped-first launch above.

## Design direction (decided earlier, carried into screens)
- Blank canvas: the current structure and buttons are not kept just because they exist.
- Minimal, clean, smooth, comforting. No subtitles; important things big.
- ~90% mono with one theme colour: coral `#F08A5D`.
- ASCII / LED dot-matrix language only where it means something in the app.
- Assets shown with their own logos/art, with shadow and depth.
- Wrapped: Spotify-Wrapped-level story experience.
- Must not read as coded or AI-made.

## Wrapped must handle a crowd

**Requirement:** each person's Wrapped is generated live the moment they open it — no waiting line. 100 people opening at the same moment are all generated in parallel, and the Telegram-based part is ready in about 1–2 seconds for each of them. Proven by a load test with 100 simultaneous simulated users before launch.

How *(Claude's call, builder may refine)*:
- **Shared data preloaded in server memory** before launch and kept fresh: gift catalog and base prices, floors for every collection/model/backdrop, Telegram's economy stats, Newcomer slide data. Generating one person's Wrapped then needs no outside calls for any of this — it's computation.
- **Per-person data is only 2–3 Telegram bot calls** (profile via `getChat`, gifts via `getUserGifts`), run concurrently for all users — no shared serial queue.
- **Wallet slides** (optional) fetch from several blockchain providers in parallel with API keys, never through a single serial line; they come last in the story so they are ready by the time the person reaches them.
- **Result is saved after generation** so reopening and card checks are instant and don't repeat the work.
- **Cards are drawn on the user's phone**, not the server.
- **Build note:** today's server sends all TonAPI calls through one global serial queue (4.2 s apart without a key). That must be replaced with concurrent requests under a per-provider rate budget.
- Within free-plan limits: D1 usage per user is budgeted; static art is served from the Cloudflare edge cache.

## Constraints and risks
- Free-plan limits (Cloudflare D1 reads/writes per day; Railway). Wrapped traffic spikes need caching per user and per gift.
- Telegram rate limits: Bot API is the main path; MTProto calls are cached per gift.
- Payments go through Telegram/TON; TonTrack never holds user funds.
- **To verify first:** `getUserGifts` works for any user who opens the Mini App; which value fields the Bot API gift object carries vs. needing the MTProto value call; how readable `ton_wallet_card` is.

## Left to the builder / later
- Screen list, navigation and layout (next step, screen by screen — Wrapped first, then home).
- Card and Wrapped visual design.
- Collector-type rules, prices, alert thresholds.
