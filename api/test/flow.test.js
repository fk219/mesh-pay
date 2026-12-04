import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

let mongod;
let app;
let db;
let ledger;
let demo;
let config;
let ingest;
let queue;

const accountsFor = async () => {
  const accounts = await request(app).get('/api/accounts');
  return Object.fromEntries(accounts.body.items.map((account) => [account.vpa, account]));
};

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' }
  });
  db = await import('../src/db.js');
  await db.connectDb(mongod.getUri('meshpay_test'));
  ledger = await import('../src/ledger.js');
  demo = await import('../src/demo.js');
  config = (await import('../src/config.js')).config;
  ingest = await import('../src/ingest.js');
  queue = await import('../src/settlementQueue.js');
  await ledger.seedAccounts({ force: true });
  const { createApp } = await import('../src/app.js');
  app = createApp();
}, 180000);

beforeEach(async () => {
  config.failpoint = '';
  await ledger.resetDemo();
}, 30000);

afterAll(async () => {
  await db.disconnectDb();
  await mongod.stop();
}, 30000);

describe('UPI mesh API', () => {
  it('serves health, readiness and seeded accounts', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);

    const ready = await request(app).get('/api/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.transactions).toBe(true);

    const accounts = await request(app).get('/api/accounts');
    expect(accounts.status).toBe(200);
    expect(accounts.body.items).toHaveLength(4);
    expect(accounts.body.items.find((a) => a.vpa === 'alice@demo').balance).toBe('5000.00');
  });

  it('settles once after gossip and bridge flush', async () => {
    const send = await request(app)
      .post('/api/demo/send')
      .send({ senderVpa: 'alice@demo', receiverVpa: 'bob@demo', amount: 150, pin: '1234' });
    expect(send.status).toBe(200);

    await request(app).post('/api/mesh/gossip');
    await request(app).post('/api/mesh/gossip');
    const flush = await request(app).post('/api/mesh/flush');

    expect(flush.status).toBe(200);
    expect(flush.body.results.filter((r) => r.outcome === 'SETTLED')).toHaveLength(1);

    const accounts = await accountsFor();
    expect(accounts['alice@demo'].balance).toBe('4850.00');
    expect(accounts['bob@demo'].balance).toBe('1150.00');

    const transactions = await request(app).get('/api/transactions');
    expect(transactions.body.items[0].status).toBe('SETTLED');
    expect(transactions.body.items[0].amount).toBe('150.00');
  });

  it('writes both ledger entries and reconciles to zero', async () => {
    const { packet } = demo.createPacket({
      senderVpa: 'alice@demo',
      receiverVpa: 'bob@demo',
      amount: 25,
      pin: '1234'
    });
    const result = await ledger.ingestPacket(packet, 'bridge-a', 1);
    expect(result.outcome).toBe('SETTLED');

    const reconciliation = await request(app).get('/api/reconciliation');
    expect(reconciliation.status).toBe(200);
    expect(reconciliation.body.balanced).toBe(true);
    expect(reconciliation.body.totals.missingLedgerEntries).toBe(0);
    expect(reconciliation.body.totals.claims).toBe(1);

    const alice = reconciliation.body.accounts.find((row) => row.vpa === 'alice@demo');
    expect(alice.debitsPaise).toBe(2500);
    expect(alice.expectedBalancePaise).toBe(alice.actualBalancePaise);
  });

  it('drops a duplicate storm after the first settlement', async () => {
    await request(app)
      .post('/api/demo/send')
      .send({ senderVpa: 'alice@demo', receiverVpa: 'bob@demo', amount: 20, pin: '1234' });
    await request(app).post('/api/mesh/gossip');
    await request(app).post('/api/mesh/gossip');

    const first = await request(app).post('/api/mesh/flush');
    expect(first.body.results.some((r) => r.outcome === 'SETTLED')).toBe(true);

    const second = await request(app).post('/api/mesh/flush');
    expect(second.body.results.every((r) => r.outcome === 'DUPLICATE_DROPPED')).toBe(true);

    const accounts = await accountsFor();
    expect(accounts['bob@demo'].balance).toBe('1020.00');
  });

  it('settles exactly once under 20 concurrent duplicate uploads', async () => {
    const { packet } = demo.createPacket({
      senderVpa: 'alice@demo',
      receiverVpa: 'bob@demo',
      amount: 10,
      pin: '1234'
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        ledger.ingestPacket(packet, `bridge-${index}`, 2)
      )
    );

    expect(results.filter((result) => result.outcome === 'SETTLED')).toHaveLength(1);
    expect(results.filter((result) => result.outcome === 'DUPLICATE_DROPPED')).toHaveLength(19);

    const accounts = await accountsFor();
    expect(accounts['alice@demo'].balance).toBe('4990.00');
    expect(accounts['bob@demo'].balance).toBe('1010.00');

    const reconciliation = await request(app).get('/api/reconciliation');
    expect(reconciliation.body.balanced).toBe(true);
    expect(reconciliation.body.totals.claims).toBe(1);
  });

  it('keeps the ledger balanced under 25 concurrent distinct transfers', async () => {
    const packets = Array.from({ length: 25 }, () =>
      demo.createPacket({
        senderVpa: 'alice@demo',
        receiverVpa: 'carol@demo',
        amount: 4,
        pin: '1234'
      }).packet
    );

    const results = await Promise.all(
      packets.map((packet, index) => ledger.ingestPacket(packet, `bridge-${index}`, 3))
    );

    expect(results.every((result) => result.outcome === 'SETTLED')).toBe(true);

    const accounts = await accountsFor();
    expect(accounts['alice@demo'].balancePaise).toBe(500000 - 25 * 400);
    expect(accounts['carol@demo'].balancePaise).toBe(250000 + 25 * 400);

    const reconciliation = await request(app).get('/api/reconciliation');
    expect(reconciliation.body.balanced).toBe(true);
    expect(reconciliation.body.totals.transactions).toBe(25);
    expect(reconciliation.body.totals.claims).toBe(25);
  });

  it('never overdraws under concurrent spend attempts', async () => {
    const packets = Array.from({ length: 12 }, () =>
      demo.createPacket({
        senderVpa: 'dave@demo',
        receiverVpa: 'bob@demo',
        amount: 100,
        pin: '1234'
      }).packet
    );

    const results = await Promise.all(
      packets.map((packet, index) => ledger.ingestPacket(packet, `bridge-${index}`, 1))
    );

    expect(results.filter((result) => result.outcome === 'SETTLED')).toHaveLength(5);
    expect(results.filter((result) => result.outcome === 'REJECTED')).toHaveLength(7);

    const accounts = await accountsFor();
    expect(accounts['dave@demo'].balancePaise).toBe(0);
    expect(accounts['dave@demo'].balancePaise).toBeGreaterThanOrEqual(0);
    expect(accounts['bob@demo'].balancePaise).toBe(100000 + 5 * 10000);
  });

  it('rolls back the debit when settlement fails midway', async () => {
    const { packet } = demo.createPacket({
      senderVpa: 'alice@demo',
      receiverVpa: 'bob@demo',
      amount: 30,
      pin: '1234'
    });

    config.failpoint = 'after_debit';
    await expect(ledger.ingestPacket(packet, 'bridge-fail', 0)).rejects.toThrow(
      /Injected failure/
    );
    config.failpoint = '';

    const accounts = await accountsFor();
    expect(accounts['alice@demo'].balance).toBe('5000.00');
    expect(accounts['bob@demo'].balance).toBe('1000.00');

    const transactions = await request(app).get('/api/transactions');
    expect(transactions.body.items).toHaveLength(0);

    const reconciliation = await request(app).get('/api/reconciliation');
    expect(reconciliation.body.balanced).toBe(true);
  });

  it('reports an imbalance when a balance is tampered with', async () => {
    const { packet } = demo.createPacket({
      senderVpa: 'alice@demo',
      receiverVpa: 'bob@demo',
      amount: 5,
      pin: '1234'
    });
    await ledger.ingestPacket(packet, 'bridge-a', 0);

    const { Account } = await import('../src/models.js');
    await Account.updateOne({ vpa: 'bob@demo' }, { $inc: { balancePaise: 1234 } });

    const reconciliation = await request(app).get('/api/reconciliation');
    expect(reconciliation.body.balanced).toBe(false);
    expect(reconciliation.body.accounts.find((row) => row.vpa === 'bob@demo').deltaPaise).toBe(1234);
  });

  it('expires packet claims on the configured retention window', async () => {
    const models = await import('../src/models.js');
    const { packet } = demo.createPacket({
      senderVpa: 'alice@demo',
      receiverVpa: 'bob@demo',
      amount: 3,
      pin: '1234'
    });
    await ledger.ingestPacket(packet, 'bridge-retention', 0);

    const claim = await models.PacketClaim.findOne({ packetHash: { $exists: true } }).lean();
    expect(claim?.expiresAt).toBeInstanceOf(Date);
    expect(claim.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const indexes = await models.PacketClaim.collection.indexes();
    const ttl = indexes.find((index) => index.name === 'claim_retention_ttl');
    expect(ttl?.expireAfterSeconds).toBe(0);
    expect(ttl?.key).toEqual({ expiresAt: 1 });
  });

  it('returns durable claim counts and settlement metrics', async () => {
    const { packet } = demo.createPacket({
      senderVpa: 'alice@demo',
      receiverVpa: 'bob@demo',
      amount: 5,
      pin: '1234'
    });
    await ledger.ingestPacket(packet, 'bridge-a', 0);
    await ledger.ingestPacket(packet, 'bridge-b', 0);

    const state = await request(app).get('/api/mesh/state');
    expect(state.body.durableClaims).toBe(true);
    expect(state.body.idempotencyCacheSize).toBe(1);

    const metrics = await request(app).get('/api/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.body.outcomes.settled).toBe(1);
    expect(metrics.body.reconciliation.balanced).toBe(true);
  });

  it('rejects a replay of the same ciphertext', async () => {
    const replay = await request(app).post('/api/demo/replay').send({});
    expect(replay.status).toBe(200);
    expect(replay.body.first.outcome).toBe('SETTLED');
    expect(replay.body.second.outcome).toBe('DUPLICATE_DROPPED');
    expect(replay.body.second.originalOutcome).toBe('SETTLED');
  });

  it('rejects a tampered ciphertext before settlement', async () => {
    const tamper = await request(app).post('/api/demo/tamper').send({});
    expect(tamper.body.outcome).toBe('INVALID');
    expect(tamper.body.reason).toBe('decryption_failed');

    const replay = await request(app).post('/api/demo/tamper').send({});
    expect(replay.body.outcome).toBe('INVALID');
  });

  it('rejects an unaffordable payment', async () => {
    await request(app)
      .post('/api/demo/send')
      .send({ senderVpa: 'dave@demo', receiverVpa: 'bob@demo', amount: 999, pin: '1234' });
    await request(app).post('/api/mesh/gossip');
    await request(app).post('/api/mesh/gossip');
    const flush = await request(app).post('/api/mesh/flush');

    expect(flush.body.results.some((r) => r.outcome === 'REJECTED')).toBe(true);
    const accounts = await accountsFor();
    expect(accounts['dave@demo'].balance).toBe('500.00');
  });

  it('gates the reset action behind the operator token', async () => {
    const denied = await request(app).post('/api/demo/reset').send({});
    expect(denied.status).toBe(401);

    const allowed = await request(app)
      .post('/api/demo/reset')
      .set('x-demo-admin-token', 'demo-operator-key')
      .send({});
    expect(allowed.status).toBe(200);
    expect(allowed.body.accounts).toHaveLength(4);
  });

  it('validates the send payload', async () => {
    const response = await request(app)
      .post('/api/demo/send')
      .send({ senderVpa: 'alice@demo', receiverVpa: 'bob@demo', amount: -5, pin: '1' });
    expect(response.status).toBe(400);
    expect(response.body.error.details.length).toBeGreaterThan(0);
  });
});

describe('sharded settlement queue', () => {
  let stopWorkers;

  beforeAll(async () => {
    config.settlementMode = 'queue';
    await queue.ensureQueueIndexes();
    stopWorkers = queue.startSettlementWorkers({ intervalMs: 20 });
  });

  afterAll(() => {
    stopWorkers?.();
    config.settlementMode = 'inline';
  });

  it('settles a flushed packet through the durable queue', async () => {
    await request(app)
      .post('/api/demo/send')
      .send({ senderVpa: 'alice@demo', receiverVpa: 'bob@demo', amount: 150, pin: '1234' });
    await request(app).post('/api/mesh/gossip');
    await request(app).post('/api/mesh/gossip');
    const flush = await request(app).post('/api/mesh/flush');

    expect(flush.body.results.filter((r) => r.outcome === 'SETTLED')).toHaveLength(1);

    const accounts = await accountsFor();
    expect(accounts['alice@demo'].balance).toBe('4850.00');
    expect(accounts['bob@demo'].balance).toBe('1150.00');

    const state = await request(app).get('/api/mesh/state');
    expect(state.body.settlementMode).toBe('queue');
    expect(state.body.queue.queued).toBe(0);
    expect(state.body.queue.failed).toBe(0);
  });

  it('collapses concurrent duplicate uploads to one settlement', async () => {
    const { packet } = demo.createPacket({
      senderVpa: 'carol@demo',
      receiverVpa: 'dave@demo',
      amount: 20,
      pin: '1234'
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => ingest.ingestPacket(packet, 'bridge-queue', 1))
    );

    expect(results.filter((result) => result.outcome === 'SETTLED')).toHaveLength(1);
    expect(results.filter((result) => result.outcome === 'DUPLICATE_DROPPED')).toHaveLength(19);

    const accounts = await accountsFor();
    expect(accounts['carol@demo'].balance).toBe('2480.00');
    expect(accounts['dave@demo'].balance).toBe('520.00');
  });
});
