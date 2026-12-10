import { createHash } from "node:crypto";

const ASSIGNED_WAGE_EXCLUSION_SET_DOMAIN =
  "POL219:ASSIGNED_WAGE_EXCLUSION_SET:V1" as const;

type EvidenceCoordinate = {
  sourceObjectSha256: string;
  worksheetName: string | null;
  rowNumber: string | null;
  columnNumber: string | null;
  normalizedRowSha256: string;
};

type FingerprintedPayload<T> = { payload: T; fingerprint: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const NON_NEGATIVE_INTEGER = /^(?:0|[1-9][0-9]*)$/u;

/**
 * RFC 8785/JCS serializer for server-built closed JSON payloads. Values with
 * JavaScript-only semantics are rejected instead of being silently coerced.
 */
export function strictJcs(value: unknown): string {
  return serializeJcs(value, new Set<object>());
}

export function computePol219AssignedWageExclusionSet(values: unknown) {
  const assignedWageExclusions = canonicalizeSet(
    requiredArray(values, "assignedWageExclusions").map(normalizeAssignedWageExclusion),
    (proof) => `${proof.authorityVersionId}\u0000${proof.lineId}`
  );
  return fingerprinted({
    schemaVersion: 1,
    assignedWageExclusions
  });
}

function fingerprinted<T extends { schemaVersion: 1 }>(
  payload: T
): FingerprintedPayload<T> {
  return {
    payload,
    fingerprint: createHash("sha256")
      .update(`${ASSIGNED_WAGE_EXCLUSION_SET_DOMAIN}\n${strictJcs(payload)}`, "utf8")
      .digest("hex")
  };
}

function normalizeText(value: string): string {
  if (typeof value !== "string") throw new TypeError("POL219 文本必须是字符串");
  assertUnicodeScalarString(value);
  return value.replace(/\r\n?/gu, "\n").normalize("NFC");
}

function normalizeHash(value: string): string {
  const normalized = normalizeText(value).toLowerCase();
  if (!SHA256.test(normalized)) {
    throw new TypeError("POL219 hash 必须是 64 位十六进制 SHA-256");
  }
  return normalized;
}

function normalizeNonNegativeInteger(value: bigint | string): string {
  const normalized = typeof value === "bigint" ? value.toString() : value;
  if (typeof normalized !== "string" || !NON_NEGATIVE_INTEGER.test(normalized)) {
    throw new TypeError("POL219 非负整数必须使用无前导零十进制字符串");
  }
  return normalized;
}

function normalizeEvidenceCoordinate(value: unknown): EvidenceCoordinate {
  const item = exactRecord(
    value,
    [
      "sourceObjectSha256",
      "worksheetName",
      "rowNumber",
      "columnNumber",
      "normalizedRowSha256"
    ],
    "POL219 evidenceCoordinate"
  );
  return {
    sourceObjectSha256: normalizeHash(item.sourceObjectSha256 as string),
    worksheetName: nullableText(item.worksheetName, "worksheetName"),
    rowNumber: nullableNonNegativeInteger(item.rowNumber, "rowNumber"),
    columnNumber: nullableNonNegativeInteger(item.columnNumber, "columnNumber"),
    normalizedRowSha256: normalizeHash(item.normalizedRowSha256 as string)
  };
}

function normalizeAssignedWageExclusion(value: unknown) {
  const item = exactRecord(
    value,
    [
      "authorityVersionId",
      "lineId",
      "lineFingerprint",
      "fileObjectId",
      "contentSha256",
      "evidenceCoordinate"
    ],
    "POL219 assigned wage exclusion"
  );
  return {
    authorityVersionId: requiredControlledText(
      item.authorityVersionId,
      "authorityVersionId"
    ),
    lineId: requiredControlledText(item.lineId, "lineId"),
    lineFingerprint: normalizeHash(item.lineFingerprint as string),
    fileObjectId: requiredControlledText(item.fileObjectId, "fileObjectId"),
    contentSha256: normalizeHash(item.contentSha256 as string),
    evidenceCoordinate: normalizeEvidenceCoordinate(item.evidenceCoordinate)
  };
}

function canonicalizeSet<T>(
  values: readonly T[],
  stableKey: (value: T) => string
): T[] {
  if (!Array.isArray(values)) throw new TypeError("POL219 set 必须是数组");
  const seenElements = new Set<string>();
  const seenStableKeys = new Map<string, string>();
  const entries = values.map((value) => {
    const canonical = strictJcs(value);
    if (seenElements.has(canonical)) throw new TypeError("POL219 set 存在完全重复元素");
    seenElements.add(canonical);
    const key = stableKey(value);
    if (typeof key !== "string" || !key.length) {
      throw new TypeError("POL219 set 稳定键无效");
    }
    const prior = seenStableKeys.get(key);
    if (prior !== undefined) {
      throw new TypeError(
        prior === canonical
          ? "POL219 set 存在完全重复元素"
          : "POL219 set 存在稳定键相同但内容不同的元素"
      );
    }
    seenStableKeys.set(key, canonical);
    return { canonical, value };
  });
  entries.sort((left, right) =>
    Buffer.compare(
      Buffer.from(left.canonical, "utf8"),
      Buffer.from(right.canonical, "utf8")
    )
  );
  return entries.map((entry) => entry.value);
}

function serializeJcs(value: unknown, ancestors: Set<object>): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") {
    assertUnicodeScalarString(value);
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new TypeError("POL219 JCS 不接受非有限数或负零");
    }
    return JSON.stringify(value);
  }
  if (typeof value !== "object") {
    throw new TypeError("POL219 JCS 仅接受 JSON 值");
  }
  if (ancestors.has(value)) throw new TypeError("POL219 JCS 不接受循环引用");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!(index in value)) throw new TypeError("POL219 JCS 不接受数组空洞");
        items.push(serializeJcs(value[index], ancestors));
      }
      return `[${items.join(",")}]`;
    }
    if (!isPlainRecord(value)) {
      throw new TypeError("POL219 JCS 仅接受 plain JSON object");
    }
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string")) {
      throw new TypeError("POL219 JCS 不接受 symbol key");
    }
    const stringKeys = keys as string[];
    for (const key of stringKeys) {
      assertUnicodeScalarString(key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new TypeError("POL219 JCS 仅接受 enumerable data property");
      }
    }
    stringKeys.sort();
    return `{${stringKeys.map((key) => `${JSON.stringify(key)}:${serializeJcs(value[key], ancestors)}`).join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

function assertUnicodeScalarString(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new TypeError("POL219 文本包含 lone surrogate");
      }
      index += 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError("POL219 文本包含 lone surrogate");
    }
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
  label: string
): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new TypeError(`${label} 必须是 object`);
  const actual = Reflect.ownKeys(value);
  if (actual.some((key) => typeof key !== "string")) {
    throw new TypeError(`${label} 存在未知字段`);
  }
  const actualKeys = actual as string[];
  const expected = new Set(keys);
  const unknown = actualKeys.filter((key) => !expected.has(key));
  if (unknown.length) {
    throw new TypeError(`${label} 存在未知字段: ${unknown.sort().join(",")}`);
  }
  const missing = keys.filter(
    (key) => !Object.prototype.hasOwnProperty.call(value, key)
  );
  if (missing.length) {
    throw new TypeError(`${label} 缺少字段: ${missing.join(",")}`);
  }
  return value;
}

function requiredArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} 必须是数组`);
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) throw new TypeError(`${label} 不得包含数组空洞`);
  }
  return value;
}

function requiredControlledText(value: unknown, label: string): string {
  if (typeof value !== "string") throw new TypeError(`${label} 必须是字符串`);
  const normalized = normalizeText(value);
  if (!normalized.length || normalized.trim() !== normalized) {
    throw new TypeError(`${label} 必须是无边界空白的受控值`);
  }
  return UUID.test(normalized.toLowerCase()) ? normalized.toLowerCase() : normalized;
}

function requiredBusinessText(value: unknown, label: string): string {
  if (typeof value !== "string") throw new TypeError(`${label} 必须是字符串`);
  const normalized = normalizeText(value);
  if (!normalized.trim().length) throw new TypeError(`${label} 不能为空`);
  return normalized;
}

function nullableText(value: unknown, label: string): string | null {
  return value === null ? null : requiredBusinessText(value, label);
}

function nullableNonNegativeInteger(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new TypeError(`${label} 必须是十进制字符串或 null`);
  }
  return normalizeNonNegativeInteger(value);
}
