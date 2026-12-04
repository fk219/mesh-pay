import mongoose from 'mongoose';
import { hashCiphertext, decryptInstruction } from './crypto.js';
import {
  Account,
  LedgerEntry,
  PacketClaim,
  SEED_ACCOUNTS,
  SettlementJob,
  SettlementShard,
  Transaction
} from './models.js';
import { config } from './config.js';
import { mesh } from './mesh.js';

const PAYMENT_OUTCOMES = new Set(['SETTLED', 'REJECTED', 'INVALID']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const serializeAccount = (account) => ({
  vpa: account.vpa,
  holderName: account.holderName,
  balancePaise: account.balancePaise,
  balance: (account.balancePaise / 100).toFixed(2),
  openingBalancePaise: account.openingBalancePaise,
  version: account.version
});

export const serializeTransaction = (tx) => ({
  id: tx._id.toString(),
  packetHash: tx.packetHash,
  packetHashShort: tx.packetHash.slice(0, 12),
  senderVpa: tx.senderVpa,
  receiverVpa: tx.receiverVpa,
  amountPaise: tx.amountPaise,
  amount: (tx.amountPaise / 100).toFixed(2),
  signedAt: tx.signedAt,
  settledAt: tx.settledAt,
  bridgeNodeId: tx.bridgeNodeId,
  hopCount: tx.hopCount,
  settlementMs: tx.settlementMs,
  status: tx.status,
  reason: tx.reason
});

const duplicate = (claim) => ({
  outcome: 'DUPLICATE_DROPPED',
  packetHash: claim.packetHash,
  duplicate: true,
  originalOutcome: claim.outcome,
  reason: claim.reason || null,
  transactionId: claim.transactionId ? claim.transactionId.toString() : null
});

const invalid = (packetHash, reason) => ({
  outcome: 'INVALID',
  packetHash,
  reason
});

const isDuplicateKey = (error) => error?.code === 11000 || error?.code === 11001;

const claimExpiresAt = () =>
  new Date(Date.now() + Math.max(60, config.idempotencyTtlSeconds) * 1000);

const maybeFail = (point) => {
  if (config.nodeEnv !== 'production' && config.failpoint === point) {
    throw new Error(`Injected failure: ${point}`);
  }
};

export async function ensureIndexes() {
  await Promise.all([
    Account.init(),
    Transaction.init(),
    LedgerEntry.init(),
    PacketClaim.init(),
    SettlementJob.init(),
    SettlementShard.init()
  ]);

  // Claims written before retention existed get a TTL based on their creation
  // time. The TTL monitor then expires them; it never shortens the duplicate
  // window of a fresh claim.
  await PacketClaim.updateMany({ expiresAt: null }, [
    {
      $set: {
        expiresAt: {
          $add: ['$createdAt', Math.max(60, config.idempotencyTtlSeconds) * 1000]
        }
      }
    }
  ]);
}

export async function seedAccounts({ force = false } = {}) {
  await ensureIndexes();

  if (force) {
    await Promise.all([
      Account.deleteMany({}),
      Transaction.deleteMany({}),
      LedgerEntry.deleteMany({}),
      PacketClaim.deleteMany({})
    ]);
  }

  const count = await Account.countDocuments();
  if (count === 0) {
    await Account.insertMany(SEED_ACCOUNTS);
  }
}

/**
 * One-time migration for databases created before the ledger existed.
 * Backfilled entries use the current balance as the snapshot, not the
 * historical balance. Reconciliation flags any transaction without entries.
 */
export async function ensureLedgerFoundation() {
  await ensureIndexes();

  const settled = await Transaction.find({ status: 'SETTLED' }).lean();
  for (const tx of settled) {
    const exists = await LedgerEntry.exists({ transaction: tx._id });
    if (exists) continue;

    const [sender, receiver] = await Promise.all([
      Account.findOne({ vpa: tx.senderVpa }).lean(),
      Account.findOne({ vpa: tx.receiverVpa }).lean()
    ]);
    if (!sender || !receiver) continue;

    await LedgerEntry.insertMany(
      [
        {
          transaction: tx._id,
          packetHash: tx.packetHash,
          vpa: tx.senderVpa,
          direction: 'DEBIT',
          amountPaise: tx.amountPaise,
          balanceAfterPaise: sender.balancePaise
        },
        {
          transaction: tx._id,
          packetHash: tx.packetHash,
          vpa: tx.receiverVpa,
          direction: 'CREDIT',
          amountPaise: tx.amountPaise,
          balanceAfterPaise: receiver.balancePaise
        }
      ],
      { ordered: false }
    ).catch((error) => {
      if (!isDuplicateKey(error)) throw error;
    });
  }

  const accounts = await Account.find({
    $or: [{ openingBalancePaise: { $exists: false } }, { openingBalancePaise: null }]
  }).lean();

  for (const account of accounts) {
    const [debits, credits] = await Promise.all([
      Transaction.aggregate([
        { $match: { senderVpa: account.vpa, status: 'SETTLED' } },
        { $group: { _id: null, total: { $sum: '$amountPaise' } } }
      ]),
      Transaction.aggregate([
        { $match: { receiverVpa: account.vpa, status: 'SETTLED' } },
        { $group: { _id: null, total: { $sum: '$amountPaise' } } }
      ])
    ]);

    const net = (credits[0]?.total || 0) - (debits[0]?.total || 0);
    await Account.updateOne(
      { _id: account._id },
      { $set: { openingBalancePaise: Math.max(0, account.balancePaise - net) } }
    );
  }
}

export async function resetDemo() {
  mesh.reset();
  await Promise.all([
    Transaction.deleteMany({}),
    LedgerEntry.deleteMany({}),
    PacketClaim.deleteMany({}),
    SettlementJob.deleteMany({}),
    SettlementShard.updateMany({}, { $set: { lockedUntil: null, lockedBy: '' } }),
    Account.deleteMany({})
  ]);
  await Account.insertMany(SEED_ACCOUNTS);
}

export async function listAccounts() {
  const accounts = await Account.find({}).sort({ holderName: 1 }).lean();
  return accounts.map(serializeAccount);
}

export async function listTransactions(limit = 50) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const items = await Transaction.find({}).sort({ createdAt: -1 }).limit(safeLimit).lean();
  return items.map(serializeTransaction);
}

