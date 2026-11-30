# ADR 003: Double-entry ledger rows and reconciliation

## Context

Account balances were the only record of value movement. If an update was wrong, duplicated, or applied outside the API, there was no independent way to detect it. "The balance looks right" is not a reconciliation strategy.

## Decision

Every settled transaction writes two `LedgerEntry` rows in the same MongoDB transaction:

- `DEBIT` on the sender, with the balance after the debit.
- `CREDIT` on the receiver, with the balance after the credit.

`(transaction, vpa, direction)` is unique. Accounts store `openingBalancePaise`, so the expected balance is:

```
opening + credits - debits
```

`GET /api/reconciliation` compares that expected value with the stored balance for every account, counts settled transactions without entries, and counts pending transactions. `balanced` is true only when every delta is zero and there are no pending or missing rows.

A one-time boot migration backfills entries for pre-ledger settled transactions and sets an opening balance for legacy accounts. Backfilled entries use the current balance as the snapshot, not the historical balance; the endpoint flags any transaction that still has no entries.

## Consequences

- A drifted balance is visible as a specific account and delta, not a vague system error.
- The database now stores three related collections (`transactions`, `ledgerentries`, `packetclaims`), all keyed by the same packet hash.
- The reconciliation query is heavier than reading account documents. It is an operator endpoint, not part of the settlement path.
- The migration is approximate for historical snapshots. A production migration would rebuild from an immutable event log instead.
