# MeshPay — security and performance pass

Scope: the settlement path from sealed packet to ledger, plus the demo operator surface.

## Cryptography and integrity

- Hybrid encryption: a fresh AES-256-GCM key per payment; RSA-2048-OAEP wraps only that key.
- GCM authentication means a single flipped ciphertext byte fails the tag before settlement.
- A timestamp check rejects stale packets before any ledger write.
- Replay of the same ciphertext is rejected by the durable `PacketClaim` unique index.

## Authorization and operator surface

- No user accounts; the lab is public by design.
- The reset action is gated behind the demo operator token (`x-demo-admin-token`); the test suite covers the 401 path.
- Write endpoints carry stricter limits than reads.

## Rate limits and input validation

- General API: 120 requests/minute per IP.
- Demo endpoints: 30 requests/minute.
- Write endpoints: 15 requests/minute.
- JSON bodies capped at 512 kB; `trust proxy` is set for correct client IPs behind Render.
- Zod-style payload validation rejects malformed sends with 400.

## Ledger and indexes

- `PacketClaim.packetHash` has a unique index and is inserted inside the settlement transaction.
- Ledger rows are double-entry; balances update in the same transaction as the claim.
- Reconciliation compares `opening + credits − debits` with the stored balance and reports the exact delta on tamper.
- Claim TTL (`IDEMPOTENCY_TTL_SECONDS`, 24 h default) bounds the duplicate window.

## Availability and operations

- `/api/health` and `/api/health/ready` report database readiness (503 when down).
- `/api/metrics` exposes durable claim counts, settlement outcomes, and mesh state.
- Every request carries a request id and one structured log line.

## Performance

Build output for the control room:

| Bundle | Size | Gzip |
|---|---|---|
| Main app entry | 212.79 kB | 66.46 kB |
| CSS | 23.04 kB | 5.12 kB |

Benchmark evidence is in [`docs/performance.md`](performance.md): 20 concurrent duplicate uploads settle once, and 25 concurrent distinct transfers keep the ledger balanced. The settlement benchmark script is `npm run bench` in `api/`.

## Cold start

The free-tier API sleeps. The [readiness endpoint](https://mesh-pay-api.onrender.com/api/health/ready) returns 200 only when MongoDB is connected; warm the API before a live review. A sleeping API is visible in the control room as a failed first fetch with a retry action.

## Findings

- **No critical authorization or validation gap found** on the reviewed path.
- The API serves JSON only, so the disabled CSP is acceptable; the SPA is served by Vercel with its own headers.
- The operator token is a shared demo value. A real operator surface should use a signed session.
- Next step: run the settlement benchmark with a second API instance to prove the claim store holds across processes in the deployed environment.

## Verification commands

```bash
npm test
npm run build
npm run bench
```

## Live LCP check

Measured on the live site at 1440x900, warm: LCP 1.68 s - inside the 2.5 s threshold.
