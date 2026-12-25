# Krikbuzz Live — Deployment & Zero-Cost Infrastructure Plan

> **Target Budget:** \$0 out-of-pocket through **January 31, 2027** using **Azure for Students** (\$100 credit for 12 months + free-tier services).  
> **Note:** No external resources will be provisioned or billed without explicit user approval.

---

## 1. Azure for Students Cost Verification (Through Jan 31, 2027)

From today (**2026-12-22**) to **2027-01-31** is **40 days (~1.33 months)**.

| Resource | Recommended SKU / Option | Monthly Cost | Est. Total (Dec 22 – Jan 31) | Billing Source |
| --- | --- | :---: | :---: | --- |
| **Linux VM Compute** | `Standard_B2ats_v2` (2 vCPU, 1 GiB RAM) OR `Standard_B1s` (1 vCPU, 1 GiB RAM) | **\$0** (750 hrs/mo free eligible pool, 1 VM 24/7) | **\$0.00** | Free allowance |
| **OS Managed Disk** | 30 GiB Standard SSD (`E4`) or Standard HDD (`S4`) | ~\$1.54 – \$2.40 / mo *(varies by region)* | ~\$2.00 – \$3.20 | \$100 student credit |
| **Public IP** | Dynamic Basic/Standard attached while running (or free ephemeral; confirm exact SKU in Azure portal) | \$0 – ~\$3.65 / mo | \$0.00 – ~\$4.90 | \$100 student credit |
| **Bandwidth (Egress)** | First 100 GB/mo free on Azure | **\$0** (demo traffic << 10 GB) | **\$0.00** | Free allowance |
| **PostgreSQL & Redis** | Self-hosted containers in Docker Compose (same VM, NOT Azure Managed DB!) | **\$0** | **\$0.00** | Included in VM |
| **TLS / HTTPS** | Caddy 2 automatic Let's Encrypt | **\$0** | **\$0.00** | Free |
| **AI Inference** | Cloudflare Workers AI + Groq + Gemini Free Tier | **\$0** | **\$0.00** | Free tiers |
| **Total Out-of-Pocket** | | | **\$0 cash** *(~\$2–\$8 of \$100 credit)* | **Well inside credit** |

> **Critical RAM Warning for `1 GiB` Free VMs (`B1s` / `B2ats v2`):** Running Caddy + PG + Redis + 2 APIs + Simulator + Worker inside 1 GiB RAM requires:
> - **2 GiB swap file** configured on the VM OS disk.
> - Tight `NODE_OPTIONS=--max-old-space-size=96` (or `128`) and tuned PostgreSQL (`shared_buffers=128MB`, `work_mem=2MB`, `max_connections=40`) + Redis (`maxmemory 64mb`).
> - If load tests show excessive swapping, temporarily scaling to `B2s` (2 vCPU, 4 GiB RAM, ~\$30/mo) for the evaluation window still consumes only ~\$15–\$40 of the \$100 student credit — well under zero out-of-pocket! Always verify live region pricing in the Azure Cost Management dashboard.

---

## 2. Production Topology (Docker Compose)

```mermaid
flowchart TB
    Internet(("Internet\nHTTPS :443 / HTTP :80")) --> Caddy["caddy\n(TLS + Static Frontend +\nWS Load Balance)"]
    subgraph Net["Docker Internal Network (not exposed)"]
        Caddy --> API1["api-1\n(Node 24)"]
        Caddy --> API2["api-2\n(Node 24)"]
        API1 & API2 --> PG[("postgres:17-alpine\nVolume: pgdata")]
        API1 & API2 --> Redis[("redis:7-alpine\nVolume: redisdata")]
        Sim["simulator\n(SIMULATION_MODE=continuous)"] --> PG
        Sim --> Redis
        Worker["ai-worker\n(BullMQ)"] --> PG
        Worker --> Redis
    end
```

### Container Policies
- `restart: unless-stopped` on every service.
- Docker `healthcheck` on `postgres`, `redis`, `api-1`, `api-2`, `caddy`.
- `depends_on` with `condition: service_healthy`.
- Named persistent volumes: `pgdata`, `redisdata`, `caddy_data`, `caddy_config`.
- Non-root user (`node`) inside all app Dockerfiles.
- Multi-stage builds producing lean runtime images.

---

## 3. Environment Configuration (`.env.example` Blueprint)

```env
NODE_ENV=production
HOST=0.0.0.0
PORT=3000

# Mandatory competition simulation mode
SIMULATION_MODE=continuous
BALL_INTERVAL_MS=2700
IDLE_GRACE_PERIOD_MS=60000

# Database & Redis
DATABASE_URL=postgresql://krikbuzz:CHANGE_ME@postgres:5432/krikbuzz
REDIS_URL=redis://redis:6379

# Security (generate 32+ random bytes for JWT_SECRET)
JWT_SECRET=CHANGE_ME_STRONG_RANDOM_SECRET
JWT_EXPIRES_IN=24h
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=CHANGE_ME_STRONG_PASSWORD
CORS_ORIGIN=https://your-domain.example

# AI Providers (leave blank to run safe deterministic fallbacks in dev)
AI_PRIMARY_PROVIDER=cloudflare
CLOUDFLARE_ACCOUNT_ID=
CLOUDFLARE_API_TOKEN=
CLOUDFLARE_MODEL=@cf/ibm-granite/granite-4.0-h-micro
AI_DAILY_NEURON_BUDGET=9500

GROQ_API_KEY=
GROQ_MODEL=
GEMINI_API_KEY=
GEMINI_MODEL=

# Web Push (optional bonus — generated via npx web-push generate-vapid-keys)
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@example.com
```

---

## 4. Backup, Restore & Monitoring Checklist
- **Backup:** Daily cron running `docker exec postgres pg_dump -U krikbuzz -Fc krikbuzz > backups/kb-$(date +%F).dump` (keep 7 days).
- **Restore:** `docker exec -i postgres pg_restore -U krikbuzz -d krikbuzz --clean --if-exists < backup.dump`.
- **Monitoring:** Admin dashboard (`/admin`) + `/api/health/ready` + Azure Education Hub billing alerts at 25%, 50%, and 80% credit consumption.
- **Stop/Deallocate Warning:** Always use **Stop (Deallocate)** in Azure Portal if pausing the VM, and verify disk/IP costs.
