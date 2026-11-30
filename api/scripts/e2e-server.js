process.env.NODE_ENV = "test";
process.env.PORT = process.env.E2E_PORT || "4100";
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || "http://localhost:5175";
process.env.ADMIN_TOKEN = process.env.ADMIN_TOKEN || "demo-operator-key";
process.env.MONGOMS_STARTUP_TIMEOUT = "180000";

import http from "node:http";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const mongod = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: "wiredTiger" }
});

const { connectDb } = await import("../src/db.js");
const { ensureLedgerFoundation, seedAccounts } = await import("../src/ledger.js");
const { createApp } = await import("../src/app.js");

await connectDb(mongod.getUri("meshpay_e2e"));
await seedAccounts({ force: true });
await ensureLedgerFoundation();

const server = http.createServer(createApp());
const port = Number(process.env.PORT);
server.listen(port, () => {
  console.log(`E2E MeshPay API listening on http://localhost:${port}`);
});

const shutdown = async () => {
  server.close();
  await mongoose.disconnect().catch(() => undefined);
  await mongod.stop().catch(() => undefined);
  process.exit(0);
};

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
