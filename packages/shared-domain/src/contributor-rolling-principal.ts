import { businessAmountFromLegacyCents, normalizeBusinessAmount } from "./business-decimal";

const SCALE = 10_000n;
const LIMIT = 10n ** 24n - 1n;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_FRACTION_PATTERN = /\.(\d+)/u;

export const PRINCIPAL_CONTRIBUTOR_KINDS = [
  "company",
  "construction_enterprise",
  "person",
  "other"
] as const;

export type PrincipalContributorKind = (typeof PRINCIPAL_CONTRIBUTOR_KINDS)[number];

export const PRINCIPAL_ORIGIN_KINDS = ["advance_receipt", "payment_advance"] as const;
export type PrincipalOriginKind = (typeof PRINCIPAL_ORIGIN_KINDS)[number];

export const PRINCIPAL_FORMAL_APPLICATION_STATUSES = [
  "draft",
  "pending",
  "approved",
  "partially_paid",
  "paid",
  "rejected",
  "withdrawn",
  "abandoned"
] as const;
export type PrincipalFormalApplicationStatus =
  (typeof PRINCIPAL_FORMAL_APPLICATION_STATUSES)[number];

export const PRINCIPAL_BACKFILL_RECORD_STATUSES = [
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;
export type PrincipalBackfillRecordStatus =
  (typeof PRINCIPAL_BACKFILL_RECORD_STATUSES)[number];

export interface ContributorKeyInput {
  contributorKind: string;
  contributorId?: string | null;
  contributorName?: string | null;
}

export interface ParsedContributorKey {
  contributorKind: PrincipalContributorKind;
  value: string;
}

export interface RollingPrincipalOriginInput {
  sourceKind: PrincipalOriginKind;
  sourceId: string;
  code?: string | null;
  projectId: string | null;
  projectName?: string | null;
  occurredOn: string;
  createdAt: Date | string | number;
  effectivePrincipalYuan: string;
  originalAmountYuan?: string | null;
  historicalRepaidYuan?: string | null;
  openingTreatment?: string | null;
  scopeKey?: string | null;
  accountName?: string | null;
  contributorName?: string | null;
}

export interface RollingPrincipalFormalApplicationInput {
  id: string;
  sourceKind: PrincipalOriginKind;
  sourceId: string;
  status: PrincipalFormalApplicationStatus | string;
  requestedYuan: string;
  approvedYuan: string | null;
  paidYuan: string;
}

export interface RollingPrincipalBackfillInput {
  id: string;
  amountYuan: string;
  status: PrincipalBackfillRecordStatus | string;
  reversedAt?: Date | string | null;
  paidOn?: string;
}

export interface RollingPrincipalOriginAllocation {
  sourceKind: PrincipalOriginKind;
  sourceId: string;
  code: string | null;
  projectId: string | null;
  projectName: string | null;
  occurredOn: string;
  effectivePrincipalYuan: string;
  originalAmountYuan: string;
  historicalRepaidYuan: string;
  openingTreatment: string | null;
  scopeKey: string | null;
  accountName: string | null;
  contributorName: string | null;
  formalPaidYuan: string;
  formalReservedYuan: string;
  formalOccupiedYuan: string;
  maxBackfillOffsetYuan: string;
  backfillAllocatedYuan: string;
  remainingPrincipalYuan: string;
  availableForFormalApplyYuan: string;
}

export interface ContributorRollingPrincipalSummary {
  contributorKey: string;
  totalPrincipalYuan: string;
  totalFormalPaidYuan: string;
  totalFormalReservedYuan: string;
  totalFormalOccupiedYuan: string;
  totalBackfillRepaidYuan: string;
  totalBackfillAllocatedYuan: string;
  pendingBackfillYuan: string;
  excessRepaidYuan: string;
  netRemainingPrincipalYuan: string;
  totalAvailableForFormalApplyYuan: string;
  originCount: number;
  confirmedBackfillCount: number;
  pendingBackfillCount: number;
}

export interface ContributorRollingPrincipalLedger {
  contributorKey: string;
  origins: RollingPrincipalOriginAllocation[];
  summary: ContributorRollingPrincipalSummary;
}

export interface BackfillImpactPreview {
  proposedAmountYuan: string;
  before: ContributorRollingPrincipalSummary;
  after: ContributorRollingPrincipalSummary;
  newlyAllocatedYuan: string;
  newlyExcessYuan: string;
  allocationsByOrigin: Array<{
    sourceKind: PrincipalOriginKind;
    sourceId: string;
    code: string | null;
    projectId: string | null;
    projectName: string | null;
    occurredOn: string;
    beforeAllocatedYuan: string;
    afterAllocatedYuan: string;
    deltaAllocatedYuan: string;
    beforeRemainingYuan: string;
    afterRemainingYuan: string;
  }>;
}

const VALID_CONTRIBUTOR_KIND_SET = new Set<string>(PRINCIPAL_CONTRIBUTOR_KINDS);
const VALID_APPLICATION_STATUS_SET = new Set<string>(PRINCIPAL_FORMAL_APPLICATION_STATUSES);

/**
 * Normalizes a free-text contributor name for canonical `contributorKey` matching
 * (`person:*` / `other:*`). Mirrors the PostgreSQL backfill expression:
 * `regexp_replace(btrim(replace(name, chr(12288), ' ')), '\s+', ' ', 'g')`.
 */
export function normalizeContributorName(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\u3000/gu, " ").trim().replace(/\s+/gu, " ");
}

