# Krikbuzz Live — Scalability Analysis (1K → 100K Fans)

## 1. Current & Near-Term Capacity (Single VM, 2 API Instances)

| Metric | Current SQLite Baseline (Measured) | Target Docker Stack (2 API + PG + Redis) |
| --- | --- | --- |
| Delivery generation cost | `1.61 ms avg`, `3.66 ms p99` (disk WAL) | ~5–15 ms PG TX (2700 ms budget → < 1% utilized) |
| Fan-out model | Single-process loop over `Map` | Redis Pub/Sub → 2 API instances fan out in parallel |
| Concurrent WS target (Phase 9 test) | 50-client probe script | 50 / 100 / 500 / 1,000 clients |
| Delivery JSON size | ~650–800 bytes | ~750 bytes (no heavy commentary bundled in `ball`) |
| Outbound bandwidth at 1,000 fans | ~280 KB/s (1 ball / 2.7s) | ~280 KB/s (`~2.2 Mbps` — trivial!) |

---

## 2. Scaling to 100,000 Concurrent Fans

```mermaid
flowchart TB
    Fans["100,000 Concurrent Fans"] --> LB["Cloud L4/L7 Load Balancer\n(e.g., Envoy / NLB / Cloudflare)"]
    subgraph GW["Stateless WS Edge Tier (10–20 nodes @ 5k–10k WS/node)"]
        G1["WS Gateway 1..N"]
    end
    LB --> G1
    subgraph Bus["Redis Pub/Sub Sharded / Cluster"]
        R1["match:demo:events"]
    end
    subgraph Core["Write & Replay Tier"]
        Sim["1 Leader Simulator\nper matchId"]
        PGW[("PostgreSQL Primary\n(Writes + TX)")]
        PGR[("Read Replicas\n(Replay + Ask + History)")]
    end
    Sim --> PGW --> PGR
    Sim --> R1 --> G1
    G1 -.->|"Catch-up replay"| PGR
```

### Key Architectural Optimizations for 100K
1. **Serialize Once, Send Everywhere:** `JSON.stringify` the event once in the simulator (already done in existing `store.ts`!) and transmit pre-serialized UTF-8 `Buffer` frames to sockets (`ws.send(buf, { binary: false })`). Avoid per-socket JSON encoding and keep `perMessageDeflate: false` (compression CPU kills high fan-out!).
2. **Shard by `matchId`:** One simulator leader + one Redis channel per match (`match:<id>:events`). Multiple matches scale linearly.
3. **Separate Hot & Cold Replay:** Keep the latest ~500 deliveries (~400 KB) in a **Redis ring buffer / hot cache** for instant reconnection replays (99% of mobile blips miss `< 50` balls), falling back to PostgreSQL read replicas only for deep history (`since=0`).
4. **Tiered Connection Limits & OS Tuning:** Increase `ulimit -n` (file descriptors) to `> 65535` per gateway node, tune `net.core.somaxconn`, `tcp_tw_reuse`, and spread 100K sockets across ~10–20 lightweight nodes (5K–10K sockets/node, ~1–2 GB RAM per node).
5. **CQRS Read Replicas:** Route `/balls?since=`, `/leaderboard`, `/chat` history, and *Ask the Match* reads to PG read replicas (cached briefly, e.g. leaderboard TTL 1–2s).
6. **Reconnection Storm Protection:** Client exponential backoff + full jitter + edge rate limiting + CDN-cached static assets & score snapshots.

---

## 3. What Breaks First at 100,000 Fans?
1. **Single VM File Descriptors & Memory (first ceiling):** Default `1024`–`4096` `nofile` limits and 1 GiB RAM hit OOM long before CPU saturates.
2. **PostgreSQL Connection Pool during Reconnection Storms:** 10,000 simultaneous reconnects executing `SELECT ... FROM deliveries` will exhaust PG connections (`max_connections`) → solved by **hot in-memory/Redis replay ring buffer** + **PgBouncer** + read replicas.
3. **Single-Threaded Node.js Event Loop Fan-Out Time:** Sending 100,000 individual `ws.send()` frames sequentially on one process takes ~150–500 ms+ (plus GC pressure), eating into the `< 1s` budget → solved by horizontal gateway fleet + pre-serialized buffers.
4. **Single Redis Pub/Sub Fan-Out Node:** Fanning out to 20 gateways is fine; fanning out directly to 1,000 workers benefits from hierarchical fan-out or Redis Cluster sharded pub/sub (`SPUBLISH`).
5. **Chat Write Contention:** Thousands of chat messages/sec hitting synchronous AI moderation → solved by stricter per-user/match slow-mode, tiered local filter, and batched moderation queue at mega-scale.

*(Note: Official AI commentary costs stay **O(1)** with viewer count — always 1 call per delivery whether 10 fans or 100,000 fans are watching!)*
