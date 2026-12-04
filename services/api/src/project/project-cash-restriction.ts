import { createHash } from "node:crypto";

import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  NecessaryExpenseReserveFundHolderKind,
  ProjectFundDisputeFundHolderKind
} from "@jiangkong/shared-domain";

import { isPostgresSerializationFailure } from "./project-operating-constraint";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256 = /^[0-9a-f]{64}$/u;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;

export interface ProjectCashRestrictionIdentityInput {
  projectId: string;
  affiliateAssignmentId: string;
  fundHolderKind: NecessaryExpenseReserveFundHolderKind | ProjectFundDisputeFundHolderKind;
  fundHolderId: string;
  basisKind: string;
  basisBusinessIdOrEvidenceSha256: string;
  currencyCode: "CNY";
}

export function buildProjectCashRestrictionIdentity(
  input: ProjectCashRestrictionIdentityInput,
  sourceType: string
): { economicIdentityKey: string; sourceIdentityKey: string } {
  const economicIdentityKey = sha256Jcs([
    requiredIdentityText(input.projectId),
    requiredIdentityText(input.affiliateAssignmentId),
    input.fundHolderKind,
    requiredIdentityText(input.fundHolderId),
    requiredIdentityText(input.basisKind),
    requiredIdentityText(input.basisBusinessIdOrEvidenceSha256),
    input.currencyCode
  ]);
  return {
    economicIdentityKey,
    sourceIdentityKey: sha256Jcs([economicIdentityKey, sourceType])
  };
}

export function sha256Jcs(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function validateCashRestrictionEvidence(input: {
  idempotencyKey: string;
  evidenceSha256: string;
  occurredAt: string;
}): Date {
  if (!UUID_V4.test(input.idempotencyKey)) {
    throw new BadRequestException("幂等键必须使用 UUIDv4");
  }
  if (!SHA256.test(input.evidenceSha256)) {
    throw new BadRequestException("证据内容哈希必须是 SHA-256");
  }
  if (!DATE_ONLY.test(input.occurredAt)) {
    throw new BadRequestException("业务发生日必须是 YYYY-MM-DD");
  }
  const occurredAtDate = new Date(`${input.occurredAt}T00:00:00.000Z`);
  if (occurredAtDate.toISOString().slice(0, 10) !== input.occurredAt) {
    throw new BadRequestException("业务发生日不是有效日期");
  }
  return occurredAtDate;
}

export function validateCashRestrictionFundHolderKind(kind: string): void {
  if (kind !== "construction_enterprise" && kind !== "participating_company") {
    throw new BadRequestException("资金持有主体只能是施工企业或参与公司");
  }
}

export function validateCashRestrictionAdjustment(input: {
  adjustsEntryId?: string;
  entryKind: string;
  replacementImpacts?: Array<{ operatingImpactEntryId: string; amountCents: string }>;
}) {
  const adjustsEntryId = input.adjustsEntryId?.trim() || undefined;
  if (["release", "technical_reversal"].includes(input.entryKind) !== Boolean(adjustsEntryId)) {
    throw new BadRequestException("释放或技术冲销必须且只能精确引用原确认分录");
  }
  const replacementImpacts = (input.replacementImpacts ?? []).map((replacement) => ({
    operatingImpactEntryId: requiredText(
      replacement.operatingImpactEntryId,
      "替代影响不能为空"
    ),
    amountCents: parsePositiveMoney(replacement.amountCents).toString()
  }));
  if (new Set(replacementImpacts.map((replacement) => replacement.operatingImpactEntryId)).size !== replacementImpacts.length) {
    throw new BadRequestException("同一替代正式影响不能重复关联");
  }
  if (input.entryKind !== "release" && replacementImpacts.length > 0) {
    throw new BadRequestException("只有释放分录可以关联替代正式影响");
  }
  return { adjustsEntryId, replacementImpacts };
}

export function hashEconomicAdvisoryCoordinate(economicIdentityKey: string): string {
  if (!SHA256.test(economicIdentityKey)) {
    throw new BadRequestException("经济身份键格式不正确");
  }
  return createHash("sha256")
    .update(`pol:project-cash-restriction:economic:${economicIdentityKey}`)
    .digest("hex");
}

function canonicalJson(value: unknown, ancestors = new Set<object>()): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") {
    assertUnicodeScalarString(value);
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new TypeError("JCS 不接受非有限数或负零");
    }
    return JSON.stringify(value);
  }
  if (typeof value !== "object") throw new TypeError("JCS 只能包含 JSON 值");
  if (ancestors.has(value)) throw new TypeError("JCS 不接受循环引用");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!(index in value)) throw new TypeError("JCS 不接受数组空洞");
        items.push(canonicalJson(value[index], ancestors));
      }
      return `[${items.join(",")}]`;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("JCS 只接受 plain JSON object");
    }
    const record = value as Record<string, unknown>;
    const keys = Reflect.ownKeys(record);
    if (keys.some((key) => typeof key !== "string")) {
      throw new TypeError("JCS 不接受 symbol key");
    }
    const stringKeys = keys as string[];
    for (const key of stringKeys) {
      assertUnicodeScalarString(key);
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new TypeError("JCS 只接受 enumerable data property");
      }
    }
    stringKeys.sort();
    return `{${stringKeys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key], ancestors)}`)
      .join(",")}}`;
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
        throw new TypeError("JCS 文本包含 lone surrogate");
      }
      index += 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError("JCS 文本包含 lone surrogate");
    }
  }
}

function requiredIdentityText(value: string): string {
  const normalized = value.trim();
  if (!normalized) throw new TypeError("经济身份字段不能为空");
  return normalized;
}

export function parsePositiveMoney(value: string): bigint {
  if (!/^\d+$/u.test(value)) throw new BadRequestException("金额必须使用整数分");
  const amount = BigInt(value);
  if (amount <= 0n || amount > 9_223_372_036_854_775_807n) {
    throw new BadRequestException("金额必须为 PostgreSQL bigint 范围内的正整数分");
  }
  return amount;
}

export function requiredText(value: unknown, message: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new BadRequestException(message);
  return normalized;
}

export function readCashRestrictionReplacements(value: unknown): Array<{
  operatingImpactEntryId: string;
  amountCents: string;
}> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const raw = (value as Record<string, unknown>).replacementImpacts;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    return typeof record.operatingImpactEntryId === "string" &&
      typeof record.amountCents === "string"
      ? [{
          operatingImpactEntryId: record.operatingImpactEntryId,
          amountCents: record.amountCents
        }]
      : [];
  });
}

export function lockCashRestrictionEconomicIdentity(tx: Prisma.TransactionClient, economicIdentityKey: string) {
  return tx.$executeRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended('pol:project-cash-restriction:economic:' || ${economicIdentityKey}, 0)
    )
  `);
}