/**
 * Builds a canonical `contributorKey` or returns `null` for `unknown` / incomplete inputs.
 */
export function tryBuildContributorKey(input: ContributorKeyInput): string | null {
  switch (input.contributorKind) {
    case "company": {
      const id = typeof input.contributorId === "string" ? input.contributorId.trim() : "";
      return id ? `company:${id}` : null;
    }
    case "construction_enterprise": {
      const id = typeof input.contributorId === "string" ? input.contributorId.trim() : "";
      return id ? `construction_enterprise:${id}` : null;
    }
    case "person": {
      const name = normalizeContributorName(input.contributorName);
      return name ? `person:${name}` : null;
    }
    case "other": {
      const name = normalizeContributorName(input.contributorName);
      return name ? `other:${name}` : null;
    }
    default:
      return null;
  }
}

/**
 * Builds a canonical `contributorKey` and throws when contributor identity is missing or `unknown`.
 */
export function buildContributorKey(input: ContributorKeyInput): string {
  const key = tryBuildContributorKey(input);
  if (!key) {
    throw new Error("出资方资料不完整或类型不支持归集，请明确实际出资方");
  }
  return key;
}

/**
 * Convenience helper for `RegisteredPaymentProjectAdvance.creditorCompanyId`.
 */
export function buildPaymentAdvanceContributorKey(creditorCompanyId: string): string {
  return buildContributorKey({
    contributorKind: "company",
    contributorId: creditorCompanyId
  });
}

/**
 * Parses and validates a canonical `contributorKey`.
 */
export function parseContributorKey(contributorKey: string): ParsedContributorKey {
  if (typeof contributorKey !== "string") {
    throw new Error("出资方归集键格式不正确");
  }
  const trimmed = contributorKey.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx <= 0) {
    throw new Error("出资方归集键格式不正确");
  }
  const kind = trimmed.slice(0, colonIdx);
  const rawValue = trimmed.slice(colonIdx + 1);
  if (!VALID_CONTRIBUTOR_KIND_SET.has(kind)) {
    throw new Error("出资方归集键类型不受支持");
  }
  if (kind === "person" || kind === "other") {
    const normalized = normalizeContributorName(rawValue);
    if (!normalized || normalized !== rawValue) {
      throw new Error("个人或其它出资方归集键名称未规范化");
    }
    return { contributorKind: kind as PrincipalContributorKind, value: normalized };
  }
  const id = rawValue.trim();
  if (!id || id !== rawValue) {
    throw new Error("公司或施工企业出资方归集键标识不能为空");
  }
  return { contributorKind: kind as PrincipalContributorKind, value: id };
}

