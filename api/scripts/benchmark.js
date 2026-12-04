import 'dotenv/config';
import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectDb, disconnectDb } from '../src/db.js';
import { createPacket } from '../src/demo.js';
import { getReconciliation, seedAccounts } from '../src/ledger.js';
import { config } from '../src/config.js';
import { ingestPacket } from '../src/ingest.js';
import { ensureQueueIndexes, startSettlementWorkers } from '../src/settlementQueue.js';
import { Account } from '../src/models.js';

const total = Math.max(20, Number(process.env.BENCH_TOTAL || 200));
const concurrency = Math.max(1, Number(process.env.BENCH_CONCURRENCY || 20));
const providedUri = process.env.BENCH_MONGODB_URI || process.env.MONGODB_URI;
const databaseName = `meshpay_bench_${Date.now()}`;

let mongod = null;
let mongoUri;
let source;

if (process.env.BENCH_MONGODB_URI) {
  const url = new URL(process.env.BENCH_MONGODB_URI);
  url.pathname = `/${databaseName}`;
  mongoUri = url.toString();
  source = 'provided BENCH_MONGODB_URI';
} else if (process.env.BENCH_USE_ATLAS === '1' && providedUri) {
  const url = new URL(providedUri);
  url.pathname = `/${databaseName}`;
  mongoUri = url.toString();
  source = 'Atlas MONGODB_URI';
} else {
  mongod = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' }
  });
  mongoUri = mongod.getUri(databaseName);
  source = 'local single-node replica set';
}

console.log(`Benchmark source: ${source}`);
console.log(`Benchmark database: ${databaseName}`);

await connectDb(mongoUri);
await seedAccounts({ force: true });

let stopWorkers = null;
if (config.settlementMode === 'queue') {
  await ensureQueueIndexes();
  stopWorkers = startSettlementWorkers({ intervalMs: 20 });
  console.log(`Settlement mode: queue (${config.settlementShards} shards)`);
} else {
  console.log('Settlement mode: inline');
}

const hotRow = process.env.BENCH_HOT === '1';
const benchAccounts = Array.from({ length: 10 }, (_, index) => ({
  vpa: `bench-${index}@demo`,
  holderName: `Bench ${index}`,
  balancePaise: 1_000_000,
  openingBalancePaise: 1_000_000
}));

if (!hotRow) {
  await Account.insertMany(benchAccounts);
}

const packets = Array.from({ length: total }, (_, index) => {
  const senderVpa = hotRow ? 'alice@demo' : `bench-${index % 5}@demo`;
  const receiverVpa = hotRow ? 'bob@demo' : `bench-${5 + (index % 5)}@demo`;

  return createPacket({
    senderVpa,
    receiverVpa,
    amount: 1,
    pin: '1234'
  }).packet;
});

const latencies = [];
const outcomes = { SETTLED: 0, REJECTED: 0, INVALID: 0, DUPLICATE_DROPPED: 0 };
let next = 0;
const startedAt = performance.now();

await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < packets.length) {
      const index = next;
      next += 1;
      const started = performance.now();
      const result = await ingestPacket(packets[index], `bench-bridge-${index % 5}`, 2);
      latencies.push(performance.now() - started);
      outcomes[result.outcome] = (outcomes[result.outcome] || 0) + 1;
    }
  })
);

const elapsedMs = performance.now() - startedAt;
const sorted = latencies.sort((left, right) => left - right);
const percentile = (fraction) => {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return sorted[Math.max(0, index)];
};
const reconciliation = await getReconciliation();

console.log(
  JSON.stringify(
    {
      total,
      concurrency,
      hotRow,
      settlementMode: config.settlementMode,
      elapsedMs: Math.round(elapsedMs),
      throughputPerSecond: Number((total / (elapsedMs / 1000)).toFixed(2)),
      latencyMs: {
        p50: Number(percentile(0.5).toFixed(2)),
        p95: Number(percentile(0.95).toFixed(2)),
        max: Number(sorted[sorted.length - 1].toFixed(2))
      },
      outcomes,
      reconciliation: {
        balanced: reconciliation.balanced,
        deltaPaise: reconciliation.totals.deltaPaise,
        claims: reconciliation.totals.claims,
        transactions: reconciliation.totals.transactions
      }
    },
    null,
    2
  )
);

const balanced = reconciliation.balanced;
const exactlyOnce = outcomes.SETTLED === total && reconciliation.totals.transactions === total;

if (stopWorkers) stopWorkers();
await mongoose.connection.db.dropDatabase();
await disconnectDb();
if (mongod) await mongod.stop();

if (!balanced || !exactlyOnce) {
  console.error('Benchmark invariant failed');
  process.exitCode = 1;
} else {
  console.log('Benchmark invariants passed.');
}
