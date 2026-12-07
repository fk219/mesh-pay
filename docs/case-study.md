# MeshPay — case study

**Live:** [meshpay.furqankhan.dev](https://meshpay.furqankhan.dev) · **API readiness:** [mesh-pay-api.onrender.com/api/health/ready](https://mesh-pay-api.onrender.com/api/health/ready) · **Source:** [github.com/fk219/mesh-pay](https://github.com/fk219/mesh-pay) · **CI:** [ci.yml](https://github.com/fk219/mesh-pay/actions/workflows/ci.yml)

![Architecture](architecture.svg)

| Proof | Where |
|---|---|
| Live control room | https://meshpay.furqankhan.dev |
| API readiness | https://mesh-pay-api.onrender.com/api/health/ready |
| Demo access | No login; four seeded accounts (`alice@demo`, `bob@demo`) and a public lab |
| Tests | 18 API tests + web Playwright flows; `npm test` |
| Benchmarks | 20 concurrent duplicates → 1 settlement; ledger reconciles to 0 |
| CI | https://github.com/fk219/mesh-pay/actions/workflows/ci.yml |

## Problem

A payment can arrive at several bridges at once, after a restart, or while the sender is spending the same balance somewhere else. MeshPay simulates deferred UPI settlement over a Bluetooth-style mesh and has to make the accounting correct anyway: the same ciphertext may be uploaded concurrently, the process may die between debit and credit, and an operator must be able to prove every balance matches the ledger.

## Constraints

- It is a systems and cryptography demo, not a real UPI rail; no real money moves.
- One Express API and one MongoDB deployment; no external message broker.
- The earlier Spring Boot/H2 implementation is preserved in `java-reference` for comparison.
- The public lab is a single simulated route: seal, gossip, flush, settle.
- Operator actions (reset) are gated behind a demo operator token.

## Architecture

- **Hybrid encryption:** each payment is encrypted with a fresh AES-256-GCM key; RSA-2048-OAEP wraps only that key. The wire format is `RSA key (256B) + IV (12B) + ciphertext + GCM tag (16B)`.
- **Gossip routing:** five virtual phones (four relays, one 4G bridge) copy packets and decrement a TTL per hop.
- **Exactly-once settlement:** the SHA-256 hash of the base64 ciphertext is the idempotency key. A durable `PacketClaim` row with a unique index records every attempt, including invalid packets.
- **Atomic settlement:** the claim, the transaction, both double-entry ledger entries, and both balance updates commit in one MongoDB transaction. Concurrent duplicates cannot both commit.
- **Reconciliation:** `opening + credits − debits` is compared with the stored balance; tampering reports `balanced: false` with the exact delta.
- **Durable queue:** a sharded settlement queue drains flushed packets with claim semantics, so a restart does not strand work.

## Failure handling

1. **Duplicate storm:** 20 concurrent uploads of the same ciphertext → 1 `SETTLED`, 19 `DUPLICATE_DROPPED`.
2. **Crash between debit and credit:** the transaction rolls back; no balance change, no claim.
3. **Restart replay:** the claim lives in MongoDB, not process memory.
4. **Concurrent spend:** the debit filter `balancePaise >= amount` runs inside the transaction; overdraw is impossible.
5. **Tampered packet:** GCM authentication fails before settlement; no balance change.
6. **Stale packet:** a timestamp check rejects old ciphertexts.

## Tests and evidence

- **18 API tests** in one flow suite: settle-once, duplicate storm, 20 concurrent duplicates, 25 concurrent transfers, overdraw, mid-transaction rollback, tamper, replay, operator gate, payload validation, durable queue.
- `npm test` in `api/`; `npm run build` for the control room; `npm run bench` for the settlement benchmarks.
- Web Playwright flows cover the lab, ledger, and failure labs.

## Trade-offs

- **A simulation, not a rail.** The mesh, phones, and bridges are modelled in one process. The accounting guarantees are real; the transport is not.
- **MongoDB as the only store.** No Redis, no broker — the claim and queue are Mongo rows with TTLs. Simpler to run; bounded concurrency.
- **Hybrid RSA+AES per packet.** More crypto work than a shared session key, but each packet is independently verifiable.
- **CSP disabled on the API.** The API serves JSON only; the SPA is served separately by Vercel.

## What I would change next

- Move the mesh simulator behind a configurable topology so bridges can fail mid-flight in the demo.
- Add a second API instance to prove the claim store holds across processes in the deployed environment.
- Add a load profile for 1,000 concurrent settlements and publish p95.
- Sign the operator token route with a signed session instead of a shared demo token.

## Review path

Use the [90-second walkthrough](walkthrough.md) and the [security and performance pass](security-performance.md).
