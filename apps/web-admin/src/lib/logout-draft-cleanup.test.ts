import { describe, expect, it, vi } from "vitest";
import {
  getContractDraftDeviceId,
  writeContractDraftLocalRecovery
} from "./contract-draft-local-recovery";
import { EMPLOYEE_APPLICATION_STORAGE_KEY } from "./employee-application-session";
import { clearUserLocalDraftsOnLogout } from "./logout-draft-cleanup";
import type { PendingAttachment } from "./pending-attachment-store";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index) => Array.from(map.keys())[index] ?? null
  };
}

describe("clearUserLocalDraftsOnLogout", () => {
  it("clears all user-scoped funds/business drafts, pending commands, shared party draft, and applicationToken without touching another user", () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const userId = "user-a";
    const otherUserId = "user-b";

    // Contract draft local recovery
    const deviceId = getContractDraftDeviceId(local)!;
    writeContractDraftLocalRecovery(
      local,
      { userId, deviceId, projectId: "p1", contractVersionId: "v1", serverRevision: 1 },
      { contractName: "A草稿" }
    );
    writeContractDraftLocalRecovery(
      local,
      { userId: otherUserId, deviceId, projectId: "p1", contractVersionId: "v1", serverRevision: 1 },
      { contractName: "B草稿" }
    );

    // localStorage user-scoped drafts and commands
    local.setItem(`jg:business-form:v1:${userId}:expense-create`, '{"value":{"amount":100}}');
    local.setItem(`jg:business-form:v1:${userId}:spot-procurement-create`, '{"value":{"title":"材料"}}');
    local.setItem(`jg:business-form:v1:${otherUserId}:expense-create`, '{"value":{"amount":200}}');
    local.setItem(`jiangkong-principal-return:v1:${userId}`, '{"idempotencyKey":"k1"}');
    local.setItem(`jiangkong-fund-transfer:v1:${userId}`, '{"type":"register"}');
    local.setItem(`jiangkong-fund-advance:v1:${userId}`, '{"idempotencyKey":"k2"}');
    local.setItem(`jg:public-cash-handover:${userId}`, '{"type":"start"}');
    local.setItem(`jiangkong-payment-pending:v1:${userId}`, '{"phase":"prepared"}');
    local.setItem(`jg:contract-seal-intent:v1:${userId}:ver-1`, '{"actor":"user-a"}');
    local.setItem(`jg:contract-archive-intent:v1:${userId}:ver-1`, '{"actor":"user-a"}');
    local.setItem(`jiangkong-fund-transfer:v1:${otherUserId}`, '{"type":"keep"}');

    // sessionStorage user-scoped drafts, commands, shared recovery, and onboarding token
    session.setItem(`jiangkong-expense-batch-payment:${userId}:c1,c2`, '{"idempotencyKey":"b1"}');
    session.setItem(`jiangkong-expense-registered-payment:${userId}:c1`, '{"amountCents":"100"}');
    session.setItem(`jiangkong-original-debt-correction:${userId}:t1:e1`, '{"kind":"request"}');
    session.setItem(`jg:spot-payment-local-draft:v2:${userId}:pay-1`, '{"resumeStep":1}');
    session.setItem(`spot-registered-execution:${userId}:pay-1`, '{"amountCents":"500"}');
    session.setItem(`jiangkong-pending-personnel:${userId}`, '{"commandKey":"p"}');
    session.setItem(`jiangkong-pending-roster:${userId}`, '{"commandKey":"r"}');
    session.setItem(`jiangkong-payment-pending:v1:${userId}`, '{"phase":"prepared"}');
    session.setItem(`jg:command-palette:recent:${userId}`, '[{"path":"/首页"}]');
    session.setItem("jgzg.business-party.create.recovery.v1", '{"values":{"name":"合作方"}}');
    session.setItem(EMPLOYEE_APPLICATION_STORAGE_KEY, "app-token-123");
    session.setItem(`jiangkong-expense-batch-payment:${otherUserId}:c9`, '{"keep":true}');

    clearUserLocalDraftsOnLogout({ userId, local, session });

    // All user-a local drafts/commands gone
    expect(local.getItem(`jg:business-form:v1:${userId}:expense-create`)).toBeNull();
    expect(local.getItem(`jg:business-form:v1:${userId}:spot-procurement-create`)).toBeNull();
    expect(local.getItem(`jiangkong-principal-return:v1:${userId}`)).toBeNull();
    expect(local.getItem(`jiangkong-fund-transfer:v1:${userId}`)).toBeNull();
    expect(local.getItem(`jiangkong-fund-advance:v1:${userId}`)).toBeNull();
    expect(local.getItem(`jg:public-cash-handover:${userId}`)).toBeNull();
    expect(local.getItem(`jiangkong-payment-pending:v1:${userId}`)).toBeNull();
    expect(local.getItem(`jg:contract-seal-intent:v1:${userId}:ver-1`)).toBeNull();
    expect(local.getItem(`jg:contract-archive-intent:v1:${userId}:ver-1`)).toBeNull();
    expect(
      Array.from({ length: local.length }, (_, i) => local.key(i)).some((key) =>
        key?.includes("contract-draft-local-recovery") && key.includes(userId)
      )
    ).toBe(false);

    // All user-a session drafts, shared business-party draft, and applicationToken gone
    expect(session.getItem(`jiangkong-expense-batch-payment:${userId}:c1,c2`)).toBeNull();
    expect(session.getItem(`jiangkong-expense-registered-payment:${userId}:c1`)).toBeNull();
    expect(session.getItem(`jiangkong-original-debt-correction:${userId}:t1:e1`)).toBeNull();
    expect(session.getItem(`jg:spot-payment-local-draft:v2:${userId}:pay-1`)).toBeNull();
    expect(session.getItem(`spot-registered-execution:${userId}:pay-1`)).toBeNull();
    expect(session.getItem(`jiangkong-pending-personnel:${userId}`)).toBeNull();
    expect(session.getItem(`jiangkong-pending-roster:${userId}`)).toBeNull();
    expect(session.getItem(`jiangkong-payment-pending:v1:${userId}`)).toBeNull();
    expect(session.getItem(`jg:command-palette:recent:${userId}`)).toBeNull();
    expect(session.getItem("jgzg.business-party.create.recovery.v1")).toBeNull();
    expect(session.getItem(EMPLOYEE_APPLICATION_STORAGE_KEY)).toBeNull();

    // User-b entries remain untouched
    expect(local.getItem(`jg:business-form:v1:${otherUserId}:expense-create`)).not.toBeNull();
    expect(local.getItem(`jiangkong-fund-transfer:v1:${otherUserId}`)).not.toBeNull();
    expect(session.getItem(`jiangkong-expense-batch-payment:${otherUserId}:c9`)).not.toBeNull();
  });

  it("handles partial Storage mocks without .length or .key without throwing", () => {
    const localMap = new Map<string, string>([["jiangkong-fund-transfer:v1:u1", "{}"]]);
    const sessionMap = new Map<string, string>([
      [EMPLOYEE_APPLICATION_STORAGE_KEY, "tok"],
      ["jgzg.business-party.create.recovery.v1", "{}"]
    ]);
    const partialLocal = {
      getItem: (k: string) => localMap.get(k) ?? null,
      setItem: (k: string, v: string) => void localMap.set(k, v),
      removeItem: (k: string) => void localMap.delete(k)
    } as unknown as Storage;
    const partialSession = {
      getItem: (k: string) => sessionMap.get(k) ?? null,
      setItem: (k: string, v: string) => void sessionMap.set(k, v),
      removeItem: (k: string) => void sessionMap.delete(k)
    } as unknown as Storage;

    expect(() =>
      clearUserLocalDraftsOnLogout({ userId: "u1", local: partialLocal, session: partialSession })
    ).not.toThrow();
    expect(localMap.size).toBe(0);
    expect(sessionMap.size).toBe(0);
  });

  it("wipes user-scoped and fallback IndexedDB pending attachments plus all jg:business-form:v1 keys when userId is omitted", async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    local.setItem("jg:business-form:v1:user-a:expense-create", '{"completed":true}');
    local.setItem("jg:business-form:v1:user-b:spot-procurement-create", '{"value":{"amount":500}}');
    local.setItem("unrelated-pref", "keep");

    const rows: PendingAttachment[] = [
      {
        id: "att-a",
        owner: "user-a",
        scope: "s1",
        name: "a.png",
        type: "image/png",
        size: 3,
        modified: 1,
        created: 1,
        bytes: new Uint8Array([1, 2, 3]).buffer
      },
      {
        id: "att-b",
        owner: "user-b",
        scope: "s2",
        name: "b.png",
        type: "image/png",
        size: 3,
        modified: 1,
        created: 2,
        bytes: new Uint8Array([4, 5, 6]).buffer
      }
    ];
    const mockIdb = {
      open: vi.fn(() => {
        const db = {
          onversionchange: null,
          close: vi.fn(),
          transaction: () => {
            const tx: {
              oncomplete: (() => void) | null;
              onerror: (() => void) | null;
              onabort: (() => void) | null;
              abort: () => void;
              objectStore: () => unknown;
            } = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              abort: vi.fn(),
              objectStore: () => ({
                delete: (id: string) => {
                  const idx = rows.findIndex((item) => item.id === id);
                  if (idx >= 0) rows.splice(idx, 1);
                },
                clear: () => {
                  rows.length = 0;
                  queueMicrotask(() => tx.oncomplete?.());
                },
                index: () => ({
                  getAllKeys: (owner: string) => {
                    const req: { result: string[]; onsuccess: (() => void) | null } = {
                      result: rows.filter((r) => r.owner === owner).map((r) => r.id),
                      onsuccess: null
                    };
                    queueMicrotask(() => {
                      req.onsuccess?.();
                      tx.oncomplete?.();
                    });
                    return req;
                  }
                })
              })
            };
            return tx;
          }
        };
        const req = {
          result: db,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
          onupgradeneeded: null as (() => void) | null
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      })
    } as unknown as IDBFactory;

    await clearUserLocalDraftsOnLogout({ userId: "user-a", local, session, indexedDb: mockIdb });
    expect(local.getItem("jg:business-form:v1:user-a:expense-create")).toBeNull();
    expect(local.getItem("jg:business-form:v1:user-b:spot-procurement-create")).not.toBeNull();
    expect(rows.map((r) => r.owner)).toEqual(["user-b"]);

    // Fallback cleanup without userId clears all remaining business-form keys and IndexedDB records
    await clearUserLocalDraftsOnLogout({ local, session, indexedDb: mockIdb });
    expect(local.getItem("jg:business-form:v1:user-b:spot-procurement-create")).toBeNull();
    expect(local.getItem("unrelated-pref")).toBe("keep");
    expect(rows).toHaveLength(0);
  });
});
