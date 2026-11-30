/**
 * An S4 operation store that keeps a Peer operation in memory until it is
 * submitted, then in browser storage.
 *
 * A reviewed quote that is never submitted, or that fails or expires first,
 * leaves nothing on disk: it lives in this page's memory and goes with the
 * view. `persist(id)` is called at the submit boundary (before the wallet is
 * asked), copies the operation's record to the durable store and routes every
 * later write there, so a reload from that point on recovers it exactly as
 * before. An operation already in the durable store (a submitted one being
 * resumed) is read and written there throughout.
 */

import {
  createMemoryRampOperationStore,
  type RampOperationRecord,
  type RampOperationStore,
} from "@xochi/client";

export interface DeferredRampStore extends RampOperationStore {
  /** Make the operation durable from now on. A no-op without browser storage. */
  persist(operationId: string): Promise<void>;
}

export function deferredRampStore(
  durable: RampOperationStore | null,
  memory: RampOperationStore = createMemoryRampOperationStore(),
): DeferredRampStore {
  const persisted = new Set<string>();
  /** Where an operation's records live now. */
  async function home(id: string): Promise<RampOperationStore> {
    if (durable === null || persisted.has(id)) return durable ?? memory;
    if ((await memory.get(id)) !== undefined) return memory;
    if ((await durable.get(id)) !== undefined) {
      persisted.add(id);
      return durable;
    }
    return memory;
  }
  return {
    async get(id) {
      return (await home(id)).get(id);
    },
    async transact(id, update) {
      return (await home(id)).transact(id, update);
    },
    async persist(id) {
      if (durable === null || persisted.has(id)) return;
      const record: RampOperationRecord | undefined = await memory.get(id);
      if (record !== undefined) await durable.transact(id, () => ({ record, result: undefined }));
      persisted.add(id);
    },
  };
}

/** Persist through a store that defers; any other store already is what it is. */
export async function persistRampOperation(
  store: RampOperationStore | undefined,
  operationId: string,
): Promise<void> {
  if (store && "persist" in store && typeof store.persist === "function")
    await (store as DeferredRampStore).persist(operationId);
}
