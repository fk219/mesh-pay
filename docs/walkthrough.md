# MeshPay — 90-second walkthrough

**Demo access:** no login. The control room exposes four seeded accounts (`alice@demo` ₹15,000, `bob@demo` ₹11,000) and the public lab.

Open [meshpay.furqankhan.dev](https://meshpay.furqankhan.dev) beforehand so the free-tier API is awake. The [API readiness](https://mesh-pay-api.onrender.com/api/health/ready) endpoint tells you when it is up.

| Time | What to show | What to say |
|---|---|---|
| 0:00–0:10 | Control room | “This simulates deferred UPI settlement over a Bluetooth-style mesh. The hard part is not the encryption — it is making the accounting correct when packets arrive twice.” |
| 0:10–0:25 | Payment form → seal | “The sender encrypts a payment with a fresh AES-256-GCM key; RSA-2048-OAEP wraps only that key. One flipped ciphertext byte fails the tag.” |
| 0:25–0:40 | Mesh map → gossip → flush bridge | “Nearby phones carry the ciphertext; the first phone to reach a 4G bridge uploads it. Watch the TTL decrement per hop.” |
| 0:40–0:55 | Ledger | “The claim, the transaction, both double-entry rows, and both balance updates commit in one MongoDB transaction. Concurrent duplicates cannot both commit.” |
| 0:55–1:10 | Failure labs → duplicate + concurrent spend | “Twenty uploads of the same ciphertext settle exactly once. Twenty-five concurrent spends cannot overdraw — the debit filter runs inside the transaction.” |
| 1:10–1:25 | Live integrity check / reconciliation | “Opening plus credits minus debits is compared with the stored balance. Tamper with a balance and the delta is reported exactly.” |
| 1:25–1:30 | Close | “Every guarantee on this screen has a test behind it — that is the part I would defend in an interview.” |

## If asked for the hardest part

Exactly-once settlement. A duplicate can arrive after a restart, when no in-memory set survives. The durable `PacketClaim` row with a unique index on the ciphertext hash is inserted inside the settlement transaction, so a duplicate and a first settlement cannot both commit — proven by the 20-concurrent-duplicate test.
