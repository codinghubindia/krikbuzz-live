# Krikbuzz Live — AI Architecture & Zero-Budget Quota Analysis

> **Constraint:** \$0 out-of-pocket student budget. Verified against official provider documentation in 2026; exact account limits should always be confirmed in the owner's live console dashboards before competition day.

---

## 1. Daily Volume Reality Check

At `BALL_INTERVAL_MS = 2700`:
- `86,400,000 ms / 2,700 ms` = **32,000 deliveries / day** (continuous mode).
- Average T20 match ≈ ~250 deliveries → **~128 matches / day** → **~256 innings summaries / day**.
- **Golden Rule:** Generate commentary **once per delivery** (never per viewer) and broadcast the persisted result over Redis Pub/Sub.

---

## 2. Verified 2026 Free-Tier Provider Comparison

| Provider | Model Candidate | Verified Free Allocation | Rate Limits / Notes | Best Role |
| --- | --- | --- | --- | --- |
| **Cloudflare Workers AI** | `@cf/ibm-granite/granite-4.0-h-micro` | **10,000 Neurons / day** (resets 00:00 UTC, hard stop on Free plan — zero surprise billing!) | Input: ~1,542 Neurons / 1M tokens. Output: ~10,158 Neurons / 1M tokens. | **Primary commentary (ultra-low neurons/token)** |
| **Cloudflare Workers AI** | `@cf/meta/llama-3.2-1b-instruct` | Shared 10,000 Neurons / day | Input: ~2,457 Neurons / 1M tokens. Output: ~18,252 Neurons / 1M tokens. | Fast secondary / JSON tasks |
| **Groq** | Open-weights text / safeguard models (e.g., GPT-OSS 20B / Qwen) | Free tier (organization-level) | Typical base: ~30 RPM, ~1,000 RPD, ~8k TPM, ~200k TPD (strictest threshold triggers `429`; verify live Console) | **Low-latency interactive *Ask the Match*, moderation, & summaries** |
| **Google Gemini API** | Flash-Lite free tier | Unbilled project free tier | Typical: ~15 RPM, ~500 RPD, ~250k input TPM (verify live AI Studio limits) | **Fallback for summaries, Ask intent parsing, & Hinglish moderation** |

*Important:* **32,000 separate RPD calls/day exceeds Groq's ~1,000 RPD and Gemini's ~500 RPD**, whereas **Cloudflare Workers AI charges by Neurons (tokens), not RPD**! Let's check the exact math:

### Token & Neuron Math for `granite-4.0-h-micro` (32,000 balls/day)

| Mode | Prompt Tokens / Ball | Output Tokens / Ball | Daily Input Neurons | Daily Output Neurons | **Total Neurons / Day** | Fits 10k Free Pool? |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Single-ball (naive verbose)** | 350 | 45 | 17,270 | 14,628 | **31,898** | **NO (3.2x over!)** |
| **Single-ball (compact structured)** | 110 | 25 | 5,428 | 8,126 | **13,554** | **No (1.36x over)** |
| **Micro-batch of 8 balls (when idle)** | ~55 (amortized) | ~20 | 2,714 | 6,501 | **9,215** | **YES (under 10k!)** |
| **Hybrid (single when viewers active, batch-10 when idle)** | ~48–110 | ~20 | ~2,900 | ~6,500 | **~9,400** *(assuming ~20% active viewer hours)* | **YES — safely budgeted with hard daily cap at 9,500!** |

> **Honest Caveat:** Exact tokenizer counts vary by model. In Phase 6 we will benchmark actual token & neuron usage directly against our provider responses and persist every call's usage in `ai_usage_records`. If daily quota hits the soft cap (95%), commentary gracefully shifts to clearly labeled deterministic factual fallback lines (`source: 'fallback'`) — **never misrepresented as AI commentary** — until UTC reset or secondary provider capacity is available.

---

## 3. Provider-Independent AI Abstraction

```mermaid
flowchart LR
    subgraph Callers["Backend Services"]
        COM["Commentary Worker\n(Live / Micro-Batch)"]
        ASK["Ask the Match\n(Interactive)"]
        SUM["Innings Summary\n(3 Highlights)"]
        MOD["Chat Moderation\n(Pre-Publish)"]
    end

    subgraph Core["AI Gateway Layer"]
        RT["Router & Quota Guard\n(Daily Budget Tracker)"]
        CB["Circuit Breaker\n(Closed / Open / Half-Open)"]
        RL["Retry + Exp Backoff\n+ Strict Timeout"]
        VAL["Fact / Schema Validator\n(Zod + Numeric Check)"]
    end

    subgraph Providers["Configurable Providers"]
        P1["Cloudflare Workers AI\n(granite-4.0-h-micro)"]
        P2["Groq API\n(Free Tier)"]
        P3["Gemini API\n(Flash-Lite Free)"]
        FB["Deterministic Fallback\n(source: 'fallback')"]
    end

    Callers --> RT --> CB --> RL
    RL --> P1
    RL -.-> P2
    RL -.-> P3
    P1 & P2 & P3 --> VAL
    CB -.->|Open / Quota Exhausted| FB
```

