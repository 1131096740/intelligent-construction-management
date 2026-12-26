export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface SafeStorageReadResult {
  ok: boolean;
  value: string | null;
}

export type SafeJsonParseResult<T = unknown> =
  | { ok: true; value: T }
  | { ok: false };

export type ReadVersionedStorageEnvelopeResult<T> =
  | { status: "missing" }
  | { status: "ok"; value: T; raw: string }
  | { status: "storage_error" }
  | { status: "expired"; raw: string }
  | { status: "corrupt"; raw: string }
  | { status: "invalid"; raw: string };

export interface ReadVersionedStorageEnvelopeOptions<T> {
  /** Expected numeric version value; omit when legacy payloads do not carry a version field. */
  schemaVersion?: number;
  /** Name of the version field inside the JSON object (defaults to `"schemaVersion"`). */
  versionField?: string;
  /** Maximum raw string length permitted before JSON parsing. */
  maxBytes?: number;
  /** Strict-equality owner/scope fields required on the parsed envelope. */
  expectedScope?: Readonly<Record<string, string | number | boolean>>;
  /** Optional TTL expiry timestamp field name (e.g. `"expiresAt"`). Requires finite number > `now`. */
  expiresAtField?: string;
  /** Current epoch milliseconds used for TTL checks (defaults to `Date.now()`). */
  now?: number;
  /** Optional schema validator/sanitizer. Return `null` or `undefined` to reject as `"invalid"`. */
  validate?: (parsed: Record<string, unknown>) => T | null | undefined;
  /** Whether to best-effort remove corrupt/invalid entries (defaults to `false`, fail-closed). */
  removeOnInvalid?: boolean;
  /** Whether to best-effort remove expired entries (defaults to `removeOnInvalid`). */
  removeOnExpired?: boolean;
}

export interface WriteVersionedStorageEnvelopeOptions {
  /** When true, reads back the written string and verifies exact equality. */
  verifyReadback?: boolean;
}

export interface DebouncedRecoverySaver {
  schedule: () => void;
  flush: (force?: boolean) => boolean;
  cancel: () => void;
  hasPending: () => boolean;
}

export function resolveBrowserStorage(kind: "local" | "session"): Storage | null {
  try {
    if (kind === "local") {
      return typeof localStorage === "undefined" ? null : localStorage;
    }
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function safeStorageRead(
  storage: StorageLike | null | undefined,
  key: string
): SafeStorageReadResult {
  if (!storage) return { ok: false, value: null };
  try {
    return { ok: true, value: storage.getItem(key) };
  } catch {
    return { ok: false, value: null };
  }
}

export function safeStorageGet(
  storage: StorageLike | null | undefined,
  key: string
): string | null {
  return safeStorageRead(storage, key).value;
}

export function safeStorageSet(
  storage: StorageLike | null | undefined,
  key: string,
  value: string
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeStorageRemove(
  storage: StorageLike | null | undefined,
  key: string
): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function safeJsonParse<T = unknown>(raw: string): SafeJsonParseResult<T> {
  try {
    return { ok: true, value: JSON.parse(raw) as T };
  } catch {
    return { ok: false };
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function readVersionedStorageEnvelope<T>(
  storage: StorageLike | null | undefined,
  key: string,
  options: ReadVersionedStorageEnvelopeOptions<T> = {}
): ReadVersionedStorageEnvelopeResult<T> {
  const readResult = safeStorageRead(storage, key);
  if (!readResult.ok) {
    return { status: "storage_error" };
  }
  const raw = readResult.value;
  if (raw === null) {
    return { status: "missing" };
  }

  const removeOnInvalid = options.removeOnInvalid ?? false;
  const removeOnExpired = options.removeOnExpired ?? removeOnInvalid;

  if (options.maxBytes !== undefined && raw.length > options.maxBytes) {
    if (removeOnInvalid) safeStorageRemove(storage, key);
    return { status: "invalid", raw };
  }

  const parsedResult = safeJsonParse<unknown>(raw);
  if (!parsedResult.ok || !isPlainRecord(parsedResult.value)) {
    if (removeOnInvalid) safeStorageRemove(storage, key);
    return { status: "corrupt", raw };
  }

  const record = parsedResult.value;

  if (options.schemaVersion !== undefined) {
    const versionField = options.versionField ?? "schemaVersion";
    if (record[versionField] !== options.schemaVersion) {
      if (removeOnInvalid) safeStorageRemove(storage, key);
      return { status: "invalid", raw };
    }
  }

  if (options.expectedScope) {
    for (const [field, expected] of Object.entries(options.expectedScope)) {
      if (record[field] !== expected) {
        if (removeOnInvalid) safeStorageRemove(storage, key);
        return { status: "invalid", raw };
      }
    }
  }

  if (options.expiresAtField) {
    const expiresAt = record[options.expiresAtField];
    const now = options.now ?? Date.now();
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) {
      if (removeOnInvalid) safeStorageRemove(storage, key);
      return { status: "invalid", raw };
    }
    if (expiresAt <= now) {
      if (removeOnExpired) safeStorageRemove(storage, key);
      return { status: "expired", raw };
    }
  }

  if (options.validate) {
    try {
      const validated = options.validate(record);
      if (validated === null || validated === undefined) {
        if (removeOnInvalid) safeStorageRemove(storage, key);
        return { status: "invalid", raw };
      }
      return { status: "ok", value: validated, raw };
    } catch {
      if (removeOnInvalid) safeStorageRemove(storage, key);
      return { status: "invalid", raw };
    }
  }

  return { status: "ok", value: record as T, raw };
}

export function writeVersionedStorageEnvelope<T extends object>(
  storage: StorageLike | null | undefined,
  key: string,
  envelope: T,
  options: WriteVersionedStorageEnvelopeOptions = {}
): boolean {
  let serialized: string;
  try {
    serialized = JSON.stringify(envelope);
  } catch {
    return false;
  }
  if (!safeStorageSet(storage, key, serialized)) {
    return false;
  }
  if (options.verifyReadback) {
    const readback = safeStorageRead(storage, key);
    return readback.ok && readback.value === serialized;
  }
  return true;
}

export function createDebouncedRecoverySaver(
  save: () => boolean,
  delayMs = 350
): DebouncedRecoverySaver {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  const cancel = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    dirty = false;
  };

  const flush = (force = false) => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!force && !dirty) return true;
    dirty = false;
    return save();
  };

  const schedule = () => {
    dirty = true;
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      if (!dirty) return;
      dirty = false;
      save();
    }, delayMs);
  };

  return {
    schedule,
    flush,
    cancel,
    hasPending: () => dirty
  };
}
