# TonTrack — product design

Status: draft for approval · 5 Dec 2026
Scope: what the TonTrack Mini App is and does. Screen-by-screen design comes after this is approved.

## Intent and why

TonTrack is a Telegram Mini App for people who hold TON-ecosystem assets — tokens (GRAM and jettons), Telegram gifts, stickers, and the other TON NFTs the app already reads (usernames, numbers, domains).

The person it serves wants two things:
1. **To flex** — show off what they hold and what it's worth.
2. **To stay updated** — know what their holdings are doing without digging.

The product has to make that person come back on their own, be interactive, carry a revenue model, and spread: TonTrack cards should become something people post, and the values on them must be accurate and provably real. Nothing gets added that this doesn't require.

## Goals

- A portfolio view that is accurate, fast and good-looking enough to be proud of.
- A shareable flex card that is the main way TonTrack spreads.
- Cards that anyone can verify as real, for free.
- A daily reason to open the app (digest + moment alerts).
- Income from one Pro subscription.

## Non-goals

- No public profile pages or personal share links. Holdings details belong only to the owner.
- No social feed, followers or leaderboards.
- No trading, buying or selling inside TonTrack.
- No chat-first experience: TonTrack is the app (see "Bot" below for the one exception).
- No features added "because portfolio apps have them".

## Anti-goals (would be failure even if it works)

- Anyone's wallet or holdings exposed without them opting in.
- A card that can be faked, or a value shown as verified when it is an estimate.
- Free tier so thin that people have nothing worth flexing.
- Notifications that people mute in the first week.
- UI that looks templated or AI-made (see Design direction).

## The product

### 0. Wallets
- A user can add several wallets. The portfolio shows one combined total by default, with a per-wallet filter.
- Any address can be added to view. Only wallets the user has proven with a TON Connect signature can make cards, and only those count as "theirs" for privacy and inspect.

### 1. Portfolio (free)
Everything the user holds across tokens, gifts, stickers and other TON NFTs, with live value and 24h change. Total value is the most important thing on screen. Existing pricing rules stay: gift identity is collection/model/backdrop; estimates and unavailable prices are labeled as such, never presented as verified.

