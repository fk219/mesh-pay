# ADR 001: Atomic settlement with MongoDB transactions

## Context

The first ledger created a `PENDING` transaction, debited the sender, credited the receiver, and then marked the transaction `SETTLED`. Each step was a separate write. A process crash between the debit and the credit would leave money missing and a transaction stuck in `PENDING`. A receiver update failure had a manual rollback that could also fail.

The demo cannot excuse that: a payment ledger that can lose money on a crash is not a payment ledger.

## Decision

Wrap the entire settlement in a MongoDB multi-document transaction:

1. Insert the transaction row with a fixed `_id`.
2. Read sender and receiver in the session.
3. Debit the sender with a `balancePaise >= amount` guard.
4. Credit the receiver.
5. Insert the debit and credit `LedgerEntry` rows with balance snapshots.
6. Mark the transaction `SETTLED`.
7. Insert the unique `PacketClaim`.

The transaction uses `readConcern: snapshot` and `writeConcern: majority`. A failpoint after the debit proves that throwing before commit leaves no balance change, no transaction, and no claim.

Rejections (unknown sender, insufficient funds, unknown receiver) are committed as `REJECTED` transaction plus claim rows without balance changes, so the audit trail still exists.

## Consequences

- Settlement requires a MongoDB replica set. The API checks `hello.setName` at boot and fails fast on standalone MongoDB. Atlas and the test replica set satisfy this.
- A settlement is slower than a single-document update. The measured cost is in `docs/performance.md`.
- A write conflict is expected under contention. The application retries transient transaction errors with backoff and returns `503` if the budget is exhausted.
- The transaction `_id` is generated outside the callback so a retry cannot create a second transaction with a different id.
