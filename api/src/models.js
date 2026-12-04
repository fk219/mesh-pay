import mongoose from 'mongoose';

const accountSchema = new mongoose.Schema(
  {
    vpa: { type: String, required: true, unique: true, trim: true },
    holderName: { type: String, required: true, trim: true },
    balancePaise: { type: Number, required: true, min: 0 },
    openingBalancePaise: { type: Number, required: true, min: 0 },
    version: { type: Number, default: 0 }
  },
  { timestamps: true }
);

const transactionSchema = new mongoose.Schema(
  {
    packetHash: { type: String, required: true, unique: true, index: true },
    senderVpa: { type: String, required: true },
    receiverVpa: { type: String, required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    signedAt: { type: Date, required: true },
    settledAt: { type: Date, default: null },
    bridgeNodeId: { type: String, default: 'unknown' },
    hopCount: { type: Number, default: 0 },
    settlementMs: { type: Number, default: null },
    status: {
      type: String,
      enum: ['PENDING', 'SETTLED', 'REJECTED'],
      default: 'PENDING',
      index: true
    },
    reason: { type: String, default: null }
  },
  { timestamps: true }
);

transactionSchema.index({ createdAt: -1 });

const ledgerEntrySchema = new mongoose.Schema(
  {
    transaction: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Transaction',
      required: true,
      index: true
    },
    packetHash: { type: String, required: true, index: true },
    vpa: { type: String, required: true, index: true },
    direction: { type: String, enum: ['DEBIT', 'CREDIT'], required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    balanceAfterPaise: { type: Number, required: true }
  },
  { timestamps: true }
);

ledgerEntrySchema.index({ transaction: 1, vpa: 1, direction: 1 }, { unique: true });
ledgerEntrySchema.index({ vpa: 1, createdAt: -1 });

const packetClaimSchema = new mongoose.Schema(
  {
    packetHash: { type: String, required: true, unique: true, index: true },
    outcome: {
      type: String,
      enum: ['SETTLED', 'REJECTED', 'INVALID'],
      required: true,
      index: true
    },
    reason: { type: String, default: null },
    transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Transaction', default: null },
    senderVpa: { type: String, default: null },
    receiverVpa: { type: String, default: null },
    amountPaise: { type: Number, default: null },
    bridgeNodeId: { type: String, default: 'unknown' },
    hopCount: { type: Number, default: 0 },
    durationMs: { type: Number, default: 0 },
    expiresAt: { type: Date, default: null }
  },
  { timestamps: true }
);

packetClaimSchema.index({ createdAt: -1 });
packetClaimSchema.index({ outcome: 1, createdAt: -1 });
packetClaimSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'claim_retention_ttl' });

const settlementJobSchema = new mongoose.Schema(
  {
    packetHash: { type: String, required: true, unique: true, index: true },
    shard: { type: String, required: true, index: true },
    packet: { type: mongoose.Schema.Types.Mixed, required: true },
    bridgeNodeId: { type: String, default: 'unknown' },
    hopCount: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['QUEUED', 'PROCESSING', 'DONE', 'FAILED'],
      default: 'QUEUED',
      index: true
    },
    result: { type: mongoose.Schema.Types.Mixed, default: null },
    error: { type: String, default: '' },
    attempts: { type: Number, default: 0 },
    lockedAt: { type: Date, default: null },
    lockedBy: { type: String, default: '' },
    expiresAt: { type: Date, required: true }
  },
  { timestamps: true }
);

settlementJobSchema.index({ shard: 1, status: 1, createdAt: 1 });
settlementJobSchema.index({ status: 1, createdAt: 1 });
settlementJobSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'settlement_job_ttl' });

const settlementShardSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    lockedUntil: { type: Date, default: null },
    lockedBy: { type: String, default: '' }
  },
  { timestamps: true }
);

export const SettlementJob =
  mongoose.models.SettlementJob || mongoose.model('SettlementJob', settlementJobSchema);
export const SettlementShard =
  mongoose.models.SettlementShard || mongoose.model('SettlementShard', settlementShardSchema);

export const Account =
  mongoose.models.Account || mongoose.model('Account', accountSchema);
export const Transaction =
  mongoose.models.Transaction || mongoose.model('Transaction', transactionSchema);
export const LedgerEntry =
  mongoose.models.LedgerEntry || mongoose.model('LedgerEntry', ledgerEntrySchema);
export const PacketClaim =
  mongoose.models.PacketClaim || mongoose.model('PacketClaim', packetClaimSchema);

export const SEED_ACCOUNTS = [
  { vpa: 'alice@demo', holderName: 'Alice', balancePaise: 500000 },
  { vpa: 'bob@demo', holderName: 'Bob', balancePaise: 100000 },
  { vpa: 'carol@demo', holderName: 'Carol', balancePaise: 250000 },
  { vpa: 'dave@demo', holderName: 'Dave', balancePaise: 50000 }
].map((account) => ({
  ...account,
  openingBalancePaise: account.balancePaise
}));
