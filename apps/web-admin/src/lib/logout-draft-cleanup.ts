import { clearContractDraftLocalRecoveriesForUser } from "./contract-draft-local-recovery";
import { clearApplicationSession } from "./employee-application-session";

export interface LogoutDraftCleanupOptions {
  userId?: string | null;
  local?: Storage | null;
  session?: Storage | null;
}

const SHARED_SESSION_DRAFT_KEYS = [
  "jgzg.business-party.create.recovery.v1"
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

/**
 * Clears all uncommitted local business/funds drafts, pending commands,
 * onboarding application session tokens, and shared recovery state on logout.
 */
export function clearUserLocalDraftsOnLogout(
  options: LogoutDraftCleanupOptions = {}
): void {
  const local = resolveLocalStorage(options.local);
  const session = resolveSessionStorage(options.session);
  const userId = options.userId?.trim();

  clearApplicationSession(session);
  for (const sharedKey of SHARED_SESSION_DRAFT_KEYS) {
    safeRemoveKey(session, sharedKey);
  }

  if (!userId) {
    return;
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
}
