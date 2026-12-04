# MeshPay performance and correctness evidence

Measured on 30 November 2026. These are engineering measurements, not a production capacity claim.

## Environment

| Item | Value |
|---|---|
| Runtime | Node.js 22, Windows 11 |
| Database | In-process single-node MongoDB replica set (`mongodb-memory-server`) |
| Process | One API process, one database node |
| Load generator | `api/scripts/benchmark.js`, direct `ingestPacket` calls |
| Encryption | Each packet encrypted with RSA-2048-OAEP + AES-256-GCM before the timer starts |
| Metric | Wall-clock latency per settlement call, including the Mongo transaction |

The benchmark creates ten disposable accounts with ₹10,000 each and rotates five sender/receiver pairs. It drops the temporary database after the run. `BENCH_HOT=1` switches every transfer to `alice → bob` for a hot-account test.

## Throughput

### 100 transfers, concurrency 5

| Metric | Result |
|---|---:|
| Settled | 100 / 100 |
| Throughput | **50.3 settlements/s** |
| p50 | **79.68 ms** |
| p95 | **177.55 ms** |
| Max | 306.09 ms |
| Reconciliation | Balanced, 0 paise drift |

### 200 transfers, concurrency 20

| Metric | Result |
|---|---:|
| Settled | 200 / 200 |
| Throughput | **17.28 settlements/s** |
| p50 | **917.02 ms** |
| p95 | **2,665.3 ms** |
| Max | 6,390.22 ms |
| Reconciliation | Balanced, 0 paise drift |

The 20-way run is slower because every settlement is a snapshot transaction that updates two account documents. With ten accounts and twenty workers, write conflicts are common; the retry budget absorbs them, but queueing shows up as latency. At 5-way concurrency the ledger is comfortably sequential.

### 200 transfers, concurrency 20, sharded queue

`SETTLEMENT_MODE=queue` writes a durable job per packet, sharded by sender VPA,
and leases one shard to one worker at a time.

| Metric | Result |
|---|---:|
| Settled | 200 / 200 |
| Throughput | **55.23 settlements/s** |
| p50 | **355.78 ms** |
| p95 | **462.07 ms** |
| Max | 597.12 ms |
| Reconciliation | Balanced, 0 paise drift, 200 claims / 200 transactions |

The queue path is slower at the median than the inline run because every caller
waits for a durable job to be written, claimed, and processed. The tail is much
tighter: shard leases prevent the same sender from colliding with itself, so the
p95 falls from 767.82 ms inline to 462.07 ms. That is the trade-off the queue is
for, not raw throughput.

### 1,000 transfers, concurrency 20

| Metric | Result |
|---|---:|
| Settled | **1,000 / 1,000** |
| Throughput | **54.32 settlements/s** |
| p50 | **190.42 ms** |
| p95 | **1,312.11 ms** |
| Max | **2,715.70 ms** |
| Reconciliation | Balanced, 0 paise drift, 1,000 claims / 1,000 transactions |

### Atlas sample

A two-settlement smoke run against MongoDB Atlas (`atlas-6urbo1-shard-0`) recorded a p50 of **303 ms** and a p95 of **555 ms**. The sample is too small to call a benchmark; it shows the network and Atlas round-trip cost that the local run excludes. `/api/health/ready` added a 295 ms Atlas ping in the same session.

## Correctness under concurrency

The automated suite in `api/test/flow.test.js` proves the invariants:

| Scenario | Result |
|---|---|
| 20 concurrent uploads of one ciphertext | **1 SETTLED, 19 DUPLICATE_DROPPED**, one debit, one credit |
| 25 concurrent distinct transfers | All 25 SETTLED, both balances changed by exactly the expected total |
| 12 concurrent spend attempts against a ₹500 balance at ₹100 each | **5 SETTLED, 7 REJECTED**, balance ends at ₹0, never negative |
| Injected failure after the sender debit | Transaction aborts, no transaction row, no claim, balances unchanged |
| Tampered ciphertext | INVALID before any balance change |
| Duplicate after process restart | Dropped by the durable `PacketClaim` unique index, not process memory |
| Balance tampered outside the ledger | Reconciliation reports `balanced: false` and the exact delta |

## What the numbers mean

- The ledger is **atomic and conservative**. A settlement either commits the claim, the transaction, both ledger entries, and both balance updates, or none of them.
- Throughput is limited by account-level contention, not by Express. Every transfer touches two documents and uses snapshot isolation.
- The retry budget converts write conflicts into added latency. At higher concurrency, p95 grows before throughput does.
- The benchmark does not measure mesh gossip or RSA encryption; it isolates the settlement path.
- A production system would shard hot accounts, move settlement to a queue, or batch account updates. The sharded queue is now implemented behind `SETTLEMENT_MODE=queue`; it shards by sender, not by every account pair, so two senders paying the same receiver can still conflict. Batching account updates is still a documented next step.
