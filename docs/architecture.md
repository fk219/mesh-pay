# MeshPay architecture

## Goal

MeshPay explores one hard question: **how do you settle a payment exactly once when the instruction travels through an unreliable, store-and-forward mesh and can arrive at several bridges at the same time?**

The demo is a simulation. No real UPI rail, bank core, or money is involved. The engineering target is a ledger whose invariants survive duplicate delivery, process failure, concurrent spenders, and an independent reconciliation check.

## System shape

```
React control room (Vercel)
   │ POST /api/demo/send          encrypt + inject
   │ POST /api/mesh/gossip        copy ciphertext between virtual phones
   │ POST /api/mesh/flush         every 4G bridge uploads its copies
   ▼
Express API (Render)
   │ helmet, CORS, JSON cap
   │ request id + one JSON log line
   │ rate limits (120/min API, 30/min lab, 15/min reset)
   ├─ crypto.js     RSA-2048-OAEP wraps a fresh AES-256-GCM key
   ├─ mesh.js       five devices, TTL gossip, bridge uploads
   └─ ledger.js     claim + transaction + double-entry settlement
          │
          ▼
MongoDB Atlas replica set
   ├─ accounts
   ├─ transactions
   ├─ ledgerentries
   └─ packetclaims
```

The browser never holds a private key. The API generates an RSA key pair per process and publishes the public key at `/api/server-key`. That is a demo key lifecycle, not a production HSM design.

## Data model

| Collection | Purpose | Important indexes |
|---|---|---|
| `accounts` | VPA, holder, current balance, opening balance, version | `vpa` unique |
| `transactions` | One row per packet instruction, status and settlement metrics | `packetHash` unique, `createdAt` desc, `status` |
| `ledgerentries` | One debit and one credit per settled transaction | `(transaction, vpa, direction)` unique, `vpa + createdAt` |
| `packetclaims` | One row per unique ciphertext attempt, including invalid packets | `packetHash` unique, `outcome + createdAt` |

### Why both a transaction and a claim?

The transaction is the accounting record. The claim is the idempotency record. A valid packet gets both. An invalid packet gets only a claim, because there is no amount or counterparty to post. Keeping them separate means an invalid ciphertext is still remembered and cannot be reprocessed forever.

## Settlement path

`POST /api/bridge/ingest` (and the mesh flush) call `ingestPacket`:

1. Hash the base64 ciphertext with SHA-256.
2. Decrypt the AES key with RSA-OAEP, then authenticate/decrypt with AES-256-GCM.
3. Check the instruction timestamp against `PACKET_MAX_AGE_SECONDS` and a five-minute future skew.
4. Reject malformed amounts or same-account transfers as `INVALID` claims.
5. Start a MongoDB session and run one transaction:
   - insert the transaction row with a fixed `_id`;
   - read sender and receiver;
   - reject without balance changes if either is missing or funds are short;
   - debit the sender with a `balancePaise >= amount` guard;
   - credit the receiver;
   - insert the two ledger entries with balance snapshots;
   - mark the transaction `SETTLED`;
   - insert the unique packet claim.
6. Commit with snapshot read concern and majority write concern.
7. Return `SETTLED`, `REJECTED`, `DUPLICATE_DROPPED`, or `INVALID`.

Concurrent duplicates cannot both commit: the claim's unique index and the transaction's unique index both cover the packet hash. The loser aborts, reads the winner's claim, and returns the original outcome.

## Failure model

| Failure | Behaviour |
|---|---|
| Crash after debit, before commit | Transaction aborts. No balance change, no claim, no transaction. |
| Two bridges upload the same packet | One commits; the other returns `DUPLICATE_DROPPED` with the original outcome. |
| Invalid ciphertext | `INVALID` claim is written; later copies are duplicates. |
| Sender has insufficient funds | `REJECTED` transaction + claim, no balance change. |
| Receiver disappears between read and credit | The transaction throws and aborts; the sender debit is rolled back. |
| Write conflict under load | Application retries transient errors with backoff; after four attempts returns `503` for a client retry. |
| MongoDB standalone | The API refuses to start; transactions need a replica set. |
| Balance edited outside the ledger | Reconciliation reports the account and delta. |

`FAILPOINT=after_debit` and `FAILPOINT=before_commit` exist for tests only, and are ignored when `NODE_ENV=production`.

## Reconciliation

`GET /api/reconciliation` computes, for every account:

```
expected = openingBalancePaise - debits + credits
delta     = actualBalancePaise - expected
```

It also reports settled transactions with no ledger entries, pending transactions, claim count, and total opening vs actual balance. `balanced` is true only when every delta is zero and there are no missing or pending rows.

`GET /api/metrics` adds outcome counts, settlement p50/p95/max, and the latest reconciliation status. `GET /api/health/ready` checks the database ping and that the deployment is a replica set, because transactions are required.

## Security boundaries

- The operator token gates only reset actions. The lab routes are public and rate-limited, because this is a demo.
- The RSA private key is generated at process start and lost on restart. The README states this rather than pretending it is a KMS.
- Ciphertext is authenticated; a single flipped byte fails the GCM tag.
- The PIN is hashed into the instruction but never verified against a bank. It is demo data.
- The API does not store raw network payloads or card data.

## Limits

- The mesh is simulated in software; BLE discovery, background execution, and battery behaviour are out of scope.
- Offline double-spend is possible until settlement. The receiver cannot check funds offline; the second settlement is rejected when it reaches the ledger.
- Re-encrypting the same economic instruction produces a new ciphertext hash and is treated as a new packet.
- Claims and transactions have no TTL. A production ledger needs retention/archival.
- The throughput numbers are from a single local replica-set node. See `performance.md`.
