import { config } from './config.js';
import { assertTransactionSupport, connectDb, disconnectDb } from './db.js';
import { ensureLedgerFoundation, seedAccounts } from './ledger.js';
import { ensureQueueIndexes, startSettlementWorkers } from './settlementQueue.js';
import { createApp } from './app.js';

await connectDb(config.mongoUri);
const replicaSet = await assertTransactionSupport();
await seedAccounts();
await ensureLedgerFoundation();

let stopWorkers = null;
if (config.settlementMode === 'queue') {
  await ensureQueueIndexes();
  stopWorkers = startSettlementWorkers();
  process.stdout.write(`Settlement queue workers started across ${config.settlementShards} shards\n`);
}

const app = createApp();
const server = app.listen(config.port, () => {
  process.stdout.write(`UPI mesh API listening on ${config.port} (${replicaSet})\n`);
});

const shutdown = async () => {
  if (stopWorkers) stopWorkers();
  server.close(async () => {
    await disconnectDb();
    process.exit(0);
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
