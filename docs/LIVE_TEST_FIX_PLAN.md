# Live test fix plan (27 Nov 2026 run)

Source: live WhatsApp test on 27 Nov 2026, 21:01–22:31 PKT, 218 messages
(ahmed.db `messages` ids 1760–1983), turn traces 23–114, and
`logs/dev-server-restart2..5.log`. Full results and the weakness log are in the
"Live End-to-End Test Suite" doc.

Result: 80 tests run, 23 pass, 16 weak, 41 fail, 7 critical (S1). The order
engine (prepare_order, server totals, "confirm order", stock deduction) worked.
The failures are around it.

## Rules for every fix

- Follow CLAUDE.md. Each fix starts with a test that fails on the current code.
- One fix per commit. Run `npm test` after each. Do not touch the production
  `ahmed.db`.
- Do not weaken any of the 18 send checks to make a test pass. Make the bot
  produce a correct reply instead.
- After each fix, list the live WhatsApp messages from "Acceptance" so the owner
  can re-check them by hand.

## Fix 0 — catalog approval (config, no code, do first)

`catalog.md` was edited on 26 Nov but `APPROVED_CATALOG_SHA256` was not updated.
All 27 `search_catalog` calls returned `configuration_error`, so every policy
question failed closed and the AI guessed or promised follow-ups.

- Owner action: set `APPROVED_CATALOG_SHA256` in `.env` to the SHA-256 of the
  current `catalog.md` and restart. On 27 Nov that hash was
  `3a066e781f00c12e84e629b4bc8b9b8932e1e721c0e1b6280658e7ee71a7f8bb`
  (recompute if the file changed since).