function parseScaled4NonNegative(value: string, label: string): bigint {
  const normalized = normalizeBusinessAmount(value);
  if (normalized === null) {
    throw new Error(`${label}不能为空`);
  }
  const [integer, fraction = ""] = normalized.split(".");
  const units = BigInt(integer) * SCALE + BigInt(fraction.padEnd(4, "0"));
  if (units < 0n || units > LIMIT) {
    throw new Error(`${label}超出可保存范围`);
  }
  return units;
}

function formatScaled4(units: bigint): string {
  const safe = units < 0n ? 0n : units;
  if (safe > LIMIT) {
    throw new Error("计算结果超出可保存范围");
  }
  return `${safe / SCALE}.${(safe % SCALE).toString().padStart(4, "0")}`;
}

function parseCreatedAtComparable(value: Date | string | number): { ms: number; subMs: number } {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) throw new Error("借入记录创建时间无效");
    return { ms, subMs: 0 };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("借入记录创建时间无效");
    return { ms: value, subMs: 0 };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) throw new Error("借入记录创建时间格式不正确");
    const match = ISO_FRACTION_PATTERN.exec(trimmed);
    const subMsDigits = match ? match[1]!.slice(3, 9).padEnd(6, "0") : "000000";
    const subMs = Number.parseInt(subMsDigits, 10);
    return { ms, subMs: Number.isFinite(subMs) ? subMs : 0 };
  }
  throw new Error("借入记录创建时间无效");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministic FIFO sort order for a contributor's origins:
 * `(occurredOn ASC, createdAt ASC, sourceKind ASC, sourceId ASC)`.
 */
export function compareRollingPrincipalOrigins(
  a: Pick<RollingPrincipalOriginInput, "occurredOn" | "createdAt" | "sourceKind" | "sourceId">,
  b: Pick<RollingPrincipalOriginInput, "occurredOn" | "createdAt" | "sourceKind" | "sourceId">
): number {
  if (!DAY_PATTERN.test(a.occurredOn) || !DAY_PATTERN.test(b.occurredOn)) {
    throw new Error("借入发生日期格式必须为 YYYY-MM-DD");
  }
  const dayCmp = compareText(a.occurredOn, b.occurredOn);
  if (dayCmp !== 0) return dayCmp;

  const tsA = parseCreatedAtComparable(a.createdAt);
  const tsB = parseCreatedAtComparable(b.createdAt);
  if (tsA.ms !== tsB.ms) return tsA.ms - tsB.ms;
  if (tsA.subMs !== tsB.subMs) return tsA.subMs - tsB.subMs;

  const kindCmp = compareText(a.sourceKind, b.sourceKind);
  if (kindCmp !== 0) return kindCmp;

  return compareText(a.sourceId, b.sourceId);
}

/**
 * Converts integer cents from `RegisteredPaymentProjectAdvance.amountCents` into
 * exact 4-decimal yuan string (`DECIMAL(24,4)`).
 */
export function paymentAdvanceCentsToYuan(amountCents: string | bigint): string {
  const yuan = businessAmountFromLegacyCents(amountCents);
  if (yuan === null) {
    throw new Error("公司替项目垫资金额不能为空");
  }
  return yuan;
}

/**
 * Computes the deterministic cross-project FIFO rolling principal deduction projection
 * for a single contributor (`contributorKey`).
 *
 * Formal return applications (`formalOccupiedYuan`) always reserve their quota first;
 * confirmed backfill repayments (`status = 'confirmed' && !reversedAt`) are pooled
 * and allocated chronologically `(occurredOn ASC, createdAt ASC, sourceKind ASC, sourceId ASC)`
 * across remaining capacity `max(0, effectivePrincipal - formalOccupied)`.
 * Any unabsorbed pool becomes `excessRepaidYuan` and automatically offsets future
 * or retroactively entered borrowings under the same `contributorKey`.
 */