### 2. Flex cards (free, Pro styles extra)
- The user makes a card image of their collection and value, and posts it wherever they like. TonTrack does not post for them.
- The card carries TonTrack's look and name, not a personal link.
- Who made it: nothing by default. The owner can choose to add their Telegram name or .ton domain.
- A card can cover all proven wallets or just one. *(Claude's call)* The user can choose which sections or items go on it and can hide the total, but can never edit a number. The card states what it covers (e.g. "Gifts · 12 items"), so a partial card can't pass as a whole portfolio.
- *(Claude's call)* Estimated prices carry a visible "est." on the card. Items with no price show "—", are left out of the total, and the card says how many were excluded.
- A card is frozen at the moment it is made and shows its date, so an old card can't pass as current.
- Every card has a check code printed small. *(Claude's call)* About 8 characters from an alphabet without look-alike characters (e.g. `TT-7K4Q-M9XD`), random so codes can't be guessed or browsed, and never reused.

### 3. Card check (free, for anyone)
- Anyone enters a check code in TonTrack and sees the card exactly as it was made, plus "Real · made <date>". If the image they saw was edited, the difference is obvious.
- The check shows only what was on the card — never the wallet, the holdings list, or any route to the owner.
- The owner can delete a card; its code then shows "This card was removed" (not "fake").
- Checking is a front door: people who check a card land in TonTrack (a deep link opens the Mini App's check screen).
- *(Claude's call)* How it proves the card wasn't edited: when a card is made, the server stores the snapshot data and the rendered image under the code. The check shows that stored image, so an edited screenshot visibly won't match. "Real" means the snapshot is authentic, not that every price is a market quote. Lookups are rate-limited.
- *(Claude's call)* Cards stay valid until the owner deletes them. Removing a wallet asks "keep or remove its cards". Deleting the account removes all cards.

### 4. Privacy
- Off by default. Nobody can look at a user's collection unless the user turns that on.
- Even then, only Pro users can look (see Pro).
- A Pro user reaches someone's collection by typing their Telegram @username. It works only if that person opted in. The owner gets an anonymous "someone looked" alert.
- Note: wallet addresses are public on-chain anyway. Privacy here means TonTrack never links a Telegram identity to a wallet without consent.

### 5. Weekly recap card (free)
A recap of the user's week, made as a card they can post. *(Claude's call)* It gets a stored check code only when the user shares or saves it, to keep storage small.

### 6. Daily digest and moment alerts (free, more with Pro)
- **Daily digest:** one message a day at a time the user picks (default proposal: 9 PM local). On a flat day it shrinks to one short line.
- **Moment alerts:** sent when something real happens — a big move (proposal: ±10%), a new all-time high for the user's total, or someone checking one of the user's card codes.
- *(Claude's call)* Free users get the digest, total-value moment alerts, and alerts on up to 5 pinned items.
- *(Claude's call)* "Someone checked your card" alerts are anonymous and grouped (at most one per card every few hours). The all-time-high alert tracks price-driven value, so a deposit doesn't trigger it.
- *(Claude's call)* Bot message permission is asked for during onboarding, and the digest time zone comes from the device. Every message opens the app on the thing it's about. Each kind can be muted in one tap.

### 7. Pro (one subscription)
Paid monthly in Stars or GRAM; a cheaper yearly option is proposed. Pro includes:
- Inspecting collections whose owners opted in.
- Comparing with friends: *(Claude's call)* enter a friend's @username; both must have opted in.
- *(Claude's call)* Alerts on any item, with custom thresholds, with finer triggers (e.g. floor moves on a specific model/backdrop).
- History beyond the free 30-day window. *(Claude's call)*
- Premium card styles/frames, and a Pro badge on cards.

*(Claude's call)* Payments:
- Stars: monthly uses Telegram's native Star subscription (renews every 30 days). Yearly is a one-time purchase that grants 365 days.
- GRAM: each period is a TON Connect transfer straight to TonTrack's wallet, with a reminder before it expires. There's no automatic renewal.
- Trial: 7 days of Pro, no payment up front, one per Telegram account. Pro features switch off quietly when it ends.
- Exact prices are set later from costs.

## Bot (the one exception to "app only")
Telegram Mini Apps can't send notifications by themselves, so the TonTrack bot is used only to deliver the digest and alerts. Every bot message is a short line plus a button into the app. Nothing else happens in chat. *(Claude's call — strike it if you want no bot messages at all, which means no digest or alerts.)*

## Approaches considered

- **A. App at the centre, bot as delivery only — chosen.** Everything lives in the Mini App; builds on what exists (Mini App, Railway API, Cloudflare edge, D1 registry). Most screens to design, but the most premium and complete.
- **B. Bot at the centre.** Fastest habit, least UI, but flex inside chat bubbles can't feel premium. Rejected: works against the flex goal.
- **C. Cards first, grow later (launch order).** Ship faster, no revenue at launch. Not chosen: the user wants the app as a whole.

## Design direction (decided earlier, carried into screens)
- Blank canvas: the current structure and buttons are not kept just because they exist.
- Minimal, clean, smooth, comforting. No subtitles; important things big.
- ~90% mono with one theme colour: coral `#F08A5D`.
- ASCII / LED dot-matrix language from the existing workspace may be used where it means something in the app, never as decoration.
- Assets shown with their own logos/art, with shadow and depth.
- Must not read as coded or AI-made.

## Constraints
- Data comes from the current pipeline (Thermos floors, Telegram's own gift market, Portals, GeckoTerminal, TonAPI, stickers.tools, etc.). Free-plan limits apply (Cloudflare D1 reads/writes per day; Railway).
- Payments in Stars/GRAM go through Telegram/TON; TonTrack never holds user funds.
- Accuracy first: no new value estimates are invented for the UI.

## Left to the builder / later
- Screen list, navigation and layout (next step, screen by screen, home first).
- Card visual design, check-code format and storage.
- Prices.
- How "big move" and "flat day" thresholds are tuned.