---

## 4. Commentary Pipeline (Non-Blocking)
1. Simulator commits `ball` (`seq`) and pushes a lightweight job to BullMQ `ai-commentary`.
2. Worker checks Redis viewer presence (`viewers:demo`):
   - **Viewers active:** Process single ball immediately (target `< 1.2s` latency after delivery) using a compact factual prompt.
   - **No viewers active:** Accumulate micro-batches (up to 10 balls or 15s flush timer) to amortize system-prompt overhead and stay under the daily 10,000-neuron ceiling.
3. **Fact Validation:** Reject/replace any line that introduces unknown player names or mismatches `runs`, `wickets`, or `over.ball`.
4. Upsert into `ai_commentary(seq)` (idempotent) and publish `{ type: "commentary", seq, text, source, provider }` to Redis.
5. **Failure handling:** Timeout (4s) → retry with backoff (max 2) → secondary provider → deterministic factual fallback clearly marked `source: "fallback"`.

---

## 5. *Ask the Match* — Grounded Tool-Routed Pipeline

```mermaid
flowchart LR
    Q["User Question\n(+ optional history)"] --> INJ["Injection & Scope Filter"]
    INJ --> INT["Intent & Param Extractor\n(Deterministic rules first,\nLLM fallback w/ Zod)"]
    INT --> ALLOW["Allowlisted Stats Function\n(Parameterized PG Query)"]
    ALLOW --> DATA["Verified Fact Snapshot\n(bound to gameId + seq)"]
    DATA --> RENDER["Deterministic Answer Renderer\n(Zero numeric hallucination)"]
    RENDER --> OPT["Optional Tone Polish\n(Numeric Token Verification)"]
    OPT --> RESP["Response { answer, seq, gameId, verified }"]
```

**Supported Intents (15+):**
1. `highest_scorer`
2. `most_wickets`
3. `total_sixes` (and fours)
4. `current_partnership`
5. `required_run_rate`
6. `highest_strike_rate`
7. `best_economy`
8. `last_n_overs_runs` (e.g., last 5 overs)
9. `previous_over_summary`
10. `who_dismissed_player` (uses new `dismissed_by_bowler` & `fall_of_wickets`!)
11. `most_expensive_over`
12. `dot_balls_count`
13. `runs_required_to_win`
14. `match_situation`
15. `compare_players` (two batters or two bowlers)
16. Follow-up coreference resolution (e.g. *"What about his economy?"*, *"And in the previous innings?"*)

**Guardrails:**
- LLM **never** writes SQL and **never** sees another match's rows or user PII.
- Every numerical claim in the final answer is verified against the tool output.
- Future predictions/opinions (e.g. *"Who will definitely win?"*) are declined honestly rather than stated as verified facts.

---

## 6. Innings Summary Pipeline
- Triggered asynchronously on `inningsComplete`.
- Computes verified JSON digest in PG: highest scorer, best bowler, best partnership, most expensive over, powerplay score (overs 1–6), death-over performance (overs 16–20), key wickets.
- Prompts AI to return strict JSON `{ "summary": "...", "highlights": ["...", "...", "..."] }`.
- Zod validates **exactly 3 highlights** + numeric verifier confirms every number appears in the digest.
- Persists to `ai_summaries(game_id, innings)` (unique constraint prevents duplicates).

---

## 7. Chat Moderation Pipeline (Pre-Publish, Fail-Closed)
1. **Normalize:** Unicode NFKC, strip zero-width chars, collapse repeated characters (`heelllo` -> `helo`), normalize common leetspeak.
2. **Tier 1 (Local Rules — 0 tokens, <1 ms):** English & common Hinglish/Indian-language abuse patterns, spam URL/repetition detection. Immediate `422` if matched.
3. **Tier 2 (AI Moderation):** Calls configured moderation/classifier model (e.g., Groq safeguard/text or Gemini Flash-Lite) with strict JSON `{ "safe": boolean, "category": string }`.
4. **Decision:** `safe === false` → `422 Unprocessable Entity`. Provider error/timeout/circuit-open → `503 Service Unavailable`. **Unmoderated messages are NEVER persisted or broadcast.**
