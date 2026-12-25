# Krikbuzz Live — AI Usage & Transparency Log

> Honest record of AI assistance during development, architectural review, validation, and known limitations.

---

## 1. Existing Repository (Pre-Phase 0)
Per the existing [README.md](file:///c:/Users/maxxc/Downloads/krikbuzz-live/krikbuzz-live/README.md#L72):
> *"The code and tests were developed with Codex assistance. Review the transitions and run the tests before using them in a walkthrough."*

All existing files (`backend/src/*`, `backend/test/*`, `backend/scripts/*`) were read line-by-line during Phase 0 and verified against ICC/MCC T20 rules and competition requirements.

---

## 2. Phase 0 Assistance (2026-12-22)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| Full repo inspection & bug/gap audit | Antigravity AI Assistant | Every source/test file read directly; baseline `engine.test.ts` (12/12) & `play.ts 42 5` executed locally; `store.tick()` benchmarked locally | Review identified gaps (`dismissed_by_bowler`, `hitWicket` generation, skill model, WS replay async race) |
| 2026 AI quota & Azure student pricing research | Web search against official provider docs (Cloudflare, Groq, Gemini, Microsoft) | Sources cited; neuron math calculated explicitly | Verify live limits in personal Cloudflare / Groq / AI Studio / Azure dashboards before deployment |
| MCC Law 21.19 & ICC Appendix F check | Web search against official ICC rules summaries | Cross-referenced line-by-line against `engine.ts` and `match.ts` | Review run-out crossing behavior on completed runs in Phase 1 |
| Documentation drafting (13+ docs in `docs/`) | Antigravity AI Assistant | Grounded strictly in measured Phase 0 output; zero fabricated benchmarks or live integrations | Read & approve Phase 0 plan before Phase 1 coding begins |

---

## 3. Phase 1 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| Shared types package, engine stats enrichment, skill/pressure generator, `SimulatorRunner` modes, `server.ts` error fix | Antigravity AI Assistant | 20/20 Node tests pass (`engine.test.ts`, `runner.test.ts`); 25k fuzz test caught & verified fix for `allPartnerships()`; 40k generator sample checked; SQLite WAL disk benchmark measured (`0.615 ms avg`) | Review `PROBABILITY_CONFIG`, `playerProfiles` synthetic skill ratings, and `SimulatorRunner` grace-period state transitions |

---

## 4. Phase 2 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| Drizzle schema, `0001_initial.sql`, migration runner, `PgMatchRepository`, `PgUserRepository`, SQLite→PG migrator, Argon2id/JWT/RBAC/rate-limiter, `/simulate` endpoint | Antigravity AI Assistant | `tsc --noEmit` (0 errors); **26/26 tests PASS** (real Argon2id + JWT + RBAC + WS replay). Live PostgreSQL execution pending Docker Desktop startup | Review SQL schema constraints, `PgMatchRepository` transaction boundaries, and production `loadConfig()` rules |

---

## 5. Phase 3 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| `WsGateway` 3-state replay machine, `RedisEventBus`, `RedisPresenceTracker`, `PgLeaderElector`, `OutboxRelay`, lifecycle event builders, `entry/{api,simulator}.ts`, `realtime.test.ts` | Antigravity AI Assistant | `tsc --noEmit` (0 errors); **33/33 tests PASS** (cross-instance, dup/gap-fill, watchdog recovery, match boundary, outbox drain, 50-client WS test). Live Redis/PG container run pending Docker Desktop startup | Walk through `WsGateway.pumpReplay()` and `PgLeaderElector` fencing epoch logic |

---

## 6. Phase 4 & 5 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| `PredictionRepository` (PG + SQLite), predictions/leaderboard routes, `RedisChatRateLimiter` (Lua), `ChatModerator` (English/Hinglish + fail-closed), `ChatRepository`, `predictions.test.ts`, `chat.test.ts`, deterministic fix for `realtime.test.ts` 50-client sync | Antigravity AI Assistant | `tsc --noEmit` (0 errors); **38/38 tests PASS**. Live PG/Redis & external AI moderation key pending | Review Lua script, `FOR UPDATE` lock order, and Hinglish lexicon false-positive boundaries |

---

## 7. Phase 6 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| `AiGateway`, CF/Groq/Gemini HTTP providers, circuit breaker, quota tracker, `CommentaryService` (live + batch), `InningsSummaryService`, `askTheMatch`, `AiGatewayModerationProvider`, BullMQ `entry/worker.ts`, 55-question `ai.test.ts` | Antigravity AI Assistant | `tsc --noEmit` (0 errors); **43/43 tests PASS** (55/55 evals PASS, circuit/quota/batch/summary/moderation tests using deterministic test doubles). Live provider keys NOT yet tested | Review `validateCommentaryFacts()`, `verifyNumericClaims()`, and configure real free-tier keys before live smoke testing |

---

## 8. Phase 7 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| `routes/admin.ts`, Vite + React 19 + Tailwind v4 frontend scaffold, `useLiveSocket` recovery hook, Recharts visuals, all 11 screens | Antigravity AI Assistant | Backend `tsc --noEmit` (0 errors) + **43/43 tests PASS**; Frontend `tsc --noEmit && vite build` PASS | Visually inspect mobile/desktop screens in browser once backend is running |

---

## 9. Phase 8 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| PWA manifest/SW/IndexedDB, VAPID `PushNotificationService` + routes + tests, `VoiceAskControls` + `SpeakAnswerButton` + `PushSettingsCard` | Antigravity AI Assistant | Backend `tsc --noEmit` (0 errors) + **45/45 tests PASS**; Frontend `tsc --noEmit && vite build` PASS | Generate real VAPID keys to test live background notifications on HTTPS |

---

## 10. Phase 9 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| `contract.test.ts`, `scripts/load-test.ts`, Vite `manualChunks` optimization | Antigravity AI Assistant | **46/46 backend tests PASS**; real local load tests (50/100/500/1,000 WS + 200 reconnect storm: 0 dup, 0 gap, 25 ms max @ 1,000 WS); Vite build `2.87s` | Re-run `probe.ts` against deployed HTTPS host to measure real internet latency |

---

## 11. Phase 10 Assistance (2026-12-23)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| `Dockerfile.{backend,frontend}`, `Caddyfile`, `docker-compose.yml` & `.prod.yml`, `.env.example`, `.github/workflows/ci.yml`, `README.md`, final docs | Antigravity AI Assistant | `docker compose config --quiet` validated; backend `tsc` + 46/46 tests; frontend `vite build` clean | Verify Azure portal billing alerts & live container startup after starting Docker Desktop |

---

## 12. BullMQ AI Pipeline Fix (2026-12-25)

| Activity | Tool / Model Used | How Verified | Owner Review Required |
| --- | --- | --- | --- |
| Wired BullMQ `ai-commentary` & `ai-summary` queues in `entry/simulator.ts`, switched both `simulator.ts` & `worker.ts` to `ioredis` (`maxRetriesPerRequest: null`), added error/fallback logs, fixed `CloudflareWorkersAiProvider` for OpenAI `choices[0].message.content` + `usage.neurons`, switched `commentary.ts` to plain-English fact prompt (`temperature: 0.15`) + stricter fact validator | Antigravity AI Assistant | Backend `tsc --noEmit` (0 errors) + **47/47 tests PASS (`5.8s`)**; live Docker verified **`source=ai provider=cloudflare` (`status=ok`)** on `seq 277..282` (`728–2003 ms`, `98–99` in / `17–24` out tokens; measured `0.0628` real neurons for a 21/3 test call) and fact-check fallback on `seq 283..286`; Game 1 `ai_summaries` queued & persisted | Monitor live `ai-worker` logs over a full innings for `source=ai` summaries and tune `Hardik` / validator edge cases if fallback rate is high |

---

## 13. Ongoing Integrity Rules
- Every AI-generated code module will be explained simply in phase summaries and `docs/WALKTHROUGH.md`.
- Every test result, benchmark latency, and quota figure logged in docs MUST come from real executions.
- Never claim a live AI API call or cloud deployment succeeded unless actually tested with real credentials.
- No secrets, tokens, or personal credentials are committed or passed into prompts.
