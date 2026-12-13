import { describe, expect, it } from "vitest";
import {
  identicalAttachmentBytes,
  pendingAttachmentStore,
  type PendingAttachment
} from "./pending-attachment-store";

function createInMemoryIdbFactory() {
  const databases = new Map<string, Map<string, PendingAttachment>>();
  const deletedDatabases: string[] = [];

  function makeRequest<T>(run: () => T) {
    const req: {
      result: T;
      error: unknown;
      onsuccess: ((ev: Event) => void) | null;
      onerror: ((ev: Event) => void) | null;
      onblocked: ((ev: Event) => void) | null;
      onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null;
    } = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null,
      onerror: null,
      onblocked: null,
      onupgradeneeded: null
    };
    queueMicrotask(() => {
      try {
        req.result = run();
        req.onsuccess?.({} as Event);
      } catch (error) {
        req.error = error;
        req.onerror?.({} as Event);
      }
    });
    return req;
  }

  const factory = {
    open(name: string) {
      let table = databases.get(name);
      const needsUpgrade = !table;
      if (!table) {
        table = new Map<string, PendingAttachment>();
        databases.set(name, table);
      }
      const db = {
        onversionchange: null as ((ev: Event) => void) | null,
        close() { /* noop */ },
        createObjectStore() {
          return { createIndex() { return {}; } };
        },
        transaction() {
          const tx = {
            oncomplete: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
            onabort: null as ((ev: Event) => void) | null,
            abort() {
              tx.onabort?.({} as Event);
            },
            objectStore() {
              let pendingOps = 0;
              let scheduledComplete = false;
              const finishOp = () => {
                pendingOps -= 1;
                if (pendingOps === 0 && !scheduledComplete) {
                  scheduledComplete = true;
                  queueMicrotask(() => tx.oncomplete?.({} as Event));
                }
              };
              const track = <T>(fn: () => T) => {
                pendingOps += 1;
                const req = makeRequest(() => fn());
                const origSuccess = req.onsuccess;
                req.onsuccess = null;
                queueMicrotask(() => {
                  try {
                    origSuccess?.({} as Event);
                  } finally {
                    finishOp();
                  }
                });
                const wrapped = {
                  get result() { return req.result; },
                  set onsuccess(cb: ((ev: Event) => void) | null) {
                    req.onsuccess = cb;
                  },
                  get onsuccess() { return req.onsuccess; }
                };
                return wrapped;
              };
              return {
                add(item: PendingAttachment) {
                  return track(() => {
                    table!.set(item.id, item);
                    return item.id;
                  });
                },
                put(item: PendingAttachment) {
                  return track(() => {
                    table!.set(item.id, item);
                    return item.id;
                  });
                },
                get(id: string) {
                  return track(() => table!.get(id));
                },
                getAll() {
                  return track(() => [...table!.values()]);
                },
                delete(id: string) {
                  return track(() => {
                    table!.delete(id);
                  });
                },
                clear() {
                  return track(() => {
                    table!.clear();
                  });
                },
                index(indexName: string) {
                  return {
                    getAll(key: string | [string, string]) {
                      return track(() =>
                        [...table!.values()].filter((item) =>
                          indexName === "owner"
                            ? item.owner === key
                            : Array.isArray(key) && item.owner === key[0] && item.scope === key[1]
                        )
                      );
                    },
                    getAllKeys(key: string) {
                      return track(() =>
                        [...table!.values()]
                          .filter((item) => item.owner === key)
                          .map((item) => item.id)
                      );
                    },
                    openKeyCursor() {
                      const rows = [...table!.values()];
                      let idx = 0;
                      pendingOps += 1;
                      const cursorReq: {
                        result: { key: string; primaryKey: string; continue: () => void } | null;
                        onsuccess: ((ev: Event) => void) | null;
                      } = {
                        result: null,
                        onsuccess: null
                      };
                      const emitNext = () => {
                        queueMicrotask(() => {
                          if (idx < rows.length) {
                            const row = rows[idx++]!;
                            cursorReq.result = {
                              key: row.owner,
                              primaryKey: row.id,
                              continue: emitNext
                            };
                            cursorReq.onsuccess?.({} as Event);
                          } else {
                            cursorReq.result = null;
                            cursorReq.onsuccess?.({} as Event);
                            finishOp();
                          }
                        });
                      };
                      emitNext();
                      return cursorReq;
                    }
                  };
                }
              };
            }
          };
          return tx;
        }
      };
      const openReq: {
        result: typeof db;
        onsuccess: ((ev: Event) => void) | null;
        onerror: ((ev: Event) => void) | null;
        onblocked: ((ev: Event) => void) | null;
        onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null;
      } = {
        result: db,
        onsuccess: null,
        onerror: null,
        onblocked: null,
        onupgradeneeded: null
      };
      queueMicrotask(() => {
        if (needsUpgrade) openReq.onupgradeneeded?.({} as IDBVersionChangeEvent);
        openReq.onsuccess?.({} as Event);
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
    deleteDatabase(name: string) {
      deletedDatabases.push(name);
      databases.delete(name);
      const req = {
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onblocked: null as ((ev: Event) => void) | null
      };
      queueMicrotask(() => req.onsuccess?.({} as Event));
      return req as unknown as IDBOpenDBRequest;
    }
  } as unknown as IDBFactory;

  return {
    factory,
    records: () => [...(databases.get("jg-business-pending-attachments")?.values() ?? [])],
    deletedDatabases
  };
}

describe("attachment identity", () => {
  it("compares original content, including the complete end of a large photograph", () => {
    const a = new Uint8Array(20 * 1024 * 1024 - 1);
    const b = a.slice();
    expect(identicalAttachmentBytes(a.buffer, b.buffer)).toBe(true);
    b[b.length - 1] = 7;
    expect(identicalAttachmentBytes(a.buffer, b.buffer)).toBe(false);
    expect(identicalAttachmentBytes(a.buffer, b.slice(0, -1).buffer)).toBe(false);
  });

  it("clears pending attachment bytes by owner, by other owners on account switch, and in full fallback", async () => {
    const idb = createInMemoryIdbFactory();
    const store = pendingAttachmentStore(idb.factory);
    const makeFile = (name: string, content: string) => ({
      name,
      type: "image/png",
      size: content.length,
      lastModified: 1000,
      arrayBuffer: async () => new TextEncoder().encode(content).buffer
    }) as unknown as File;

    await store.stage("user-a", "expense:1", [makeFile("a-invoice.png", "secret-bytes-a")]);
    await store.stage("user-b", "expense:2", [makeFile("b-invoice.png", "secret-bytes-b")]);
    await store.stage("guest", "fallback:1", [makeFile("guest.png", "secret-bytes-guest")]);
    expect(idb.records()).toHaveLength(3);

    // Clear only user-a
    await store.clearOwner("user-a");
    expect(idb.records().map((r) => r.owner).sort()).toEqual(["guest", "user-b"]);

    // Account switch to user-b wipes non-user-b records (e.g. guest) while retaining user-b
    await store.stage("user-a", "expense:3", [makeFile("a-2.png", "more-a")]);
    await store.clearOtherOwners("user-b");
    expect(idb.records().map((r) => r.owner)).toEqual(["user-b"]);

    // Full fallback clearAll removes all remaining records
    await store.clearAll();
    expect(idb.records()).toHaveLength(0);
  });

  it("handles unavailable IndexedDB gracefully during cleanup", async () => {
    const store = pendingAttachmentStore(null);
    await expect(store.clearOwner("user-a")).resolves.toBeUndefined();
    await expect(store.clearOtherOwners("user-a")).resolves.toBeUndefined();
    await expect(store.clearAll()).resolves.toBeUndefined();
  });
});