export async function packetClaimCount() {
  return PacketClaim.estimatedDocumentCount();
}

async function findClaim(packetHash, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const claim = await PacketClaim.findOne({ packetHash }).lean();
    if (claim) return claim;
    await sleep(20 * (attempt + 1));
  }
  return null;
}

async function recordInvalid(packetHash, reason, bridgeNodeId, hopCount, durationMs) {
  try {
    await PacketClaim.create({
      packetHash,
      outcome: 'INVALID',
      reason,
      bridgeNodeId,
      hopCount,
      durationMs,
      expiresAt: claimExpiresAt()
    });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const claim = await findClaim(packetHash);
    if (claim) return duplicate(claim);
  }

  return invalid(packetHash, reason);
}

class SettlementBusyError extends Error {
  constructor() {
    super('Settlement is busy after repeated write conflicts. Retry the packet.');
    this.name = 'SettlementBusyError';
    this.statusCode = 503;
  }
}

const isTransientTransactionError = (error) => {
  const labels = error?.errorLabels || [];
  return (
    error?.code === 112 ||
    error?.codeName === 'WriteConflict' ||
    error?.name === 'MongoNetworkError' ||
    ['ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(error?.code) ||
    labels.includes('TransientTransactionError') ||
    labels.includes('UnknownTransactionCommitResult') ||
    labels.includes('RetryableWriteError')
  );
};

async function settle(instruction, packetHash, bridgeNodeId, hopCount) {
  const started = Date.now();
  const amountPaise = Number(instruction.amountPaise);

  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    return recordInvalid(packetHash, 'invalid_amount', bridgeNodeId, hopCount, Date.now() - started);
  }
  if (instruction.senderVpa === instruction.receiverVpa) {
    return recordInvalid(packetHash, 'same_account', bridgeNodeId, hopCount, Date.now() - started);
  }

  const transactionId = new mongoose.Types.ObjectId();

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const session = await mongoose.startSession();
    try {
      let outcome;

      await session.withTransaction(
      async () => {
        const [tx] = await Transaction.create(
          [
            {
              _id: transactionId,
              packetHash,
              senderVpa: instruction.senderVpa,
              receiverVpa: instruction.receiverVpa,
              amountPaise,
              signedAt: new Date(instruction.signedAt),
              bridgeNodeId,
              hopCount,
              status: 'PENDING'
            }
          ],
          { session }
        );

        const [sender, receiver] = await Promise.all([
          Account.findOne({ vpa: instruction.senderVpa }).session(session),
          Account.findOne({ vpa: instruction.receiverVpa }).session(session)
        ]);

        const reject = async (reason) => {
          tx.status = 'REJECTED';
          tx.reason = reason;
          tx.settledAt = new Date();
          tx.settlementMs = Date.now() - started;
          await tx.save({ session });
          await PacketClaim.create(
            [
              {
                packetHash,
                outcome: 'REJECTED',
                reason,
                transactionId: tx._id,
                senderVpa: tx.senderVpa,
                receiverVpa: tx.receiverVpa,
                amountPaise,
                bridgeNodeId,
                hopCount,
                durationMs: Date.now() - started,
                expiresAt: claimExpiresAt()
              }
            ],
            { session }
          );
          outcome = {
            outcome: 'REJECTED',
            packetHash,
            reason,
            transactionId: tx._id.toString()
          };
        };

        if (!sender) return reject('unknown_sender');
        if (sender.balancePaise < amountPaise) return reject('insufficient_funds');
        if (!receiver) return reject('unknown_receiver');

        const debited = await Account.findOneAndUpdate(
          { vpa: sender.vpa, balancePaise: { $gte: amountPaise } },
          { $inc: { balancePaise: -amountPaise, version: 1 } },
          { new: true, session }
        );

        if (!debited) return reject('insufficient_funds');

        maybeFail('after_debit');

        const credited = await Account.findOneAndUpdate(
          { vpa: receiver.vpa },
          { $inc: { balancePaise: amountPaise, version: 1 } },
          { new: true, session }
        );

        if (!credited) throw new Error('receiver_disappeared');

        await LedgerEntry.create(
          [
            {
              transaction: tx._id,
              packetHash,
              vpa: debited.vpa,
              direction: 'DEBIT',
              amountPaise,
              balanceAfterPaise: debited.balancePaise
            },
            {
              transaction: tx._id,
              packetHash,
              vpa: credited.vpa,
              direction: 'CREDIT',
              amountPaise,
              balanceAfterPaise: credited.balancePaise
            }
          ],
          { session, ordered: true }
        );

        maybeFail('before_commit');

        tx.status = 'SETTLED';
        tx.settledAt = new Date();
        tx.settlementMs = Date.now() - started;
        await tx.save({ session });

        await PacketClaim.create(
          [
            {
              packetHash,
              outcome: 'SETTLED',
              transactionId: tx._id,
              senderVpa: tx.senderVpa,
              receiverVpa: tx.receiverVpa,
              amountPaise,
              bridgeNodeId,
              hopCount,
              durationMs: Date.now() - started,
              expiresAt: claimExpiresAt()
            }
          ],
          { session }
        );

        outcome = {
          outcome: 'SETTLED',
          packetHash,
          transactionId: tx._id.toString()
        };
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' }
      }
    );

      return outcome;
    } catch (error) {
      if (isDuplicateKey(error)) {
        const claim = await findClaim(packetHash);
        if (claim) return duplicate(claim);
        return {
          outcome: 'DUPLICATE_DROPPED',
          packetHash,
          duplicate: true,
          originalOutcome: 'UNKNOWN',
          reason: 'concurrent_duplicate'
        };
      }

      if (isTransientTransactionError(error) && attempt < 4) {
        await sleep(80 * 2 ** (attempt - 1) + Math.random() * 40);
        continue;
      }

      throw error;
    } finally {
      await session.endSession();
    }
  }

  throw new SettlementBusyError();
}

