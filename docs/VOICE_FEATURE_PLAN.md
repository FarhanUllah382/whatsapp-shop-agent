# Voice Notes Feature — Build Plan for Claude Code

> **How to use this file.** Open Claude Code in the project folder and paste:
>
> ```
> Read CLAUDE.md (especially §11) and docs/VOICE_FEATURE_PLAN.md.
> Build ONLY Phase <N> exactly as written, test-first, then stop and give me
> the phase report and the live test steps. Do not start the next phase.
> ```
>
> Replace `<N>` with 0, then 1, 2, 3, 4, 5 — one phase per session, with a
> live WhatsApp test by the owner between phases.

Written 2026-11-27. Design decided in chat: a **cascade** (speech-to-text ->
existing text turn -> text-to-speech), built in our own code around existing
speech APIs. No model training, no speech-to-speech model.

---

## 0. Hard rules (apply to every phase)

1. Read `CLAUDE.md` first; every rule in §3, §4 and §11 applies.
2. Never open, copy, migrate or write `ahmed.db`. Tests use the isolated
   runner (`npm test`), which fingerprints it.
3. Never print or commit `.env` values, API keys, phone numbers, real
   customer messages, or real voice recordings. Never commit audio files of
   real people. Test audio = tiny synthetic byte buffers or generated tones.
4. Do not touch Docker containers, the WAHA session or its volume, and do not
   send real WhatsApp messages. Do not `git push`.
5. **Test-first:** for every behaviour, first write a test that fails on the
   current code, show it failing, then implement and show it passing.
   Register new test files in `scripts/test-manifest.ts`.
6. All Gemini calls go through `callModel` in `src/llm.ts` (extend it to
   accept an audio part; do not call Gemini anywhere else).
7. **No new runtime dependencies.** Use Node 24's built-in `fetch`,
   `FormData`, `Blob`, `crypto`. No ffmpeg in Phases 0–3 (Azure returns
   OGG/Opus directly).
8. Schema changes: additive only (`CREATE TABLE/INDEX IF NOT EXISTS`, new
   nullable columns), in `db/schema.sql` / `src/db.ts`. The owner runs
   `npm run backup` + `backup:verify` before the first live start.
9. Everything is off by default (`VOICE_ENABLED=false`). Missing keys disable
   only that provider. Add every new variable to `.env.example` with a safe
   default and a one-line explanation.
10. Before finishing a phase: `npm run typecheck`, `npm test`,
    `npm run test:security`, `npm run test:e2e` all green. Commit with a
    clear message. Then write the **phase report** (section 9).

## 1. What exists today (verify before coding)

- Channel: `src/channel/types.ts` (`ChannelAdapter`) with one adapter,
  `src/channel/waha.ts` (WAHA, unofficial, test only). No media download, no
  voice sending. No official WhatsApp Cloud API adapter yet.
- Customer turn: `src/agent/customer-turn.ts` (OPEN -> LOOP -> CLOSE); every
  reply goes through `send_message` in `src/agent/send-guards.ts` (18 checks)
  and `send_ledger` (one visible reply per inbound event).
- Language: `src/customer-language.ts` detects English / Roman Urdu / unsure.
- Observability: `src/obs/trace.ts`, `src/obs/metrics.ts`, Grafana dashboard
  in `observability/`.
- **Unknown, check first:** what the webhook / job code currently does with a
  WhatsApp message that has no text (voice note, image). Report it in the
  Phase 0 report.

## 2. Configuration (add to `.env.example`)

