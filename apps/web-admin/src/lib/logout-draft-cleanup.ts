import { clearContractDraftLocalRecoveriesForUser } from "./contract-draft-local-recovery";
import { clearApplicationSession } from "./employee-application-session";
import { pendingAttachmentStore } from "./pending-attachment-store";

export interface LogoutDraftCleanupOptions {
  userId?: string | null;
  local?: Storage | null;
  session?: Storage | null;
  indexedDb?: IDBFactory | null;
  clearAllPendingAttachments?: boolean;
}

const SHARED_SESSION_DRAFT_KEYS = [
  "jgzg.business-party.create.recovery.v1"
] as const;

const ALL_USER_LOCAL_PREFIXES = [
  `${encodeURIComponent("jg:contract-draft-local-recovery:v1")}:`,
  "jg:business-form:v1:",
  "jg:contract-seal-intent:v1:",
  "jg:contract-archive-intent:v1:",
  "jiangkong-principal-return:v1:",
  "jiangkong-fund-transfer:v1:",
  "jiangkong-fund-advance:v1:",
  "jg:public-cash-handover:",
  "jiangkong-payment-pending:v1:"
] as const;

const ALL_USER_SESSION_PREFIXES = [
  "jiangkong-payment-pending:v1:",
  "jiangkong-pending-personnel:",
  "jiangkong-pending-roster:",
  "jg:command-palette:recent:",
  "jiangkong-expense-batch-payment:",
  "jiangkong-expense-registered-payment:",
  "jiangkong-original-debt-correction:",
  "jg:spot-payment-local-draft:v2:",
  "jg:spot-payment-local-draft:v1:",
  "spot-registered-execution:"
] as const;

function resolveLocalStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function resolveSessionStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

function safeRemoveKey(storage: Storage | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Cleanup on logout must remain resilient to restricted storage.
  }
}

function removeKeysByPrefix(storage: Storage | null, prefixes: readonly string[]): void {
  if (!storage || prefixes.length === 0) return;
  try {
    if (typeof storage.length !== "number" || typeof storage.key !== "function") {
      return;
    }
    const matchingKeys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) {
        matchingKeys.push(key);
      }
    }
    for (const key of matchingKeys) {
      safeRemoveKey(storage, key);
    }
  } catch {
    // Partial or restricted storage mocks may omit length/key iteration.
  }
}

function uniqueUserTokens(userId: string): string[] {
  const encoded = encodeURIComponent(userId);
  return encoded === userId ? [userId] : [userId, encoded];
}

async function clearPendingAttachmentsSafely(task: () => Promise<void>): Promise<void> {
  try {
    await task();
  } catch {
    // IndexedDB cleanup on logout must never block sign-out or account switch.
  }
}

/**
 * Clears all uncommitted local business/funds drafts, pending commands,
 * pending IndexedDB attachment bytes, onboarding application session tokens,
 * and shared recovery state on logout.
 */
export function clearUserLocalDraftsOnLogout(
  options: LogoutDraftCleanupOptions = {}
): Promise<void> {
  const local = resolveLocalStorage(options.local);
  const session = resolveSessionStorage(options.session);
  const userId = options.userId?.trim();

  clearApplicationSession(session);
  for (const sharedKey of SHARED_SESSION_DRAFT_KEYS) {
    safeRemoveKey(session, sharedKey);
  }

  if (!userId) {
    removeKeysByPrefix(local, ALL_USER_LOCAL_PREFIXES);
    removeKeysByPrefix(session, ALL_USER_SESSION_PREFIXES);
    return clearPendingAttachmentsSafely(() =>
      pendingAttachmentStore(options.indexedDb).clearAll()
    );
  }

  const tokens = uniqueUserTokens(userId);

  if (local) {
    clearContractDraftLocalRecoveriesForUser(local, userId);

    for (const token of tokens) {
      safeRemoveKey(local, `jiangkong-principal-return:v1:${token}`);
      safeRemoveKey(local, `jiangkong-fund-transfer:v1:${token}`);
      safeRemoveKey(local, `jiangkong-fund-advance:v1:${token}`);
      safeRemoveKey(local, `jg:public-cash-handover:${token}`);
      safeRemoveKey(local, `jiangkong-payment-pending:v1:${token}`);
    }

    const localPrefixes = tokens.flatMap((token) => [
      `jg:business-form:v1:${token}:`,
      `jg:contract-seal-intent:v1:${token}:`,
      `jg:contract-archive-intent:v1:${token}:`
    ]);
    removeKeysByPrefix(local, localPrefixes);
  }

  if (session) {
    for (const token of tokens) {
      safeRemoveKey(session, `jiangkong-payment-pending:v1:${token}`);
      safeRemoveKey(session, `jiangkong-pending-personnel:${token}`);
      safeRemoveKey(session, `jiangkong-pending-roster:${token}`);
      safeRemoveKey(session, `jg:command-palette:recent:${token}`);
    }

    const sessionPrefixes = tokens.flatMap((token) => [
      `jiangkong-expense-batch-payment:${token}:`,
      `jiangkong-expense-registered-payment:${token}:`,
      `jiangkong-original-debt-correction:${token}:`,
      `jg:spot-payment-local-draft:v2:${token}:`,
      `jg:spot-payment-local-draft:v1:${token}:`,
      `spot-registered-execution:${token}:`
    ]);
    removeKeysByPrefix(session, sessionPrefixes);
  }

  const attachmentStore = pendingAttachmentStore(options.indexedDb);
  if (options.clearAllPendingAttachments) {
    return clearPendingAttachmentsSafely(() => attachmentStore.clearAll());
  }
  return clearPendingAttachmentsSafely(async () => {
    for (const token of tokens) {
      await attachmentStore.clearOwner(token);
    }
  });
}