export function inspectPacket(packet, bridgeNodeId = 'unknown', hopCount = 0) {
  if (!packet?.ciphertext) {
    return { ok: false, reason: 'missing_ciphertext', packetHash: '?' };
  }

  const packetHash = hashCiphertext(packet.ciphertext);

  let instruction;
  try {
    instruction = decryptInstruction(packet.ciphertext);
  } catch {
    return { ok: false, reason: 'decryption_failed', packetHash };
  }

  const ageSeconds = (Date.now() - Number(instruction.signedAt)) / 1000;
  if (!Number.isFinite(ageSeconds)) {
    return { ok: false, reason: 'invalid_timestamp', packetHash };
  }
  if (ageSeconds > config.packetMaxAgeSeconds) {
    return { ok: false, reason: 'stale_packet', packetHash };
  }
  if (ageSeconds < -300) {
    return { ok: false, reason: 'future_dated', packetHash };
  }

  return { ok: true, packetHash, instruction, bridgeNodeId, hopCount };
}

export async function ingestPacket(packet, bridgeNodeId = 'unknown', hopCount = 0) {
  const started = Date.now();
  const inspected = inspectPacket(packet, bridgeNodeId, hopCount);

  if (!inspected.ok) {
    return recordInvalid(
      inspected.packetHash,
      inspected.reason,
      bridgeNodeId,
      hopCount,
      Date.now() - started
    );
  }

  return settle(inspected.instruction, inspected.packetHash, bridgeNodeId, hopCount);
}