export function validateCashRestrictionRevision(command: {
  expectedRevision: number;
  expectedFingerprint: string;
  idempotencyKey: string;
}): void {
  if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 1) {
    throw new BadRequestException("expectedRevision 必须是正整数");
  }
  if (!SHA256.test(command.expectedFingerprint)) {
    throw new BadRequestException("expectedFingerprint 必须是 SHA-256");
  }
  if (!UUID_V4.test(command.idempotencyKey)) {
    throw new BadRequestException("幂等键必须使用 UUIDv4");
  }
}

function cashRestrictionDatabaseError(error: unknown) {
  const record = error && typeof error === "object"
    ? error as { code?: unknown; message?: unknown; meta?: { code?: unknown; message?: unknown } }
    : undefined;
  const message = record ? `${String(record.message ?? "")} ${String(record.meta?.message ?? "")}` : "";
  const retryable = isPostgresSerializationFailure(error) ||
    record?.code === "P2034" ||
    [record?.code, record?.meta?.code].some((code) => code === "40001" || code === "40P01") ||
    ["40001", "40P01", "could not serialize access", "deadlock detected"].some((text) => message.includes(text));
  const capacityConflict = record?.code === "23514" || record?.meta?.code === "23514" || message.includes("23514");
  return { message, retryable, capacityConflict };
}

interface CashRestrictionConflictPolicy {
  constraintPrefix: string;
  message: string;
  remainingCapacityMessage?: string;
}

export async function runCashRestrictionTransaction<T>(
  prisma: Pick<PrismaClient, "$transaction">,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  policy: CashRestrictionConflictPolicy
): Promise<T> {
  const transaction = () => prisma.$transaction(work, {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable
  });
  try {
    try {
      return await transaction();
    } catch (error) {
      if (!cashRestrictionDatabaseError(error).retryable) throw error;
      return await transaction();
    }
  } catch (error) {
    const { message, retryable, capacityConflict } = cashRestrictionDatabaseError(error);
    if (retryable || capacityConflict || message.includes(policy.constraintPrefix)) {
      throw new ConflictException(
        policy.remainingCapacityMessage && message.includes(policy.remainingCapacityMessage)
          ? policy.remainingCapacityMessage
          : policy.message
      );
    }
    throw error;
  }
}
