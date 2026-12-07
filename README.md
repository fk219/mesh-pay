# MeshPay

> Offline payments, deferred settlement, one delivery.

[![Live demo](https://img.shields.io/badge/live-meshpay.furqankhan.dev-2ea44f?style=flat-square)](https://meshpay.furqankhan.dev)
[![Portfolio](https://img.shields.io/badge/portfolio-furqankhan.dev-111111?style=flat-square)](https://furqankhan.dev)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

MeshPay is a working simulation of deferred UPI settlement over a Bluetooth-style mesh. A sender encrypts a payment on a phone, nearby phones carry the ciphertext, and the first phone to reach a 4G bridge uploads it. The backend decrypts the instruction, checks freshness, and settles it exactly once.

This is a systems and cryptography demo, not a real UPI rail. No real money moves.

Part of [Furqan Khan's portfolio](https://furqankhan.dev).

## Review this project

- [Case study](docs/case-study.md): the exactly-once problem, hybrid encryption, failure modes, and trade-offs.
- [Architecture](docs/architecture.svg): sender, mesh, bridge, settlement transaction, and reconciliation.
- [90-second walkthrough](docs/walkthrough.md): the exact lab path and what to say.
- [Security and performance pass](docs/security-performance.md): crypto, rate limits, indexes, and benchmark evidence.
- [CI](https://github.com/fk219/mesh-pay/actions/workflows/ci.yml): 18 API tests plus web Playwright flows.

**Live:** https://meshpay.furqankhan.dev · **API readiness:** https://mesh-pay-api.onrender.com/api/health/ready · **Source:** https://github.com/fk219/mesh-pay · **Case study:** https://furqankhan.dev

## What it is

The app is a MERN rebuild of an earlier Spring Boot demo:

- `web` is a React control room with a mesh map, event feed, payment form, failure labs, ledger, and a live integrity check.
- `api` is an Express service with hybrid encryption, a mesh simulator, a durable idempotency claim, an atomic double-entry ledger, reconciliation, and OpenAPI.
- `java-reference` preserves the original Spring Boot and H2 implementation for comparison.

The public lab is a single simulated route: seal a packet, gossip it between virtual phones, flush a bridge, and watch the ledger settle or reject it.

## Why this is hard

A payment can arrive at several bridges at once, after a restart, or while the sender is spending the same balance somewhere else. The interesting part is not the AES code. It is making the accounting correct when:

- two bridges upload the same ciphertext concurrently;
- the process dies between the debit and the credit;
- a duplicate arrives after a restart, when no in-memory set survives;
- two spenders hit the same account at the same time;
- an operator needs to prove that every balance still matches the ledger.

MeshPay answers those with a MongoDB transaction, a durable packet claim, double-entry rows, and a reconciliation endpoint. The tests and benchmark exercise each one.

## The signature idea

Three mechanisms carry the demo.

**Hybrid encryption.** Each payment instruction is encrypted with a fresh AES-256-GCM key. RSA-2048-OAEP wraps only that key. The wire format is:

```
RSA-encrypted AES key (256 bytes) + IV (12 bytes) + ciphertext + GCM tag (16 bytes)
```

The server decrypts the AES key with its RSA private key, then authenticates and decrypts the instruction. A single flipped ciphertext byte fails the GCM tag.

**Gossip routing.** Five virtual phones form the mesh: four offline relays and one 4G bridge. A gossip round copies packets to nearby phones and decrements the TTL at each hop. The bridge uploads its copies when flushed.

**Exactly-once settlement.** The SHA-256 hash of the base64 ciphertext is the idempotency key. A durable `PacketClaim` row with a unique index records every attempt, including invalid packets. For a valid payment, the claim, the transaction, both ledger entries, and both balance updates commit in one MongoDB transaction. Concurrent duplicates cannot both commit. Claims carry an `expiresAt` TTL (`IDEMPOTENCY_TTL_SECONDS`, default 24 hours), so the duplicate window is retained deliberately and does not grow forever.

## Guarantees

| Invariant | How it is enforced | Proof |
|---|---|---|
| A packet settles at most once | Unique `packetclaims.packetHash`, inserted in the settlement transaction | 20 concurrent duplicate uploads → 1 SETTLED, 19 DUPLICATE_DROPPED |
| Debit and credit are atomic | One MongoDB multi-document transaction | Failpoint after debit → no balance change, no transaction, no claim |
| A duplicate is rejected across restarts | Claim is in MongoDB, not process memory | Restart-safe by construction; test writes and replays in one DB |
| A balance cannot go negative | Debit filter `balancePaise >= amount` inside the transaction | 12 concurrent ₹100 spends against ₹500 → 5 settle, 7 reject, balance ₹0 |
| Money is conserved | Both accounts update in the same transaction | Reconciliation delta is 0 after 25 concurrent transfers |
| External balance drift is visible | `opening + credits - debits` compared with the stored balance | Deliberate tamper → `balanced: false`, exact delta |
| A stale or tampered packet does nothing | Timestamp check before settlement; GCM authentication | Tamper test → INVALID, no balance change |

## Screenshots

| Control room | Ledger |
|---|---|
| ![MeshPay control room](docs/home.png) | ![MeshPay ledger](docs/ledger.png) |

## Demo access

There is no login. The demo exposes four seeded accounts and a public lab:

| VPA | Holder | Seeded balance |
|---|---|---|
| `alice@demo` | Alice | ₹5,000 |
| `bob@demo` | Bob | ₹1,000 |
| `carol@demo` | Carol | ₹2,500 |
| `dave@demo` | Dave | ₹500 |

The demo PIN is any 4 or more digits. It is hashed into the instruction but is not checked against a real bank.

Suggested path:

1. Open the control room.
2. Keep Alice → Bob at ₹150 and press **Run the full route**. The ledger settles once.
3. Press **Duplicate storm**. Four bridges upload the same packet; one settles and three are dropped.
4. Press **Tamper test**. The ciphertext fails authentication before any balance changes.
5. Open **Ledger** and confirm the transaction rows.
6. The **Ledger integrity** metric stays **Balanced** because `/api/reconciliation` checks every account against its opening balance plus ledger entries.

## Architecture

```
React control room (Vercel)
        │  POST /api/demo/send
        ▼
Express API
        │  AES-256-GCM(instruction)
        │  RSA-OAEP(aes key)
        ▼
Mesh simulator: 5 phones, gossip with TTL
        │  POST /api/mesh/flush
        ▼
ingestPacket
        │  SHA-256(base64 ciphertext)
        ▼
MongoDB transaction
   ├─ insert transaction (fixed id)
   ├─ read sender + receiver
   ├─ debit sender with balance guard
   ├─ credit receiver
   ├─ insert debit + credit ledger entries
   ├─ mark SETTLED
   └─ insert unique packet claim
        │
        ├── commit -> SETTLED / REJECTED
        └── duplicate key -> DUPLICATE_DROPPED with original outcome
```

With `SETTLEMENT_MODE=queue`, `ingestPacket` first writes a durable `SettlementJob`
into a shard derived from the sender VPA. Workers lease one shard at a time, so
same-sender settlements execute in order without write conflicts; a crashed
worker's job is reclaimed after its lease expires. The HTTP caller waits for the
job result, so the API contract is unchanged. The default remains `inline` for the
small demo.

### Data model

| Collection | Purpose | Key indexes |
|---|---|---|
| `accounts` | VPA, holder, current balance, opening balance, version | `vpa` unique |
| `transactions` | Instruction, status, settlement latency | `packetHash` unique, `createdAt`, `status` |
| `ledgerentries` | One debit and one credit per settled transaction | `(transaction, vpa, direction)` unique |
| `packetclaims` | One row per unique ciphertext, including invalid packets | `packetHash` unique, `expiresAt` TTL, `outcome + createdAt` |
| `settlementjobs` | Durable queued settlement work, shard, result, attempts | `packetHash` unique, `(shard, status, createdAt)`, `expiresAt` TTL |
| `settlementshards` | Lease row per shard, so one worker owns a shard at a time | `_id` (shard), `lockedUntil` |

### Reconciliation

```
expected = openingBalancePaise - debits + credits
delta    = actualBalancePaise - expected
```

`GET /api/reconciliation` returns a balanced flag, totals, and a row per account. `GET /api/metrics` adds outcome counts and settlement p50/p95/max. `GET /api/health/ready` checks that the database is a replica set, because transactions cannot run on standalone MongoDB.

## Measured evidence

Correctness from `api/test/flow.test.js`:

| Scenario | Result |
|---|---|
| 20 concurrent uploads of one packet | 1 settled, 19 duplicates |
| 25 concurrent distinct transfers | all settled, reconciliation delta 0 |
| 12 concurrent spends against ₹500 | 5 settled, 7 rejected, balance ₹0 |
| Failure after debit | full rollback |
| Balance tampered outside the ledger | reconciliation reports the exact drift |
| 20 concurrent uploads through the sharded queue | 1 settled, 19 duplicates, 16 shards leased |

Performance from `api/scripts/benchmark.js` on a local single-node replica set:

| Load | Throughput | p50 | p95 |
|---|---:|---:|---:|
| 100 transfers, concurrency 5 | 50.3/s | 79.68 ms | 177.55 ms |
| 200 transfers, concurrency 20 | 17.28/s | 917.02 ms | 2,665.3 ms |
| 200 transfers, concurrency 20, queue | 55.23/s | 355.78 ms | 462.07 ms |
| 1,000 transfers, concurrency 20 | 54.32/s | 190.42 ms | 1,312.11 ms |

The 200-transfer run is the noisiest because it starts from a cold replica set; the 1,000-transfer run settles every packet with zero ledger drift. The 20-worker runs are slower than the 5-worker run because every settlement is a snapshot transaction touching two shared accounts; write conflicts are retried, which shows up as queueing. The queue run trades some throughput for a much tighter tail: shard leases serialize same-sender work, so fewer transactions collide. A two-settlement Atlas smoke run recorded p50 303 ms / p95 555 ms. Full caveats are in [`docs/performance.md`](docs/performance.md).

## API

All routes are under `/api`. Destructive reset routes require the `x-demo-admin-token` header. Rate limits are 120 requests per minute across `/api`, 30 per minute on `/api/demo/send`, `/api/mesh/flush`, and `/api/bridge/ingest`, and 15 per minute on reset writes.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Liveness, database state, uptime. |
| `GET` | `/api/health/ready` | Replica-set and transaction readiness with latency. |
| `GET` | `/api/reconciliation` | Per-account ledger check and totals. |
| `GET` | `/api/metrics` | Outcome counts, latency percentiles, reconciliation status. |
| `GET` | `/api/openapi.json` | OpenAPI 3.1 contract. |
| `GET` | `/api/server-key` | RSA public key and scheme metadata. |
| `GET` | `/api/accounts` | Seeded account balances. |
| `GET` | `/api/transactions` | Latest ledger rows, newest first. |
| `POST` | `/api/demo/send` | Encrypt a payment instruction and inject it into the mesh. |
| `POST` | `/api/demo/tamper` | Flip a ciphertext byte and ingest the result. |
| `POST` | `/api/demo/replay` | Ingest the same packet twice and return both outcomes. |
| `POST` | `/api/demo/duplicate-storm` | Ingest one packet four times concurrently. |
| `POST` | `/api/demo/reset` | Restore balances, clear the ledger and claims, reset the mesh. |
| `GET` | `/api/mesh/state` | Device packet counts, durable claim count, settlement mode, and queue depth. |
| `POST` | `/api/mesh/gossip` | Run one gossip round. |
| `POST` | `/api/mesh/flush` | Upload every packet held by an online bridge. |
| `POST` | `/api/mesh/reset` | Clear the mesh without touching the ledger. |
| `POST` | `/api/bridge/ingest` | Production-shaped bridge ingestion endpoint. |

The bridge endpoint accepts `x-bridge-node-id` and `x-hop-count` headers, which are stored with the transaction. Request IDs are returned in `x-request-id`.

A duplicate response includes `originalOutcome` and the original `transactionId`, so a caller can tell whether the packet had settled, been rejected, or was invalid.

## Tech stack

| Layer | Technology | What it does here |
|---|---|---|
| Control room | React 18, Vite 5, React Router 6, Lucide | Payment form, mesh map, event feed, ledger, integrity metric |
| API | Node.js 22, Express 4 | REST service, error handling, CORS, request logs |
| Cryptography | Node `crypto` | AES-256-GCM payloads, RSA-2048 OAEP-SHA256 key wrapping, SHA-256 hashes |
| Data | MongoDB Atlas, Mongoose 8 | Transactions, unique claims, double-entry rows, reconciliation |
| Validation | Zod 4 | Send and bridge payload schemas |
| Security | Helmet, `express-rate-limit`, operator token | Headers, request limits, reset gate |
| Observability | Custom request context | Request IDs and one JSON log entry per response |
| API contract | Hand-written OpenAPI 3.1 | Machine-readable contract served by the API |
| Tests | Vitest 2, Supertest, `mongodb-memory-server` | 18 API tests with a real single-node replica set |
| Browser test | Playwright | Full route, duplicate storm, integrity, ledger |
| Deployment | Render, Vercel, Docker, GitHub Actions | API hosting, static frontend, container build, CI |

## Repository layout

```
web/
  src/
    pages/          control room, ledger, how it works
    components/     mesh map, event feed
    api.js          API calls and retry handling
    useMesh.js      demo state and actions
  e2e/              Playwright settlement flow
  playwright.config.js
api/
  src/
    app.js          Express app and middleware
    crypto.js       RSA-OAEP + AES-256-GCM
    mesh.js         virtual phone simulator
    ledger.js       claims, transactions, ledger entries, reconciliation
    routes.js       REST surface
    models.js       Account, Transaction, LedgerEntry, PacketClaim
    openapi.js      OpenAPI 3.1 contract
  test/flow.test.js
  scripts/
    benchmark.js    disposable replica-set benchmark
    e2e-server.js   Playwright API server
  Dockerfile
docs/
  architecture.md runbook.md performance.md openapi via API
  adr/              atomic settlement, durable idempotency, double-entry ledger
java-reference/     original Spring Boot + H2 implementation
render.yaml
```

## Run it locally

### Prerequisites

- Node.js 22 (see `.nvmrc`)
- A MongoDB replica set: Atlas, or a local `mongod --replSet`
- Docker, only if you want to build the API image

Standalone MongoDB will not work. The API checks for replica-set support at boot and exits with a clear message.

### Install

```bash
npm run install:all
```

### Environment

```bash
cp api/.env.example api/.env
cp web/.env.example web/.env
```

| Name | Required | Purpose |
|---|---|---|
| `MONGODB_URI` | Yes | Atlas or local replica set containing `meshpay`. |
| `PORT` | No | API port; default `4100`. |
| `CORS_ORIGIN` | No | Comma-separated browser origins. |
| `PACKET_MAX_AGE_SECONDS` | No | Freshness window; default `86400`. |
| `SETTLEMENT_MODE` | No | `inline` (default) or `queue` for the sharded durable settlement queue. |
| `SETTLEMENT_SHARDS` | No | Queue shard count; default `16`. |
| `SETTLEMENT_LEASE_MS` | No | Shard lease duration; default `15000`. |
| `SETTLEMENT_WAIT_MS` | No | Caller wait for a queued result; default `15000`. |
| `SETTLEMENT_MAX_ATTEMPTS` | No | Retries before a job is marked failed; default `3`. |
| `ADMIN_TOKEN` | No | Operator token for reset endpoints. |
| `FAILPOINT` | Test only | `after_debit` or `before_commit`; ignored in production. |
| `VITE_API_URL` | Web | Optional API base URL. Unset uses the Vite `/api` proxy. |
| `VITE_DEMO_ADMIN_TOKEN` | Web | Token sent on reset actions. |

### Run

```bash
npm run dev:api
npm run dev:web
```

| App | URL |
|---|---|
| Control room | http://localhost:5175 |
| API | http://localhost:4100 |

The API seeds four demo accounts on startup if the account collection is empty, then backfills ledger entries/opening balances for older data.

## Tests

```bash
cd api
npm test                    # 18 tests, real in-memory replica set
npm run bench               # 200 transfers at 20 workers, local replica set

cd ../web
npm run build
npm run test:e2e            # Playwright: route + duplicate storm + ledger
```

The API suite covers health/readiness, seeded accounts, gossip and flush settlement, durable claims, double-entry reconciliation, duplicate storms, concurrent distinct transfers, concurrent overspend, injected failure rollback, tampered ciphertext, replay, operator-token gating, validation, balance-drift detection, the queue path, and concurrent duplicate uploads through the queue. The benchmark fails if any settlement is missing or reconciliation drifts.

CI runs the API tests, a 20-transfer benchmark smoke, Playwright, the web build, and a Docker build.

## Deployment

- **Frontend:** Vercel static deployment. `web/vercel.json` rewrites `/api/:path*` to `https://mesh-pay-api.onrender.com/api/:path*` and sends other paths to `index.html`.
- **API:** Render web service from `api/`, using `npm install` and `npm start`, with `/api/health/ready` as the health check. `render.yaml` sets Node 22 and a 24-hour packet age.
- **Database:** MongoDB Atlas, database `meshpay`, replica set (required for transactions).
- **Container:** `api/Dockerfile` builds a Node 22 Alpine image, exposes port 4100, and runs `node src/index.js`.
- **CI:** GitHub Actions runs API tests, benchmark smoke, Playwright, the frontend build, and the Docker image build.

After a deploy, run one full route and check `GET /api/reconciliation` for `balanced: true`.

## Limits and notes

- **Offline double-spend is possible until settlement.** The receiver cannot verify funds offline. A malicious sender can try to spend the same balance twice; whichever packet reaches the backend first settles, and the other is rejected if funds are gone.
- Idempotency is per ciphertext. Re-encrypting the same economic instruction produces a different hash and is treated as a new packet.
- The mesh is simulated in software. Real BLE discovery, background execution, and battery constraints are out of scope.
- The RSA private key is generated per process and lost on restart. A production system needs an HSM or KMS.
- Claims expire after `IDEMPOTENCY_TTL_SECONDS` (default 24 hours) through a MongoDB TTL index. Transactions and ledger entries are kept for reconciliation.
- The demo PIN is hashed but never verified against a bank or UPI PIN authority.
- This is not connected to NPCI, a bank core, or a real payment rail.
- Throughput is limited by account-level contention. The inline path retries snapshot conflicts; `SETTLEMENT_MODE=queue` shards by sender and leases one worker per shard, which tightens the tail at a small throughput cost. A shard covers one sender, not every receiver it pays, so two senders paying the same receiver can still conflict.
- The Render free plan can cold-start after inactivity.

The cryptography, idempotency, ledger, and reconciliation code are production-shaped; the surrounding infrastructure is deliberately demo-sized.

## Credits and my contribution

- Original Spring Boot demo: `perryvegehan`, preserved in `java-reference/` for comparison.
- The MERN rebuild, hybrid encryption, mesh simulator, atomic settlement, durable claim, double-entry ledger, reconciliation, React control room, tests, benchmark, Dockerfile, and deployment are the work presented in this repository.

## License

MIT. See [LICENSE](LICENSE).