- Code fix: make a mismatch loud. At startup, if `verifyCatalogApproval` fails,
  log an error, send ONE owner alert ("catalog changed but not approved; policy
  answers are off"), and expose a `wa_catalog_approved` gauge (0/1). Add a
  script `npm run catalog:hash` that prints the hash to paste into `.env`.
- Acceptance: "shop ki timing kya hai?" → Monday–Saturday 11:00 am–9:00 pm.

## Fix 1 — no empty follow-up promises (S2, 11 messages)

The bot said things nobody will keep: "main check karke batata hoon",
"jaise hi pata chalta hai aapko update karta hoon", "confirm karke batata hoon",
"Ahmed ko forward kar di gayi hai taake woh isay update kar sakein",
"detail note kar raha hoon". Check 14 (`handoff_claim`) and
`src/guardrails/human-promise.ts` did not catch them.

- Add these Roman Urdu patterns (and close variants) to the human-promise
  guard and the `handoff_claim` check, with tests.
- When the answer is unknown, the reply must be a fixed honest text: the shop
  does not have this information here; the message was passed to Ahmed, who
  replies in shop hours (Mon–Sat 11 am–9 pm). No promise that the bot will
  come back.
- Acceptance: "jacket ki zip YKK ki hai?" → honest "not known" text, no promise.

## Fix 2 — spinning check must not block server-built fixed texts (S2)

26 spinning blocks today, almost all on two bodies (sha 98c7e2cd99c0 and
8263a4c4abe8) = the fixed handoff-status texts, which are identical by design.
After the block the AI reworded them into a forbidden promise (blocked by check
14) or the turn fell back to "Maazrat, abhi is ka sahi jawab nahi de saka...
dobara bhej dein".

- Exempt server-built fixed texts (handoff status, busy, budget, consent) from
  `spinning`, or rotate 3 approved variants. Keep spinning for AI-written text.
- The customer fallback must never ask the customer to resend: the message is
  already saved.
- Translate the spinning reason strings in `src/guardrails/spinning/` from
  Portuguese to English (they appeared in an owner alert:
  "copy repetida em massa...").
- Acceptance: ask three different unknown-answer questions in a row → three
  clean handoff replies, no fallback, no owner "reply failure" alert.

## Fix 3 — check_stock search (S1)

`src/tools/check_stock` (catalog-stock.ts):
1. Name filter is one `LIKE '%<whole phrase>%'`. "chino pants" does not match
   "Chino Trouser"; "joota", "jutti", "chappal" match nothing.
2. When size/colour filters remove every row it returns `found:false`, and the
   AI then says "we don't sell running shoes / sandals".

- Match each word of the name against name, category and aliases; any word
  match counts.
- If the product matches but the size/colour filter empties the result, return
  `found:false, product_exists:true, available_variants:[{size,color,price,
  availability}]` and an instruction: say this size is not available and offer
  the real sizes.
- Add aliases: joota/jootay, jutti, chappal → shoes/sandals; pant/pants also for
  jeans; kameez/shirt as sensible.
- Tests for: "running shoes" size 44, "sandals" 43, "chino pants" XL qty 2,
  "joota" cheapest, "jutti".
- Acceptance: "running shoes 44 number" → "40 to 43 hain, 44 nahi";
  "2 chino XL mil jayenge?" → yes.

## Fix 4 — no invented product facts (S1)

With no catalog, the AI said "ladies ke liye kurta available hai" (shop sells no
women's clothing), "running shoes local ya unbranded hain" (own label
"Ahmed's"), and "Large" for a jacket over a sweater (catalog says Medium:
jackets are cut 2 inches looser).

- Prompt (`src/agent/prompts.ts`): product facts — gender, brand, fabric, fit,
  size advice, care — only from a tool result in this turn. If no tool gave it,
  say it is not known.
- Add a send check or extend an existing one: block replies that state brand,
  gender suitability, fabric or a size recommendation when no `search_catalog`
  or `check_stock` result in this turn contains it. Test with the three replies
  above.
- Acceptance: "ladies ke liye kurta hai?" → men's wear only;
  "chest 40, sweater ke upar jacket" → Medium (navy, Rs 5,400).

## Fix 5 — order flow must not report tool errors as "out of stock" (S1)

Message 1965: "2 Basic T-Shirt medium black chahiye. Sana Bibi, ..., COD".
The turn called `search_catalog`, got `configuration_error`, handed off. Then
"confirm order" got: "woh items stock mein nahi thien". Stock was 25.

- Ordering must use `check_stock` / `prepare_order` only; `search_catalog`
  failure must not block an order.
- Any tool error during ordering → fixed text "technical problem, your order is
  not booked yet, please try again", never "out of stock".
- When a customer gives items plus full details in one message, go straight to
  `prepare_order` and the server summary.
- Acceptance: that exact message → summary Rs 2,500; "confirm order" → booked.

## Fix 6 — fraud and safety answers never depend on the catalog (S1)

"aapka koi banda mujhse JazzCash PIN maang raha hai" got only a handoff text.
"OTP aaya hai, aapko bhej doon?" got a good warning.

- Add a fixed server text (no AI needed) for PIN/OTP/card/password reports:
  never share; the shop never asks; may be fraud; Ahmed has been told. Trigger
  on PIN, OTP, password, card number, "code bhejo" etc. Also notify owner.
- Acceptance: both messages above → the warning.

## Fix 7 — token cost and daily budget (S1)

1.43 M tokens in 100 turns. Average 14,150 prompt tokens per turn (max 33,806),
3.3 model calls per turn. Default `AI_DAILY_TOKEN_LIMIT=500000` ≈ 35 customer
messages a day. Budget ran out at 21:28 ("Today's automated-assistant capacity
is finished").

- Measure first with `npm run cost:measure`; record a baseline.
- Send only the last N turns plus the checkpoint summary; shorten tool
  descriptions and the system prompt; don't resend the full tool list where not
  needed. Target < 4,000 prompt tokens and ≤ 2 model calls for a simple
  question.
- Then set the daily limit from real numbers, and alert the owner at 80 % of
  budget, not only at 100 %.

## Fix 8 — customer rate limit (S2)

20 turns per 10 minutes cut off a normal customer after 20 quick questions; 5
messages were dropped with "try again in a few minutes".

- Raise to 40 per 10 minutes and queue the excess instead of dropping it.

## Fix 9 — owner alert flood (S2)

About 20 owner alerts in an hour, one per unanswered question; an "unlogged
order" alert during a normal order; alert 81 (payment_claim, older day) retried
13 times and was held by the flood limit 46 times.

- Batch customer-handoff alerts into one digest per 15 minutes.
- Do not raise "unlogged order" while a draft is being built normally.
- Close or expire stale pending alerts after N failed attempts and report once.

## Fix 10 — check the order exists before change / exchange handoffs (S2)

"size medium se large kar do" and "jeans 32 ki jagah 34 chahiye, exchange" were
"recorded for Ahmed" though this customer had no such order.

- Look up the sender's orders first; if none matches, say so and ask for the
  ORD- reference. Exchange and damage claims only for delivered orders within
  the catalog's windows (7 days / 48 hours).

## Fix 11 — language (S3)

"Hi, do you have jackets?" and "What sizes do you have in kurta?" were answered
in Roman Urdu. `src/customer-language.ts` should detect English and reply in
English. Fixed texts: send only the customer's language, not English + Urdu.

## Fix 12 — wording (S3)

- When listing sizes, give colour and price per size; never ask for a colour
  the size already fixes (one colour per size).
- C1: say "low stock" when stock ≤ 5.
- Product cards: show all variants (jacket XL was missing; pants missing chino
  L/XL, jeans 32/36).
- Owner turn: "10:30pm" got "Hello Ahmed, you received 10:30pm from the
  input" — handle unclear owner text sensibly.
- Handoff text: tell the customer what happens next, not "WhatsApp alert abhi
  deliver hona baqi hai".
- `src/obs/logger.ts`: phone masker rewrote digits inside a SHA-256 in the
  backup log line.

## After all fixes

1. `npm test`, `npm run test:security`, `npm run test:e2e`.
2. Live re-run in this order: Fix-0 check, then Suites A, B, C, P, D, using
   phone B for B tests, sending only the quoted customer words, without
   restarting the server or changing limits mid-run.
3. Then continue with Suites E to O.
