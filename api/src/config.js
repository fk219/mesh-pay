import 'dotenv/config';

const number = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const config = {
  port: number(process.env.PORT, 4100),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/meshpay',
  corsOrigin: process.env.CORS_ORIGIN || '',
  packetMaxAgeSeconds: number(process.env.PACKET_MAX_AGE_SECONDS, 86400),
  idempotencyTtlSeconds: number(process.env.IDEMPOTENCY_TTL_SECONDS, 86400),
  settlementMode: (process.env.SETTLEMENT_MODE || 'inline').toLowerCase(),
  settlementShards: Math.max(1, number(process.env.SETTLEMENT_SHARDS, 16)),
  settlementLeaseMs: Math.max(1000, number(process.env.SETTLEMENT_LEASE_MS, 15000)),
  settlementWaitMs: Math.max(1000, number(process.env.SETTLEMENT_WAIT_MS, 15000)),
  settlementMaxAttempts: Math.max(1, number(process.env.SETTLEMENT_MAX_ATTEMPTS, 3)),
  failpoint: process.env.FAILPOINT || '',
  nodeEnv: process.env.NODE_ENV || 'development'
};