| Variable                                   | Default                                                            | Meaning                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `VOICE_ENABLED`                            | `false`                                                            | Master switch for voice handling                                          |
| `VOICE_MAX_SECONDS`                        | `60`                                                               | Longer voice notes get a polite "please send shorter" reply               |
| `VOICE_STT_PROVIDER`                       | `gemini`                                                           | `gemini` (primary) or `groq`                                              |
| `VOICE_STT_FALLBACK`                       | `groq`                                                             | Used when the primary fails; `none` to disable                            |
| `GEMINI_STT_MODEL`                         | `gemini-3.1-flash-lite`                                            | Model used for transcription (audio input)                                |
| `GROQ_API_KEY`                             | empty                                                              | Optional; enables Groq Whisper (`whisper-large-v3-turbo`)                 |
| `VOICE_TTS_PROVIDER`                       | `azure`                                                            | `azure` or `none` (text-only replies)                                     |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` | empty                                                              | Azure Speech resource (free F0 tier for testing)                          |
| `VOICE_REPLY_MODE`                         | `mirror`                                                           | `mirror`: voice in -> voice out, text in -> text out. `text`: always text |
| `VOICE_TTS_VOICES`                         | `ps=ps-AF-GulNawazNeural,ur=ur-PK-UzmaNeural,en=en-US-JennyNeural` | Language -> Azure voice                                                   |
| `VOICE_TTS_MAX_CHARS`                      | `600`                                                              | Longer replies are sent as text only                                      |
| `VOICE_DAILY_AUDIO_SECONDS_BUDGET`         | `3600`                                                             | Daily cap on transcribed audio; over it, ask to type                      |
| `VOICE_DAILY_TTS_CHARS_BUDGET`             | `100000`                                                           | Daily cap on spoken characters; over it, reply in text                    |

## 3. Phase 0 — Channel can receive and send voice (no AI yet)

**Goal:** the server recognises voice notes, can download their audio and can
send a voice note back; while voice is off, a voice note gets a polite text
reply instead of silence.

Build:

1. Extend the inbound message type with optional media:
   `media?: { kind: 'voice' | 'audio'; mimeType: string; durationSeconds?: number; ref: string }`.
2. Add to `ChannelAdapter`: `downloadMedia(ref): Promise<{ bytes: Uint8Array; mimeType: string }>`
   and `sendVoice(to, oggOpusBytes): Promise<SendResult>` (same result and
   error classification as text sends: `channel_unavailable`, `uncertain`, …).
3. WAHA implementation: check, read-only, what the installed WAHA version and
   engine support for downloading incoming media and sending voice (its API
   docs / OpenAPI at `WAHA_BASE_URL`, using GET only). If a capability is not
   supported, the method returns a typed `unsupported` error — do not fake it.
4. Webhook/job: a voice note is stored as an inbound event like text (body =
   empty, media metadata kept, no audio bytes stored).
5. While `VOICE_ENABLED=false` (or the channel cannot download media): reply
   once with a fixed text in the customer's language, e.g. Roman Urdu
   "Voice note abhi samajh nahi aata, meharbani karke likh kar bhej dein."
   This fixed text goes through the normal send path and checks.

Tests (fail first): voice payload parsed into `media`; no audio bytes in any
table; voice note with voice disabled -> exactly one polite text reply;
`downloadMedia` / `sendVoice` unsupported -> typed error, no crash; image
message behaviour unchanged.

**Live test (owner):** send a voice note -> get the polite "please type"
reply within seconds; send text -> normal reply.

## 4. Phase 1 — Voice in, text out

**Goal:** a voice note is transcribed and answered in text by the normal bot.

Build:

1. `src/voice/transcribe.ts`:
   - Gemini path via `callModel` with an inline audio part (base64,
     `audio/ogg`). Prompt asks for strict JSON:
     `{"transcript": "...", "language": "ps|ur|en|other", "clear": true|false}`.
     Transcript in the speaker's own language and script; no translation; no
     answering the question.
   - Groq fallback: `POST https://api.groq.com/openai/v1/audio/transcriptions`
     (multipart, `model=whisper-large-v3-turbo`), mapped to the same shape
     (`clear` = transcript non-empty and not just noise).
   - Timeouts (15 s), one retry on the fallback only, typed errors.
2. Limits: over `VOICE_MAX_SECONDS` or over the daily audio budget -> fixed
   polite text reply, no transcription.
3. Storage: transcript stored as the inbound message body (like typed text).
   New additive table `voice_inputs` (id, message_id, customer_id,
   duration_ms, provider, detected_language, clear, transcript_chars,
   created_at) — no audio, no transcript copy.
4. Turn: the transcript becomes the inbound text. Add one short prompt line:
   the message was a voice note transcribed automatically; if a product,
   size or quantity seems mis-heard, ask before preparing an order.
5. `clear: false` -> fixed "please repeat or type" text in the customer's
   language; **no tool that writes data runs**.
6. Owner voice notes: transcribe for questions only; the exact owner
   commands (`APPROVE/REJECT/REVERSE CLAIM`, `SHIP/DELIVER ORDER`, `CONFIRM …`)
   are **never** executed from a transcript — reply that they must be typed.
7. Count audio tokens in the AI budget; add trace events (provider,
   duration, latency, clear flag — never the transcript).

Tests (fail first, stubbed fetch for Gemini and Groq): voice question ->
transcript -> normal text reply; unclear -> repeat text and zero business
writes; too long -> limit text, no AI call; Gemini fails -> Groq used; both
fail -> "please type" text; transcript "haan" does not confirm a pending
order; owner voice "APPROVE CLAIM 3 REF X" is not executed; no audio bytes
or transcripts in trace tables; budget exceeded -> no transcription.

**Live test (owner):** voice notes in Roman Urdu/Urdu, English and Pashto:
stock question, price question, start an order, a noisy/unclear note, a
75-second note. Read each transcript in the trace/dashboard.

## 5. Phase 2 — Voice out (mirror mode)

**Goal:** when the customer spoke, the checked reply comes back as a WhatsApp
voice note.

Build:

1. `src/voice/speak.ts` — Azure Speech REST text-to-speech:
   `POST https://<region>.tts.speech.microsoft.com/cognitiveservices/v1`,
   headers `Ocp-Apim-Subscription-Key`, `Content-Type: application/ssml+xml`,
   `X-Microsoft-OutputFormat: ogg-24khz-16bit-mono-opus`. **Escape all text
   for XML** before putting it into SSML (a customer-influenced reply must not
   be able to inject SSML tags).
