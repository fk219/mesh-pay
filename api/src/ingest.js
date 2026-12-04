import { config } from './config.js';
import { ingestPacket as ingestInline } from './ledger.js';
import { enqueueAndWait } from './settlementQueue.js';

export async function ingestPacket(packet, bridgeNodeId = 'unknown', hopCount = 0) {
  if (config.settlementMode === 'queue') {
    return enqueueAndWait(packet, bridgeNodeId, hopCount);
  }
  return ingestInline(packet, bridgeNodeId, hopCount);
}
