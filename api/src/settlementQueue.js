import { createHash } from 'node:crypto';
import { config } from './config.js';
import { SettlementJob, SettlementShard } from './models.js';
import { ingestPacket as ingestInline, inspectPacket } from './ledger.js';

const WORKER_ID = `${process.pid}:${Math.random().toString(36).slice(2, 10)}`;
const POLL_MS = 15;

const shardIds = () =>
  Array.from({ length: config.settlementShards }, (_, index) => `s${String(index).padStart(2, '0')}`);

export async function ensureQueueIndexes() {
  await Promise.all([SettlementJob.init(), SettlementShard.init()]);
  await SettlementShard.bulkWrite(
    shardIds().map((_id) => ({
      updateOne: {
        filter: { _id },
        update: { $setOnInsert: { lockedUntil: null, lockedBy: '' } },
        upsert: true
      }
    })),
    { ordered: false }
  );
}

const shardFor = (senderVpa) => {
  const digest = createHash('sha256').update(String(senderVpa)).digest();
  return shardIds()[digest.readUInt32BE(0) % config.settlementShards];
};

const jobExpiry = () => new Date(Date.now() + Math.max(300, config.idempotencyTtlSeconds) * 1000);

const duplicate = (result) => ({
  outcome: 'DUPLICATE_DROPPED',
  packetHash: result.packetHash,
  duplicate: true,
  originalOutcome: result.outcome,
  reason: result.reason || null,
  transactionId: result.transactionId || null
});

const firstResult = (result) => {
  if (result?.outcome !== 'DUPLICATE_DROPPED') return result;
  return {
    outcome: result.originalOutcome || 'SETTLED',
    packetHash: result.packetHash,
    transactionId: result.transactionId || null,
    recovered: true
  };
};

async function waitForJob(jobId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await SettlementJob.findById(jobId).lean();
    if (job?.status === 'DONE' || job?.status === 'FAILED') return job;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return null;
}

const busy = () => {
  const error = new Error('Settlement queue is busy. Retry the packet.');
  error.statusCode = 503;
  return error;
};

/**
 * Queue-backed ingest. The HTTP caller still gets the settlement outcome, but
 * the work is durable first: a crash cannot lose an accepted packet, and
 * workers lease one shard at a time so same-sender settlements run in order.
 */
export async function enqueueAndWait(packet, bridgeNodeId = 'unknown', hopCount = 0) {
  const inspected = inspectPacket(packet, bridgeNodeId, hopCount);
  if (!inspected.ok) return ingestInline(packet, bridgeNodeId, hopCount);

  let existed = false;
  let job = await SettlementJob.findOne({ packetHash: inspected.packetHash });

  if (!job) {
    try {
      job = await SettlementJob.create({
        packetHash: inspected.packetHash,
        shard: shardFor(inspected.instruction.senderVpa),
        packet,
        bridgeNodeId,
        hopCount,
        status: 'QUEUED',
        expiresAt: jobExpiry()
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      existed = true;
      job = await SettlementJob.findOne({ packetHash: inspected.packetHash });
    }
  } else {
    existed = true;
  }

  if (!job) throw busy();

  if (job.status === 'DONE') {
    return existed ? duplicate(job.result) : firstResult(job.result);
  }
  if (job.status === 'FAILED') {
    const error = new Error(job.error || 'Settlement job failed');
    error.statusCode = 503;
    throw error;
  }

  const finished = await waitForJob(job._id, config.settlementWaitMs);
  if (!finished) throw busy();
  if (finished.status === 'FAILED') {
    const error = new Error(finished.error || 'Settlement job failed');
    error.statusCode = 503;
    throw error;
  }

  return existed ? duplicate(finished.result) : firstResult(finished.result);
}

async function claimShard(shard, now) {
  const lockedUntil = new Date(now.getTime() + config.settlementLeaseMs);
  return SettlementShard.findOneAndUpdate(
    {
      _id: shard,
      $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }]
    },
    { $set: { lockedUntil, lockedBy: WORKER_ID } },
    { new: true }
  );
}

async function releaseShard(shard) {
  await SettlementShard.updateOne(
    { _id: shard, lockedBy: WORKER_ID },
    { $set: { lockedUntil: new Date(0), lockedBy: '' } }
  );
}

async function claimJob(shard) {
  return SettlementJob.findOneAndUpdate(
    { shard, status: 'QUEUED' },
    { $set: { status: 'PROCESSING', lockedAt: new Date(), lockedBy: WORKER_ID } },
    { sort: { createdAt: 1 }, new: true }
  );
}

async function processShard(shard) {
  const now = new Date();
  if (!(await claimShard(shard, now))) return 0;

  // A worker that died mid-job leaves a PROCESSING row. Once its lease is
  // stale, put it back so the next lease holder can finish it.
  await SettlementJob.updateMany(
    {
      shard,
      status: 'PROCESSING',
      lockedAt: { $lte: new Date(now.getTime() - config.settlementLeaseMs) }
    },
    { $set: { status: 'QUEUED', lockedAt: null, lockedBy: '' } }
  );

  let processed = 0;
  try {
    for (let index = 0; index < 8; index += 1) {
      const job = await claimJob(shard);
      if (!job) break;

      try {
        const result = await ingestInline(job.packet, job.bridgeNodeId, job.hopCount);
        await SettlementJob.updateOne(
          { _id: job._id },
          { $set: { status: 'DONE', result, error: '', lockedAt: null, lockedBy: '' } }
        );
      } catch (error) {
        const attempts = job.attempts + 1;
        const failed = attempts >= config.settlementMaxAttempts;
        await SettlementJob.updateOne(
          { _id: job._id },
          {
            $set: {
              status: failed ? 'FAILED' : 'QUEUED',
              attempts,
              error: String(error?.message || error).slice(0, 500),
              lockedAt: null,
              lockedBy: ''
            }
          }
        );
      }
      processed += 1;
    }
  } finally {
    await releaseShard(shard);
  }

  return processed;
}

async function tick() {
  const shards = await SettlementShard.find({}).select('_id').lean();
  await Promise.all(shards.map((row) => processShard(row._id)));
}

export function startSettlementWorkers({ intervalMs = 50 } = {}) {
  let running = false;
  let stopped = false;

  const run = async () => {
    if (running || stopped) return;
    running = true;
    try {
      await tick();
    } catch (error) {
      process.stderr.write(`[settlement-queue] ${error?.message || error}\n`);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(run, intervalMs);
  timer.unref();
  void run();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export async function queueStats() {
  const [queued, processing, done, failed, shards] = await Promise.all([
    SettlementJob.countDocuments({ status: 'QUEUED' }),
    SettlementJob.countDocuments({ status: 'PROCESSING' }),
    SettlementJob.countDocuments({ status: 'DONE' }),
    SettlementJob.countDocuments({ status: 'FAILED' }),
    SettlementShard.countDocuments({})
  ]);
  return { queued, processing, done, failed, shards };
}
