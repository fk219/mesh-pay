# MeshPay runbook

## Local start

MeshPay needs a MongoDB **replica set** because settlement uses multi-document transactions. Atlas works; a local standalone `mongod` does not.

```bash
# optional: a local replica set
mongod --replSet rs0 --dbpath ./data
# then once: mongosh --eval "rs.initiate()"
```

Or use the benchmark/test helper, which starts a disposable replica set:

```bash
cd api
npm ci
npm test
```

Configure `api/.env`:

```bash
cp api/.env.example api/.env
# set MONGODB_URI to Atlas or mongodb://127.0.0.1:27017/meshpay?replicaSet=rs0
```

Run the two apps:

```bash
npm run dev:api   # http://localhost:4100
npm run dev:web   # http://localhost:5175
```

The API seeds four demo accounts when the account collection is empty, then runs the ledger foundation migration.

## Environment

| Name | Required | Purpose |
|---|---|---|
| `MONGODB_URI` | Yes | Atlas or local replica set containing the `meshpay` database. |
| `PORT` | No | API port; default `4100`. |
| `CORS_ORIGIN` | No | Comma-separated browser origins; empty allows any origin. |
| `PACKET_MAX_AGE_SECONDS` | No | Freshness window; default `86400`. |
| `ADMIN_TOKEN` | No | Operator token for reset endpoints. The public demo default is not a production secret. |
| `FAILPOINT` | Test only | `after_debit` or `before_commit`; ignored when `NODE_ENV=production`. |
| `BENCH_TOTAL` | Benchmark | Number of transfers; default `200`. |
| `BENCH_CONCURRENCY` | Benchmark | Worker count; default `20`. |
| `BENCH_HOT` | Benchmark | `1` sends every packet through the same sender/receiver pair. |
| `BENCH_MONGODB_URI` | Benchmark | Optional disposable database URI. Without it the benchmark starts a local replica set. |
| `VITE_API_URL` | Web | Optional API origin; unset uses the Vite `/api` proxy. |
| `VITE_DEMO_ADMIN_TOKEN` | Web | Token the UI sends on reset actions. |

## Health

```bash
curl http://localhost:4100/api/health
curl http://localhost:4100/api/health/ready
```

`/api/health` is liveness. `/api/health/ready` pings the database and checks `hello.setName`; it returns `503` on a standalone MongoDB because transactions cannot run. Both return the request id in `x-request-id`.

## Verify

```bash
cd api
npm test                 # 15 tests, in-memory replica set
npm run bench            # local replica set, 200 transfers at 20 workers

cd ../web
npm run build
npm run test:e2e         # Playwright: control room + ledger, starts the API
```

The Playwright suite starts `api/scripts/e2e-server.js` on 4100 with a disposable replica set and Vite on 5175.

## Settlement benchmark

```bash
cd api
BENCH_TOTAL=100 BENCH_CONCURRENCY=5 npm run bench
BENCH_TOTAL=200 BENCH_CONCURRENCY=20 npm run bench
BENCH_HOT=1 BENCH_TOTAL=50 BENCH_CONCURRENCY=10 npm run bench
```

The script creates a disposable database, rotates ten accounts by default, drops the database afterwards, and fails if any settlement is missing or reconciliation drifts. Use `BENCH_MONGODB_URI` only with a disposable database.

Latest results and interpretation are in [`performance.md`](performance.md).

## Failure injection

Tests use `config.failpoint` directly; a running API can use the environment variable outside production:

```bash
FAILPOINT=after_debit npm run dev:api
```

A packet that reaches the failpoint throws, the Mongo transaction aborts, and no balance, transaction, or claim is written. Reset the variable and retry.

## Reconciliation

```bash
curl http://localhost:4100/api/reconciliation
curl http://localhost:4100/api/metrics
```

`balanced: false` means an account balance no longer equals `opening + credits - debits`, or a settled transaction has no ledger rows, or a transaction is stuck `PENDING`. Check `totals.deltaPaise` and the per-account `deltaPaise` first.

If a deployed database predates the ledger, the boot migration in `ensureLedgerFoundation()` backfills entries and opening balances. Backfilled balance snapshots are approximate; the report flags any settled transaction that still has no entries.

## Deploy

- Push `main`; Render deploys the API and Vercel deploys the web app.
- Confirm the Render service has `MONGODB_URI` pointing at Atlas.
- Check `/api/health/ready` for `transactions: true`.
- Run one full route and check `GET /api/reconciliation` returns `balanced: true`.
- The first request after idle can take about 50 seconds on Render's free plan.

## Common failures

| Symptom | Likely cause | Action |
|---|---|---|
| API exits with "transactions require a replica set" | Standalone MongoDB | Use Atlas or a local replica set. |
| `503 Settlement is busy` | Repeated write conflicts | Retry the packet; reduce hot-account concurrency or shard settlement. |
| `balanced: false` with an account delta | Balance changed outside the ledger, or a partially migrated database | Inspect the account's entries and `deltaPaise`; do not reset production without a backup. |
| Duplicate storm settles more than once | Should be impossible; check whether the ciphertext differs between packets | Compare `packetHash`; re-encryption creates a new hash by design. |
| Claim count grows without transactions | Invalid packets are still claimed | Expected; add retention if the lab runs for a long time. |
| `401` on reset | Missing or wrong `x-demo-admin-token` | Send the `ADMIN_TOKEN` value. |
| Atlas connection reset under load | Network/free-tier limits | Re-run with lower concurrency; use the local benchmark for code measurements. |