export function projectContributorRollingPrincipal(params: {
  contributorKey: string;
  origins: readonly RollingPrincipalOriginInput[];
  applications?: readonly RollingPrincipalFormalApplicationInput[];
  backfills?: readonly RollingPrincipalBackfillInput[];
}): ContributorRollingPrincipalLedger {
  parseContributorKey(params.contributorKey);

  const seenOriginKeys = new Set<string>();
  const sortedOrigins = [...params.origins];
  for (const origin of sortedOrigins) {
    const key = `${origin.sourceKind}\u0000${origin.sourceId}`;
    if (seenOriginKeys.has(key)) {
      throw new Error(`重复的借入本金来源：${origin.sourceKind}:${origin.sourceId}`);
    }
    seenOriginKeys.add(key);
  }
  sortedOrigins.sort(compareRollingPrincipalOrigins);

  const seenAppIds = new Set<string>();
  const appStatsByOrigin = new Map<
    string,
    { formalPaidUnits: bigint; formalOccupiedUnits: bigint }
  >();

  for (const app of params.applications ?? []) {
    if (seenAppIds.has(app.id)) {
      throw new Error(`重复的正式归还申请：${app.id}`);
    }
    seenAppIds.add(app.id);
    if (!VALID_APPLICATION_STATUS_SET.has(app.status)) {
      throw new Error(`未知正式归还申请状态：${app.status}`);
    }
    const originKey = `${app.sourceKind}\u0000${app.sourceId}`;
    if (!seenOriginKeys.has(originKey)) continue;

    const paidUnits = parseScaled4NonNegative(app.paidYuan, "正式已还金额");
    let occupiedUnits = 0n;
    if (app.status === "pending") {
      occupiedUnits = parseScaled4NonNegative(app.requestedYuan, "正式申请归还金额");
    } else if (
      app.status === "approved" ||
      app.status === "partially_paid" ||
      app.status === "paid"
    ) {
      occupiedUnits =
        app.approvedYuan === null
          ? 0n
          : parseScaled4NonNegative(app.approvedYuan, "正式批准归还金额");
    }

    const current = appStatsByOrigin.get(originKey) ?? {
      formalPaidUnits: 0n,
      formalOccupiedUnits: 0n
    };
    current.formalPaidUnits += paidUnits;
    current.formalOccupiedUnits += occupiedUnits;
    appStatsByOrigin.set(originKey, current);
  }

  const seenBackfillIds = new Set<string>();
  let totalBackfillRepaidUnits = 0n;
  let pendingBackfillUnits = 0n;
  let confirmedBackfillCount = 0;
  let pendingBackfillCount = 0;

  for (const backfill of params.backfills ?? []) {
    if (seenBackfillIds.has(backfill.id)) {
      throw new Error(`重复的已归还本金补录记录：${backfill.id}`);
    }
    seenBackfillIds.add(backfill.id);
    const amountUnits = parseScaled4NonNegative(backfill.amountYuan, "补录归还金额");
    if (backfill.reversedAt) continue;
    if (backfill.status === "confirmed") {
      totalBackfillRepaidUnits += amountUnits;
      confirmedBackfillCount += 1;
    } else if (backfill.status === "pending_review") {
      pendingBackfillUnits += amountUnits;
      pendingBackfillCount += 1;
    }
  }

  let remainingPool = totalBackfillRepaidUnits;
  let totalPrincipalUnits = 0n;
  let totalFormalPaidUnits = 0n;
  let totalFormalReservedUnits = 0n;
  let totalFormalOccupiedUnits = 0n;
  let totalBackfillAllocatedUnits = 0n;
  let netRemainingPrincipalUnits = 0n;
  let totalAvailableForFormalApplyUnits = 0n;

  const allocatedOrigins: RollingPrincipalOriginAllocation[] = sortedOrigins.map((origin) => {
    const effectivePrincipalUnits = parseScaled4NonNegative(
      origin.effectivePrincipalYuan,
      "有效借入本金"
    );
    const originalAmountUnits =
      origin.originalAmountYuan !== undefined && origin.originalAmountYuan !== null
        ? parseScaled4NonNegative(origin.originalAmountYuan, "原借入金额")
        : effectivePrincipalUnits;
    const historicalRepaidUnits =
      origin.historicalRepaidYuan !== undefined && origin.historicalRepaidYuan !== null
        ? parseScaled4NonNegative(origin.historicalRepaidYuan, "历史已还金额")
        : 0n;

    const stats = appStatsByOrigin.get(`${origin.sourceKind}\u0000${origin.sourceId}`) ?? {
      formalPaidUnits: 0n,
      formalOccupiedUnits: 0n
    };
    const formalPaidUnits = stats.formalPaidUnits;
    const formalOccupiedUnits = stats.formalOccupiedUnits;
    const formalReservedUnits =
      formalOccupiedUnits > formalPaidUnits ? formalOccupiedUnits - formalPaidUnits : 0n;

    const maxBackfillOffsetUnits =
      effectivePrincipalUnits > formalOccupiedUnits
        ? effectivePrincipalUnits - formalOccupiedUnits
        : 0n;
    const backfillAllocatedUnits =
      remainingPool < maxBackfillOffsetUnits ? remainingPool : maxBackfillOffsetUnits;
    remainingPool -= backfillAllocatedUnits;

    const rawRemaining = effectivePrincipalUnits - formalPaidUnits - backfillAllocatedUnits;
    const remainingPrincipalUnits = rawRemaining > 0n ? rawRemaining : 0n;

    const rawAvailable = effectivePrincipalUnits - formalOccupiedUnits - backfillAllocatedUnits;
    const availableForFormalApplyUnits = rawAvailable > 0n ? rawAvailable : 0n;

    totalPrincipalUnits += effectivePrincipalUnits;
    totalFormalPaidUnits += formalPaidUnits;
    totalFormalReservedUnits += formalReservedUnits;
    totalFormalOccupiedUnits += formalOccupiedUnits;
    totalBackfillAllocatedUnits += backfillAllocatedUnits;
    netRemainingPrincipalUnits += remainingPrincipalUnits;
    totalAvailableForFormalApplyUnits += availableForFormalApplyUnits;

    return {
      sourceKind: origin.sourceKind,
      sourceId: origin.sourceId,
      code: origin.code ?? null,
      projectId: origin.projectId ?? null,
      projectName: origin.projectName ?? null,
      occurredOn: origin.occurredOn,
      effectivePrincipalYuan: formatScaled4(effectivePrincipalUnits),
      originalAmountYuan: formatScaled4(originalAmountUnits),
      historicalRepaidYuan: formatScaled4(historicalRepaidUnits),
      openingTreatment: origin.openingTreatment ?? null,
      scopeKey: origin.scopeKey ?? null,
      accountName: origin.accountName ?? null,
      contributorName: origin.contributorName ?? null,
      formalPaidYuan: formatScaled4(formalPaidUnits),
      formalReservedYuan: formatScaled4(formalReservedUnits),
      formalOccupiedYuan: formatScaled4(formalOccupiedUnits),
      maxBackfillOffsetYuan: formatScaled4(maxBackfillOffsetUnits),
      backfillAllocatedYuan: formatScaled4(backfillAllocatedUnits),
      remainingPrincipalYuan: formatScaled4(remainingPrincipalUnits),
      availableForFormalApplyYuan: formatScaled4(availableForFormalApplyUnits)
    };
  });

  const excessRepaidUnits = remainingPool;

  return {
    contributorKey: params.contributorKey.trim(),
    origins: allocatedOrigins,
    summary: {
      contributorKey: params.contributorKey.trim(),
      totalPrincipalYuan: formatScaled4(totalPrincipalUnits),
      totalFormalPaidYuan: formatScaled4(totalFormalPaidUnits),
      totalFormalReservedYuan: formatScaled4(totalFormalReservedUnits),
      totalFormalOccupiedYuan: formatScaled4(totalFormalOccupiedUnits),
      totalBackfillRepaidYuan: formatScaled4(totalBackfillRepaidUnits),
      totalBackfillAllocatedYuan: formatScaled4(totalBackfillAllocatedUnits),
      pendingBackfillYuan: formatScaled4(pendingBackfillUnits),
      excessRepaidYuan: formatScaled4(excessRepaidUnits),
      netRemainingPrincipalYuan: formatScaled4(netRemainingPrincipalUnits),
      totalAvailableForFormalApplyYuan: formatScaled4(totalAvailableForFormalApplyUnits),
      originCount: allocatedOrigins.length,
      confirmedBackfillCount,
      pendingBackfillCount
    }
  };
}

