# ADR 002: Durable idempotency with a packet claim

## Context

The original duplicate guard was an in-process `Set` of ciphertext hashes. It short-circuited duplicates in one process, but it was empty after a restart and useless across instances. The unique transaction index protected settled transactions, but invalid packets (bad ciphertext, stale timestamp) left no row, so they could be reprocessed forever.

## Decision

Create a `PacketClaim` document keyed by the SHA-256 hash of the base64 ciphertext. It has a unique index. Every attempt ends in exactly one claim:

- `SETTLED` or `REJECTED` for a valid instruction.
- `INVALID` for a packet that fails before settlement.

For a valid payment, the claim is inserted **inside the settlement transaction**. If two bridges race, one transaction commits and the other gets a duplicate-key error, then reads the winner's claim and returns `DUPLICATE_DROPPED` with the original outcome and transaction id.

The in-memory set is gone. `/api/mesh/state` now reports the durable claim count.

## Consequences

- Idempotency survives process restarts and works across multiple API instances.
- The claim row also gives an audit trail for invalid attempts.
- Duplicate responses are more useful: the client sees whether the original packet settled, was rejected, or was invalid.
- The claim collection grows with unique packets. A production system would add TTL/archival retention; the demo keeps claims until reset.
- Claim insertion is part of the settlement transaction, so a crash cannot leave a `PROCESSING` claim.