2. Hook point: inside the customer send path, **after** all 18 checks pass
   and the body is final: if the inbound was voice and
   `VOICE_REPLY_MODE=mirror`, synthesize and call `sendVoice`; otherwise send
   text as today. One `send_ledger` row per inbound event as today (record
   that it was voice; the stored body is the checked text).
3. If speech generation fails, is over `VOICE_TTS_MAX_CHARS`, or is over the
   daily character budget -> send the same checked text instead.
4. Phrase cache for **fixed server texts only** (fallback, please-repeat,
   handoff status, payment-pending): generated audio stored under a
   gitignored folder keyed by hash(text + voice); a cache hit makes no TTS
   call. Never cache AI-written replies (they may contain personal data).
5. Metrics and trace: characters spoken, TTS latency, voice-send result.

Tests (fail first, stubbed fetch): voice in -> exactly one voice send whose
text passed the checks; a vetoed body is never spoken; TTS error -> text
sent, still one reply; text in -> text out; SSML injection attempt
(`<speak>`, `</voice>`, `&`) is escaped; cache hit -> no TTS request; reply
over the char limit -> text.

**Live test (owner):** voice question -> voice answer (microphone icon) in
the right voice; text question -> text answer; turn TTS key off -> text
fallback.

## 6. Phase 3 — Languages and scripts (Pashto, Urdu, English, international)

**Goal:** the spoken reply uses the right voice and a script that voice can
pronounce, and every safety check still works in those scripts.

Build:

1. Language from Phase 1 (`ps`, `ur`, `en`, other) picks the voice from
   `VOICE_TTS_VOICES`; unknown language -> text reply.
2. For voice replies, instruct the model to write the reply in the script of
   the voice language (Urdu script for `ur-PK`, Pashto script for `ps-AF`,
   English for `en-*`) — Roman Urdu read by an Urdu voice sounds wrong.
3. **Extend the checks to these scripts** (test-first, each one):
   `holding_message`, `reply_script`, `handoff_claim`, human-promise guard,
   discount wording, `inventory_disclosure` (Urdu/Pashto/Eastern-Arabic
   digits must be treated as numbers), `normalizeOutgoingBody`.
4. Fixed server texts (fallback, please-repeat, handoff status, payment
   pending, refund status) in Urdu script and Pashto script; keep the
   handoff/sensitive-wording exemptions in sync.
5. After the owner approves, update `catalog.md` section "Language and Voice
   Messages" (and the owner updates `APPROVED_CATALOG_SHA256`).

Tests: language -> voice mapping; Urdu-script and Pashto-script versions of
the existing guard tests (exact stock count in Urdu digits is blocked, a
Pashto promise phrase is blocked, etc.); fixed texts in each script pass the
checks.

**Live test (owner):** KPK speakers (Peshawar, Mardan, Swat) send voice notes
in Pashto; Urdu speakers in Urdu; one English speaker. Rate each answer:
understood correctly? voice natural? Target 9 of 10 understood.

## 7. Phase 4 — Cost, limits and dashboard

Build: metrics `wa_voice_inputs_total{provider,clear}`,
`wa_voice_audio_seconds_total`, `wa_voice_stt_duration_seconds`,
`wa_voice_tts_chars_total`, `wa_voice_tts_duration_seconds`,
`wa_voice_replies_total{mode}`, `wa_voice_fallback_to_text_total{reason}`;
a "Voice" row on the Grafana dashboard; alerts for unclear rate > 30 % over
1 hour and budget > 80 %. Update `docs/OBSERVABILITY.md`.

Tests: metrics exposed with low-cardinality labels; budgets enforced.

## 8. Phase 5 — Official WhatsApp Cloud API adapter (before real customers)

WAHA is test-only. Build a second `ChannelAdapter` for the official Cloud
API: webhook verification (`hub.challenge`) and `X-Hub-Signature-256`
checking; text send; media download (media id -> URL -> download with the
access token); voice send as `type: audio` with `voice: true` and an
OGG/Opus mono file; the same error classification and send-ledger rules.
Choose the adapter by config (`CHANNEL=waha|cloud`). This phase needs the
owner's Meta Business account, a test phone number and a permanent access
token — stop and ask for them; never put them in code or chat.

## 9. Phase report format (end of every phase)

1. What was built (files changed, new tables, new env vars).
2. Tests added, with proof they failed first; full test results.
3. What you found in the existing code that surprised you or is risky.
4. Anything not done, and why.
5. **Live test steps for the owner**, numbered, with the exact WhatsApp
   messages to send and what the correct result looks like.
6. The `.env` lines the owner must add (names only, never values).

## 10. Owner checklist (things only the owner can do)

- Phase 0: nothing new.
- Phase 1: optional free Groq API key (`GROQ_API_KEY`) for the fallback.
- Phase 2: create a free Azure Speech resource (F0 tier), put its key and
  region in `.env` as `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION`.
- Phase 3: arrange KPK testers for Pashto voice notes.
- Phase 5: Meta Business account, Cloud API test number, permanent token.
- Before each live start: `npm run backup`, `npm run backup:verify -- <path>`.
