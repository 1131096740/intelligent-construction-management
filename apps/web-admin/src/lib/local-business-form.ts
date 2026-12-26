import { sanitizeContractDraftRecoverySnapshot } from "./contract-draft-local-recovery";
import {
  createDebouncedRecoverySaver,
  readVersionedStorageEnvelope,
  type DebouncedRecoverySaver
} from "./local-recovery-storage";
import { acquireCrossTabLock } from "./web-lock";

export { createDebouncedRecoverySaver, type DebouncedRecoverySaver };

const prefix = "jg:business-form:v1:";
interface SavedForm<T> { value?: T; revision: string; owner: string; savedAt: number; completed?: boolean; }

export class LocalBusinessFormConflictError extends Error {
  constructor(
    message = "另一页面已更新这份草稿，当前填写未覆盖它。请保留当前内容，回到原页面继续办理。"
  ) {
    super(message);
    this.name = "LocalBusinessFormConflictError";
  }
}

export function isLocalBusinessFormConflictError(
  error: unknown
): error is LocalBusinessFormConflictError {
  return (
    error instanceof LocalBusinessFormConflictError ||
    (error instanceof Error && error.name === "LocalBusinessFormConflictError")
  );
}

export function localBusinessForm<T>(storage: Storage, owner: string, scene: string) {
  const key = prefix + encodeURIComponent(owner) + ":" + encodeURIComponent(scene);
  let revision: string | undefined;
  const read = (): SavedForm<T> | undefined => {
    const result = readVersionedStorageEnvelope<SavedForm<T>>(storage, key, {
      expectedScope: { owner },
      validate: (record) => {
        if (!record.revision || !record.savedAt) return null;
        return record as unknown as SavedForm<T>;
      }
    });
    if (result.status === "missing") return;
    if (result.status === "corrupt" && result.raw === "") return;
    if (result.status !== "ok") {
      throw new Error("本机草稿无法核对，请保留当前填写并联系管理员。");
    }
    return result.value;
  };
  function writePayload(payload: (next: string) => SavedForm<T>) {
    if (!owner) throw new Error("请先登录后保存草稿。");
    const existing = read();
    if (existing?.revision !== revision) {
      throw new LocalBusinessFormConflictError(
        "另一页面已更新这份草稿，当前填写未覆盖它。请保留当前内容，回到原页面继续办理。"
      );
    }
    const next = globalThis.crypto.randomUUID();
    storage.setItem(key, JSON.stringify(payload(next)));
    revision = next;
  }
  function write(value: T) {
    writePayload((next) => ({
      value: sanitizeContractDraftRecoverySnapshot(value),
      revision: next,
      owner,
      savedAt: Date.now(),
      completed: false
    }));
  }
  function writeCompleted() {
    // Drop the form payload upon completion so sensitive draft contents are never left
    // in localStorage, while retaining the revision tombstone to guard stale-tab replays.
    writePayload((next) => ({
      revision: next,
      owner,
      savedAt: Date.now(),
      completed: true
    }));
  }
  function restore() {
    const saved = read();
    revision = saved?.revision;
    return saved && !saved.completed ? saved.value : undefined;
  }
  function syncRevision() {
    const saved = read();
    revision = saved?.revision;
    return revision;
  }
  function takeover(value: T) {
    const saved = read();
    revision = saved?.revision;
    write(value);
  }
  async function locked<R>(task: () => Promise<R>): Promise<R> {
    return acquireCrossTabLock(key, task, { storage });
  }
  return {
    async resume<R>(task: (saved: T | undefined) => Promise<R>): Promise<R> {
      return locked(() => task(restore()));
    },
    async submit<R>(task: () => Promise<R>): Promise<R> {
      return locked(async () => {
        if (read()?.revision !== revision) {
          throw new LocalBusinessFormConflictError(
            "另一页面已更新这份草稿，请回到原页面核对，当前没有重复提交。"
          );
        }
        return task();
      });
    },
    restore,
    syncRevision,
    takeover,
    save: write,
    complete(value?: T) { void value; writeCompleted(); }
  };
}