/**
 * Simulates adding a proposed confirmed backfill repayment to preview how much
 * offsets existing unpaid principal vs. adds to `excessRepaidYuan`.
 */
export function previewPrincipalRepaymentBackfillImpact(params: {
  contributorKey: string;
  origins: readonly RollingPrincipalOriginInput[];
  applications?: readonly RollingPrincipalFormalApplicationInput[];
  backfills?: readonly RollingPrincipalBackfillInput[];
  proposedAmountYuan: string;
}): BackfillImpactPreview {
  const proposedUnits = parseScaled4NonNegative(params.proposedAmountYuan, "预计归还金额");
  if (proposedUnits <= 0n) {
    throw new Error("预计归还金额必须大于 0");
  }
  const normalizedProposed = formatScaled4(proposedUnits);

  const before = projectContributorRollingPrincipal({
    contributorKey: params.contributorKey,
    origins: params.origins,
    applications: params.applications,
    backfills: params.backfills
  });

  const after = projectContributorRollingPrincipal({
    contributorKey: params.contributorKey,
    origins: params.origins,
    applications: params.applications,
    backfills: [
      ...(params.backfills ?? []),
      {
        id: "__preview_proposed_backfill__",
        amountYuan: normalizedProposed,
        status: "confirmed",
        reversedAt: null
      }
    ]
  });

  const newlyAllocatedUnits =
    parseScaled4NonNegative(after.summary.totalBackfillAllocatedYuan, "核销合计") -
    parseScaled4NonNegative(before.summary.totalBackfillAllocatedYuan, "原核销合计");
  const newlyExcessUnits =
    parseScaled4NonNegative(after.summary.excessRepaidYuan, "超还余额") -
    parseScaled4NonNegative(before.summary.excessRepaidYuan, "原超还余额");

  const afterByOrigin = new Map(
    after.origins.map((origin) => [`${origin.sourceKind}\u0000${origin.sourceId}`, origin])
  );

  const allocationsByOrigin = before.origins.map((origin) => {
    const next = afterByOrigin.get(`${origin.sourceKind}\u0000${origin.sourceId}`)!;
    const beforeAlloc = parseScaled4NonNegative(origin.backfillAllocatedYuan, "原抵扣额");
    const afterAlloc = parseScaled4NonNegative(next.backfillAllocatedYuan, "新抵扣额");
    return {
      sourceKind: origin.sourceKind,
      sourceId: origin.sourceId,
      code: origin.code,
      projectId: origin.projectId,
      projectName: origin.projectName,
      occurredOn: origin.occurredOn,
      beforeAllocatedYuan: origin.backfillAllocatedYuan,
      afterAllocatedYuan: next.backfillAllocatedYuan,
      deltaAllocatedYuan: formatScaled4(afterAlloc - beforeAlloc),
      beforeRemainingYuan: origin.remainingPrincipalYuan,
      afterRemainingYuan: next.remainingPrincipalYuan
    };
  });

  return {
    proposedAmountYuan: normalizedProposed,
    before: before.summary,
    after: after.summary,
    newlyAllocatedYuan: formatScaled4(newlyAllocatedUnits),
    newlyExcessYuan: formatScaled4(newlyExcessUnits),
    allocationsByOrigin
  };
}

export function findRollingPrincipalOrigin(
  ledger: ContributorRollingPrincipalLedger,
  sourceKind: PrincipalOriginKind,
  sourceId: string
): RollingPrincipalOriginAllocation | null {
  return (
    ledger.origins.find(
      (item) => item.sourceKind === sourceKind && item.sourceId === sourceId
    ) ?? null
  );
}