export async function getReconciliation() {
  const accounts = await Account.find({}).sort({ vpa: 1 }).lean();
  const entryTotals = await LedgerEntry.aggregate([
    {
      $group: {
        _id: { vpa: '$vpa', direction: '$direction' },
        total: { $sum: '$amountPaise' }
      }
    }
  ]);

  const totals = new Map();
  for (const row of entryTotals) {
    const current = totals.get(row._id.vpa) || { debit: 0, credit: 0 };
    current[row._id.direction.toLowerCase()] = row.total;
    totals.set(row._id.vpa, current);
  }

  const accountsReport = accounts.map((account) => {
    const entry = totals.get(account.vpa) || { debit: 0, credit: 0 };
    const expected = account.openingBalancePaise - entry.debit + entry.credit;
    return {
      vpa: account.vpa,
      openingBalancePaise: account.openingBalancePaise,
      debitsPaise: entry.debit,
      creditsPaise: entry.credit,
      expectedBalancePaise: expected,
      actualBalancePaise: account.balancePaise,
      deltaPaise: account.balancePaise - expected,
      version: account.version
    };
  });

  const [missingEntries, pending, transactionCount, claimCount] = await Promise.all([
    Transaction.aggregate([
      { $match: { status: 'SETTLED' } },
      {
        $lookup: {
          from: 'ledgerentries',
          localField: '_id',
          foreignField: 'transaction',
          as: 'entries'
        }
      },
      { $match: { entries: { $size: 0 } } },
      { $count: 'count' }
    ]),
    Transaction.countDocuments({ status: 'PENDING' }),
    Transaction.countDocuments({}),
    PacketClaim.countDocuments({})
  ]);

  const missing = missingEntries[0]?.count || 0;
  const totalOpening = accountsReport.reduce((sum, row) => sum + row.openingBalancePaise, 0);
  const totalActual = accountsReport.reduce((sum, row) => sum + row.actualBalancePaise, 0);

  return {
    balanced:
      missing === 0 &&
      pending === 0 &&
      accountsReport.every((row) => row.deltaPaise === 0),
    checkedAt: new Date().toISOString(),
    totals: {
      accounts: accountsReport.length,
      transactions: transactionCount,
      claims: claimCount,
      missingLedgerEntries: missing,
      pendingTransactions: pending,
      openingBalancePaise: totalOpening,
      actualBalancePaise: totalActual,
      deltaPaise: totalActual - totalOpening
    },
    accounts: accountsReport
  };
}

export async function getMetrics() {
  const [outcomes, durations, reconciliation] = await Promise.all([
    PacketClaim.aggregate([{ $group: { _id: '$outcome', count: { $sum: 1 } } }]),
    PacketClaim.find({ durationMs: { $gt: 0 } })
      .sort({ createdAt: -1 })
      .limit(500)
      .select('durationMs')
      .lean(),
    getReconciliation()
  ]);

  const counts = Object.fromEntries(outcomes.map((row) => [row._id, row.count]));
  const sorted = durations.map((row) => row.durationMs).sort((a, b) => a - b);
  const percentile = (fraction) => {
    if (sorted.length === 0) return 0;
    const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
    return sorted[Math.max(0, index)];
  };

  return {
    outcomes: {
      settled: counts.SETTLED || 0,
      rejected: counts.REJECTED || 0,
      invalid: counts.INVALID || 0,
      total: Object.values(counts).reduce((sum, value) => sum + value, 0)
    },
    latencyMs: {
      samples: sorted.length,
      p50: percentile(0.5),
      p95: percentile(0.95),
      max: sorted[sorted.length - 1] || 0
    },
    reconciliation: {
      balanced: reconciliation.balanced,
      checkedAt: reconciliation.checkedAt,
      deltaPaise: reconciliation.totals.deltaPaise,
      missingLedgerEntries: reconciliation.totals.missingLedgerEntries
    }
  };
}

export { PAYMENT_OUTCOMES };
