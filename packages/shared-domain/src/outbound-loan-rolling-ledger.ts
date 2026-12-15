import { chinaDateOnly } from "./business-date";
import { businessAmountToLegacyCents, normalizeBusinessAmount } from "./business-decimal";
import {
  normalizeContributorName,
  tryBuildContributorKey
} from "./contributor-rolling-principal";

const SCALE = 10_000n;
const CENT_UNITS = 100n;
const LIMIT = 10n ** 24n - 1n;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_FRACTION_PATTERN = /\.(\d+)/u;
const MS_PER_DAY = 86_400_000;

export const OUTBOUND_LOAN_BORROWER_KINDS = [
  "construction_enterprise",
  "person",
  "other"
] as const;

export type OutboundLoanBorrowerKind = (typeof OUTBOUND_LOAN_BORROWER_KINDS)[number];

export const OUTBOUND_LOAN_ORIGIN_KINDS = [
  "approved_disbursement",
  "backfill_loan"
] as const;

export type OutboundLoanOriginKind = (typeof OUTBOUND_LOAN_ORIGIN_KINDS)[number];

export const OUTBOUND_LOAN_FUNDING_CHANNELS = [
  "company",
  "public_cash",
  "external_channel"
] as const;

export type OutboundLoanFundingChannel = (typeof OUTBOUND_LOAN_FUNDING_CHANNELS)[number];

export const OUTBOUND_LOAN_REDUCTION_KINDS = [
  "repayment",
  "contract_offset",
  "bilateral_offset"
] as const;

export type OutboundLoanReductionKind = (typeof OUTBOUND_LOAN_REDUCTION_KINDS)[number];

export const OUTBOUND_LOAN_FIVE_STATE_STATUSES = [
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;

export type OutboundLoanFiveStateStatus =
  (typeof OUTBOUND_LOAN_FIVE_STATE_STATUSES)[number];

export const OUTBOUND_LOAN_WRITE_OFF_STATUSES = [
  "draft",
  "approval_pending",
  "in_approval",
  "pending",
  "approved",
  "confirmed",
  "rejected",
  "approval_rejected",
  "withdrawn",
  "cancelled",
  "reversed"
] as const;

export type OutboundLoanWriteOffStatus =
  (typeof OUTBOUND_LOAN_WRITE_OFF_STATUSES)[number];

export interface OutboundLoanCounterpartyKeyInput {
  borrowerKind: string;
  borrowerBusinessPartyId?: string | null;
  borrowerName?: string | null;
}

export interface ParsedOutboundLoanCounterpartyKey {
  borrowerKind: OutboundLoanBorrowerKind;
  value: string;
}

export interface OutboundLoanOriginInput {
  originKind: OutboundLoanOriginKind;
  originId: string;
  loanId?: string | null;
  code?: string | null;
  projectId: string | null;
  projectName?: string | null;
  occurredOn: string;
  createdAt: Date | string | number;
  principalYuan: string;
  fundingChannel: OutboundLoanFundingChannel;
  sourceCompanyEntityId?: string | null;
  sourceCompanyEntityName?: string | null;
  sourceAccountId?: string | null;
  sourceAccountName?: string | null;
  expectedRepayOn?: string | null;
  borrowerName?: string | null;
}

export interface OutboundLoanWriteOffInput {
  id: string;
  originKind: OutboundLoanOriginKind;
  originId: string;
  amountYuan: string;
  status: OutboundLoanWriteOffStatus | string;
  reversedAt?: Date | string | null;
}

export interface OutboundLoanReductionInput {
  kind: OutboundLoanReductionKind;
  id: string;
  amountYuan: string;
  status: OutboundLoanFiveStateStatus | string;
  reversedAt?: Date | string | null;
  occurredOn?: string | null;
  createdAt?: Date | string | number | null;
}

export interface OutboundLoanOriginAllocation {
  originKind: OutboundLoanOriginKind;
  originId: string;
  loanId: string | null;
  code: string | null;
  projectId: string | null;
  projectName: string | null;
  occurredOn: string;
  fundingChannel: OutboundLoanFundingChannel;
  sourceCompanyEntityId: string | null;
  sourceCompanyEntityName: string | null;
  sourceAccountId: string | null;
  sourceAccountName: string | null;
  expectedRepayOn: string | null;
  borrowerName: string | null;
  principalYuan: string;
  confirmedWriteOffYuan: string;
  pendingWriteOffYuan: string;
  collectiblePrincipalYuan: string;
  allocatedReductionYuan: string;
  remainingPrincipalYuan: string;
  availableForWriteOffYuan: string;
}

export interface OutboundLoanRollingSummary {
  counterpartyKey: string;
  totalPrincipalYuan: string;
  totalConfirmedWriteOffYuan: string;
  totalPendingWriteOffYuan: string;
  totalCollectiblePrincipalYuan: string;
  totalConfirmedRepaymentYuan: string;
  totalConfirmedContractOffsetYuan: string;
  totalConfirmedBilateralOffsetYuan: string;
  totalReductionPoolYuan: string;
  totalAllocatedReductionYuan: string;
  pendingReductionYuan: string;
  excessReceivedYuan: string;
  netRemainingPrincipalYuan: string;
  totalAvailableForWriteOffYuan: string;
  originCount: number;
  confirmedWriteOffCount: number;
  pendingWriteOffCount: number;
  confirmedRepaymentCount: number;
  confirmedContractOffsetCount: number;
  confirmedBilateralOffsetCount: number;
  pendingReductionCount: number;
}

export interface OutboundLoanRollingLedger {
  counterpartyKey: string;
  origins: OutboundLoanOriginAllocation[];
  summary: OutboundLoanRollingSummary;
}

export interface OutboundLoanReductionImpactPreview {
  proposedKind: OutboundLoanReductionKind;
  proposedAmountYuan: string;
  before: OutboundLoanRollingSummary;
  after: OutboundLoanRollingSummary;
  newlyAllocatedYuan: string;
  newlyExcessYuan: string;
  allocationsByOrigin: Array<{
    originKind: OutboundLoanOriginKind;
    originId: string;
    loanId: string | null;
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

export interface PlanContractPaymentOutboundLoanOffsetInput {
  counterpartyKey: string;
  /**
   * Company entity bearing/paying the contract payment execution
   * (`paymentExecution.companyEntityIdSnapshot`). When non-empty, any consumed
   * `fundingChannel === "company"` slice whose `sourceCompanyEntityId` differs
   * from `paymentCompanyEntityId` generates an inter-entity obligation
   * (`originalDebtorCompanyId = paymentCompanyEntityId`,
   * `creditorCompanyId = sourceCompanyEntityId`).
   */
  paymentCompanyEntityId: string | null;
  offsetAmountYuan: string;
  origins: readonly OutboundLoanOriginInput[];
  writeOffs?: readonly OutboundLoanWriteOffInput[];
  existingReductions?: readonly OutboundLoanReductionInput[];
}

export interface OutboundLoanContractOffsetSlice {
  sliceOrder: number;
  originKind: OutboundLoanOriginKind;
  originId: string;
  loanId: string | null;
  code: string | null;
  projectId: string | null;
  projectName: string | null;
  occurredOn: string;
  fundingChannel: OutboundLoanFundingChannel;
  sourceCompanyEntityId: string | null;
  sourceCompanyEntityName: string | null;
  sourceAccountId: string | null;
  sourceAccountName: string | null;
  beforeRemainingPrincipalYuan: string;
  sliceYuan: string;
  afterRemainingPrincipalYuan: string;
  isCrossCompany: boolean;
}

export interface OutboundLoanCrossCompanyObligation {
  originalDebtorCompanyId: string;
  creditorCompanyId: string;
  creditorCompanyName: string | null;
  amountYuan: string;
  amountCents: string;
  sliceCount: number;
  originRefs: Array<{
    originKind: OutboundLoanOriginKind;
    originId: string;
    sliceYuan: string;
  }>;
}

export interface OutboundLoanContractOffsetPlan {
  counterpartyKey: string;
  paymentCompanyEntityId: string | null;
  offsetAmountYuan: string;
  totalSlicedYuan: string;
  sameCompanyOffsetYuan: string;
  crossCompanyOffsetYuan: string;
  publicCashOffsetYuan: string;
  externalChannelOffsetYuan: string;
  unattributedCompanyOffsetYuan: string;
  slices: OutboundLoanContractOffsetSlice[];
  interEntityObligations: OutboundLoanCrossCompanyObligation[];
  beforeSummary: OutboundLoanRollingSummary;
  afterSummary: OutboundLoanRollingSummary;
}

export interface OutboundLoanOverdueInput {
  expectedRepayOn: string | null | undefined;
  remainingPrincipalYuan: string;
  /**
   * Reference date/instant interpreted in Beijing time (`Asia/Shanghai`).
   * Accepts a `YYYY-MM-DD` string, an ISO timestamp string, or a `Date`.
   * Defaults to current Beijing date (`chinaDateOnly()`).
   */
  asOf?: Date | string;
}

export interface OutboundLoanOverdueStatus {
  isOverdue: boolean;
  overdueDays: number;
  expectedRepayOn: string | null;
  asOfDate: string;
}

export interface OutboundLoanOverdueFromOriginsInput {
  expectedRepayOn: string | null | undefined;
  origins: readonly Pick<OutboundLoanOriginAllocation, "remainingPrincipalYuan">[];
  asOf?: Date | string;
}

export interface OutboundLoanOverdueFromOriginsResult extends OutboundLoanOverdueStatus {
  remainingPrincipalYuan: string;
}

const VALID_BORROWER_KIND_SET = new Set<string>(OUTBOUND_LOAN_BORROWER_KINDS);
const VALID_ORIGIN_KIND_SET = new Set<string>(OUTBOUND_LOAN_ORIGIN_KINDS);
const VALID_FUNDING_CHANNEL_SET = new Set<string>(OUTBOUND_LOAN_FUNDING_CHANNELS);
const VALID_REDUCTION_KIND_SET = new Set<string>(OUTBOUND_LOAN_REDUCTION_KINDS);
const VALID_FIVE_STATE_STATUS_SET = new Set<string>(OUTBOUND_LOAN_FIVE_STATE_STATUSES);
const VALID_WRITE_OFF_STATUS_SET = new Set<string>(OUTBOUND_LOAN_WRITE_OFF_STATUSES);
const CONFIRMED_WRITE_OFF_STATUS_SET = new Set<string>(["approved", "confirmed"]);
const PENDING_WRITE_OFF_STATUS_SET = new Set<string>([
  "approval_pending",
  "in_approval",
  "pending"
]);

/**
 * Builds a canonical `counterpartyKey` in the exact same namespace as
 * `RegisteredFundAdvanceReceipt.contributorKey` (reusing `normalizeContributorName`),
 * or returns `null` when borrower identity is incomplete or unsupported (including
 * internal `company` entities which must use Company Transfer V2 instead).
 */
export function tryBuildOutboundLoanCounterpartyKey(
  input: OutboundLoanCounterpartyKeyInput
): string | null {
  switch (input.borrowerKind) {
    case "construction_enterprise":
      return tryBuildContributorKey({
        contributorKind: "construction_enterprise",
        contributorId: input.borrowerBusinessPartyId
      });
    case "person":
      return tryBuildContributorKey({
        contributorKind: "person",
        contributorName: input.borrowerName
      });
    case "other":
      return tryBuildContributorKey({
        contributorKind: "other",
        contributorName: input.borrowerName
      });
    default:
      return null;
  }
}

/**
 * Builds a canonical outbound-loan `counterpartyKey` and throws when borrower
 * identity is missing, unsupported, or refers to an internal `company`.
 */
export function buildOutboundLoanCounterpartyKey(
  input: OutboundLoanCounterpartyKeyInput
): string {
  if (input.borrowerKind === "company") {
    throw new Error("我方旗下公司之间借款请使用公司互转台账，不可作为对外出借对象");
  }
  const key = tryBuildOutboundLoanCounterpartyKey(input);
  if (!key) {
    throw new Error("借款人资料不完整或类型不支持归集，请明确实际借款人");
  }
  return key;
}

/**
 * Parses and validates a canonical outbound-loan `counterpartyKey`.
 */
export function parseOutboundLoanCounterpartyKey(
  counterpartyKey: string
): ParsedOutboundLoanCounterpartyKey {
  if (typeof counterpartyKey !== "string") {
    throw new Error("借款人归集键格式不正确");
  }
  const trimmed = counterpartyKey.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx <= 0) {
    throw new Error("借款人归集键格式不正确");
  }
  const kind = trimmed.slice(0, colonIdx);
  const rawValue = trimmed.slice(colonIdx + 1);
  if (kind === "company") {
    throw new Error("我方旗下公司归集键不适用于对外出借台账");
  }
  if (!VALID_BORROWER_KIND_SET.has(kind)) {
    throw new Error("借款人归集键类型不受支持");
  }
  if (kind === "person" || kind === "other") {
    const normalized = normalizeContributorName(rawValue);
    if (!normalized || normalized !== rawValue) {
      throw new Error("个人或外部单位借款人归集键名称未规范化");
    }
    return { borrowerKind: kind as OutboundLoanBorrowerKind, value: normalized };
  }
  const id = rawValue.trim();
  if (!id || id !== rawValue) {
    throw new Error("施工企业借款人归集键标识不能为空");
  }
  return { borrowerKind: kind as OutboundLoanBorrowerKind, value: id };
}

function assertValidChinaDateOnly(value: string, label: string): string {
  if (typeof value !== "string" || !DAY_PATTERN.test(value) || value.startsWith("0000-")) {
    throw new Error(`${label}格式必须为有效的 YYYY-MM-DD 日期`);
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(utc.getTime()) ||
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() + 1 !== month ||
    utc.getUTCDate() !== day
  ) {
    throw new Error(`${label}格式必须为有效的 YYYY-MM-DD 日期`);
  }
  return value;
}

function toUtcDayNumber(dateOnly: string, label: string): number {
  assertValidChinaDateOnly(dateOnly, label);
  const [yearStr, monthStr, dayStr] = dateOnly.split("-");
  return Math.trunc(
    Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr)) / MS_PER_DAY
  );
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

function parseCreatedAtComparable(
  value: Date | string | number,
  label = "对外出借记录创建时间"
): { ms: number; subMs: number } {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) throw new Error(`${label}无效`);
    return { ms, subMs: 0 };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${label}无效`);
    return { ms: value, subMs: 0 };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) throw new Error(`${label}格式不正确`);
    const match = ISO_FRACTION_PATTERN.exec(trimmed);
    const subMsDigits = match ? match[1]!.slice(3, 9).padEnd(6, "0") : "000000";
    const subMs = Number.parseInt(subMsDigits, 10);
    return { ms, subMs: Number.isFinite(subMs) ? subMs : 0 };
  }
  throw new Error(`${label}无效`);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeOptionalId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function makeSyntheticReductionId(
  existingReductions: readonly OutboundLoanReductionInput[] | undefined,
  kind: OutboundLoanReductionKind,
  base: string
): string {
  const existing = new Set(
    (existingReductions ?? [])
      .filter((r) => r.kind === kind)
      .map((r) => r.id.trim())
  );
  let candidate = base;
  let suffix = 1;
  while (existing.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * Deterministic FIFO sort order for outbound loan origins:
 * `(occurredOn ASC, createdAt ASC, originKind ASC, originId ASC)`.
 */
export function compareOutboundLoanOrigins(
  a: Pick<OutboundLoanOriginInput, "occurredOn" | "createdAt" | "originKind" | "originId">,
  b: Pick<OutboundLoanOriginInput, "occurredOn" | "createdAt" | "originKind" | "originId">
): number {
  assertValidChinaDateOnly(a.occurredOn, "出借发生日期");
  assertValidChinaDateOnly(b.occurredOn, "出借发生日期");
  const dayCmp = compareText(a.occurredOn, b.occurredOn);
  if (dayCmp !== 0) return dayCmp;

  const tsA = parseCreatedAtComparable(a.createdAt, "出借记录创建时间");
  const tsB = parseCreatedAtComparable(b.createdAt, "出借记录创建时间");
  if (tsA.ms !== tsB.ms) return tsA.ms - tsB.ms;
  if (tsA.subMs !== tsB.subMs) return tsA.subMs - tsB.subMs;

  const kindCmp = compareText(a.originKind, b.originKind);
  if (kindCmp !== 0) return kindCmp;

  return compareText(a.originId, b.originId);
}

/**
 * Deterministic chronological sort order for outbound loan reduction records:
 * `(occurredOn ASC, createdAt ASC, kind ASC, id ASC)`.
 */
export function compareOutboundLoanReductions(
  a: {
    occurredOn: string;
    createdAt: Date | string | number;
    kind: OutboundLoanReductionKind;
    id: string;
  },
  b: {
    occurredOn: string;
    createdAt: Date | string | number;
    kind: OutboundLoanReductionKind;
    id: string;
  }
): number {
  assertValidChinaDateOnly(a.occurredOn, "减债发生日期");
  assertValidChinaDateOnly(b.occurredOn, "减债发生日期");
  const dayCmp = compareText(a.occurredOn, b.occurredOn);
  if (dayCmp !== 0) return dayCmp;

  const tsA = parseCreatedAtComparable(a.createdAt, "减债记录创建时间");
  const tsB = parseCreatedAtComparable(b.createdAt, "减债记录创建时间");
  if (tsA.ms !== tsB.ms) return tsA.ms - tsB.ms;
  if (tsA.subMs !== tsB.subMs) return tsA.subMs - tsB.subMs;

  const kindCmp = compareText(a.kind, b.kind);
  if (kindCmp !== 0) return kindCmp;

  return compareText(a.id, b.id);
}

/**
 * Computes the deterministic cross-project FIFO rolling deduction projection
 * for a single borrower (`counterpartyKey`).
 *
 * Processing order:
 * 1. Sort all active outbound origins by `(occurredOn ASC, createdAt ASC, originKind ASC, originId ASC)`.
 * 2. Apply origin-specific confirmed bad-debt write-offs first:
 *    `collectiblePrincipal = max(0, principal - confirmedWriteOff)`.
 *    Pending write-offs (`approval_pending` / `in_approval` / `pending`) are tracked per origin
 *    as concurrent over-write-off protection (`availableForWriteOff = max(0, remainingPrincipal - pendingWriteOff)`).
 * 3. Pool all confirmed non-reversed reductions (`repayment + contract_offset + bilateral_offset`)
 *    and allocate strictly in FIFO order against each origin's `collectiblePrincipal`.
 * 4. Any unabsorbed reduction pool becomes `excessReceivedYuan` (`>= 0`) and automatically offsets
 *    retroactive or future outbound loans under the same `counterpartyKey`.
 */
export function projectOutboundLoanRollingLedger(params: {
  counterpartyKey: string;
  origins: readonly OutboundLoanOriginInput[];
  writeOffs?: readonly OutboundLoanWriteOffInput[];
  reductions?: readonly OutboundLoanReductionInput[];
}): OutboundLoanRollingLedger {
  parseOutboundLoanCounterpartyKey(params.counterpartyKey);

  const seenOriginKeys = new Set<string>();
  const normalizedOrigins: Array<{
    origin: OutboundLoanOriginInput;
    originId: string;
    sourceCompanyEntityId: string | null;
    expectedRepayOn: string | null;
  }> = [];

  for (const origin of params.origins) {
    if (!VALID_ORIGIN_KIND_SET.has(origin.originKind)) {
      throw new Error(`未知对外出借来源类型：${String(origin.originKind)}`);
    }
    const originId = normalizeOptionalId(origin.originId);
    if (!originId) {
      throw new Error("对外出借来源标识不能为空");
    }
    if (!VALID_FUNDING_CHANNEL_SET.has(origin.fundingChannel)) {
      throw new Error(`未知对外出借放款渠道：${String(origin.fundingChannel)}`);
    }
    assertValidChinaDateOnly(origin.occurredOn, "出借发生日期");
    parseCreatedAtComparable(origin.createdAt, "出借记录创建时间");

    const sourceCompanyEntityId = normalizeOptionalId(origin.sourceCompanyEntityId);
    if (origin.fundingChannel === "company" && !sourceCompanyEntityId) {
      throw new Error(`公司对公户出借来源缺少所属公司主体：${origin.originKind}:${originId}`);
    }
    if (origin.fundingChannel === "public_cash" && sourceCompanyEntityId) {
      throw new Error(`公共现金出借来源不能绑定具体公司主体：${origin.originKind}:${originId}`);
    }

    const expectedRepayOn =
      origin.expectedRepayOn !== undefined &&
      origin.expectedRepayOn !== null &&
      origin.expectedRepayOn.trim() !== ""
        ? assertValidChinaDateOnly(origin.expectedRepayOn.trim(), "约定归还日期")
        : null;

    const key = `${origin.originKind}\u0000${originId}`;
    if (seenOriginKeys.has(key)) {
      throw new Error(`重复的对外出借来源：${origin.originKind}:${originId}`);
    }
    seenOriginKeys.add(key);

    normalizedOrigins.push({
      origin: { ...origin, originId },
      originId,
      sourceCompanyEntityId,
      expectedRepayOn
    });
  }

  normalizedOrigins.sort((a, b) => compareOutboundLoanOrigins(a.origin, b.origin));

  const seenWriteOffIds = new Set<string>();
  const writeOffStatsByOrigin = new Map<
    string,
    { confirmedUnits: bigint; pendingUnits: bigint }
  >();
  let confirmedWriteOffCount = 0;
  let pendingWriteOffCount = 0;

  for (const writeOff of params.writeOffs ?? []) {
    const id = normalizeOptionalId(writeOff.id);
    if (!id) {
      throw new Error("坏账核销记录标识不能为空");
    }
    if (seenWriteOffIds.has(id)) {
      throw new Error(`重复的坏账核销记录：${id}`);
    }
    seenWriteOffIds.add(id);

    if (!VALID_ORIGIN_KIND_SET.has(writeOff.originKind)) {
      throw new Error(`未知坏账核销来源类型：${String(writeOff.originKind)}`);
    }
    if (!VALID_WRITE_OFF_STATUS_SET.has(writeOff.status)) {
      throw new Error(`未知坏账核销状态：${writeOff.status}`);
    }
    const amountUnits = parseScaled4NonNegative(writeOff.amountYuan, "坏账核销金额");
    if (writeOff.reversedAt) continue;

    const targetOriginId = normalizeOptionalId(writeOff.originId);
    if (!targetOriginId) {
      throw new Error(`坏账核销记录缺少来源标识：${id}`);
    }
    const originKey = `${writeOff.originKind}\u0000${targetOriginId}`;
    if (!seenOriginKeys.has(originKey)) continue;

    const current = writeOffStatsByOrigin.get(originKey) ?? {
      confirmedUnits: 0n,
      pendingUnits: 0n
    };
    if (CONFIRMED_WRITE_OFF_STATUS_SET.has(writeOff.status)) {
      current.confirmedUnits += amountUnits;
      confirmedWriteOffCount += 1;
    } else if (PENDING_WRITE_OFF_STATUS_SET.has(writeOff.status)) {
      current.pendingUnits += amountUnits;
      pendingWriteOffCount += 1;
    }
    writeOffStatsByOrigin.set(originKey, current);
  }

  const seenReductionKeys = new Set<string>();
  let totalConfirmedRepaymentUnits = 0n;
  let totalConfirmedContractOffsetUnits = 0n;
  let totalConfirmedBilateralOffsetUnits = 0n;
  let pendingReductionUnits = 0n;
  let confirmedRepaymentCount = 0;
  let confirmedContractOffsetCount = 0;
  let confirmedBilateralOffsetCount = 0;
  let pendingReductionCount = 0;

  for (const reduction of params.reductions ?? []) {
    if (!VALID_REDUCTION_KIND_SET.has(reduction.kind)) {
      throw new Error(`未知对外出借减债类型：${String(reduction.kind)}`);
    }
    const id = normalizeOptionalId(reduction.id);
    if (!id) {
      throw new Error("对外出借减债记录标识不能为空");
    }
    const dedupeKey = `${reduction.kind}\u0000${id}`;
    if (seenReductionKeys.has(dedupeKey)) {
      throw new Error(`重复的对外出借减债记录：${reduction.kind}:${id}`);
    }
    seenReductionKeys.add(dedupeKey);

    if (!VALID_FIVE_STATE_STATUS_SET.has(reduction.status)) {
      throw new Error(`未知对外出借减债记录状态：${reduction.status}`);
    }
    const amountUnits = parseScaled4NonNegative(reduction.amountYuan, "减债金额");
    if (reduction.reversedAt) continue;

    if (reduction.status === "confirmed") {
      if (reduction.kind === "repayment") {
        totalConfirmedRepaymentUnits += amountUnits;
        confirmedRepaymentCount += 1;
      } else if (reduction.kind === "contract_offset") {
        totalConfirmedContractOffsetUnits += amountUnits;
        confirmedContractOffsetCount += 1;
      } else {
        totalConfirmedBilateralOffsetUnits += amountUnits;
        confirmedBilateralOffsetCount += 1;
      }
    } else if (reduction.status === "pending_review") {
      pendingReductionUnits += amountUnits;
      pendingReductionCount += 1;
    }
  }

  const totalReductionPoolUnits =
    totalConfirmedRepaymentUnits +
    totalConfirmedContractOffsetUnits +
    totalConfirmedBilateralOffsetUnits;

  let remainingPool = totalReductionPoolUnits;
  let totalPrincipalUnits = 0n;
  let totalConfirmedWriteOffUnits = 0n;
  let totalPendingWriteOffUnits = 0n;
  let totalCollectiblePrincipalUnits = 0n;
  let totalAllocatedReductionUnits = 0n;
  let netRemainingPrincipalUnits = 0n;
  let totalAvailableForWriteOffUnits = 0n;

  const allocatedOrigins: OutboundLoanOriginAllocation[] = normalizedOrigins.map(
    ({ origin, originId, sourceCompanyEntityId, expectedRepayOn }) => {
      const principalUnits = parseScaled4NonNegative(origin.principalYuan, "出借本金");
      const stats = writeOffStatsByOrigin.get(`${origin.originKind}\u0000${originId}`) ?? {
        confirmedUnits: 0n,
        pendingUnits: 0n
      };
      const confirmedWriteOffUnits = stats.confirmedUnits;
      const pendingWriteOffUnits = stats.pendingUnits;

      const collectiblePrincipalUnits =
        principalUnits > confirmedWriteOffUnits
          ? principalUnits - confirmedWriteOffUnits
          : 0n;

      const allocatedReductionUnits =
        remainingPool < collectiblePrincipalUnits
          ? remainingPool
          : collectiblePrincipalUnits;
      remainingPool -= allocatedReductionUnits;

      const remainingPrincipalUnits = collectiblePrincipalUnits - allocatedReductionUnits;
      const availableForWriteOffUnits =
        remainingPrincipalUnits > pendingWriteOffUnits
          ? remainingPrincipalUnits - pendingWriteOffUnits
          : 0n;

      totalPrincipalUnits += principalUnits;
      totalConfirmedWriteOffUnits += confirmedWriteOffUnits;
      totalPendingWriteOffUnits += pendingWriteOffUnits;
      totalCollectiblePrincipalUnits += collectiblePrincipalUnits;
      totalAllocatedReductionUnits += allocatedReductionUnits;
      netRemainingPrincipalUnits += remainingPrincipalUnits;
      totalAvailableForWriteOffUnits += availableForWriteOffUnits;

      return {
        originKind: origin.originKind,
        originId,
        loanId: normalizeOptionalId(origin.loanId),
        code: origin.code ?? null,
        projectId: origin.projectId ?? null,
        projectName: origin.projectName ?? null,
        occurredOn: origin.occurredOn,
        fundingChannel: origin.fundingChannel,
        sourceCompanyEntityId,
        sourceCompanyEntityName: origin.sourceCompanyEntityName ?? null,
        sourceAccountId: normalizeOptionalId(origin.sourceAccountId),
        sourceAccountName: origin.sourceAccountName ?? null,
        expectedRepayOn,
        borrowerName: origin.borrowerName ?? null,
        principalYuan: formatScaled4(principalUnits),
        confirmedWriteOffYuan: formatScaled4(confirmedWriteOffUnits),
        pendingWriteOffYuan: formatScaled4(pendingWriteOffUnits),
        collectiblePrincipalYuan: formatScaled4(collectiblePrincipalUnits),
        allocatedReductionYuan: formatScaled4(allocatedReductionUnits),
        remainingPrincipalYuan: formatScaled4(remainingPrincipalUnits),
        availableForWriteOffYuan: formatScaled4(availableForWriteOffUnits)
      };
    }
  );

  const excessReceivedUnits = remainingPool;
  const canonicalKey = params.counterpartyKey.trim();

  return {
    counterpartyKey: canonicalKey,
    origins: allocatedOrigins,
    summary: {
      counterpartyKey: canonicalKey,
      totalPrincipalYuan: formatScaled4(totalPrincipalUnits),
      totalConfirmedWriteOffYuan: formatScaled4(totalConfirmedWriteOffUnits),
      totalPendingWriteOffYuan: formatScaled4(totalPendingWriteOffUnits),
      totalCollectiblePrincipalYuan: formatScaled4(totalCollectiblePrincipalUnits),
      totalConfirmedRepaymentYuan: formatScaled4(totalConfirmedRepaymentUnits),
      totalConfirmedContractOffsetYuan: formatScaled4(totalConfirmedContractOffsetUnits),
      totalConfirmedBilateralOffsetYuan: formatScaled4(totalConfirmedBilateralOffsetUnits),
      totalReductionPoolYuan: formatScaled4(totalReductionPoolUnits),
      totalAllocatedReductionYuan: formatScaled4(totalAllocatedReductionUnits),
      pendingReductionYuan: formatScaled4(pendingReductionUnits),
      excessReceivedYuan: formatScaled4(excessReceivedUnits),
      netRemainingPrincipalYuan: formatScaled4(netRemainingPrincipalUnits),
      totalAvailableForWriteOffYuan: formatScaled4(totalAvailableForWriteOffUnits),
      originCount: allocatedOrigins.length,
      confirmedWriteOffCount,
      pendingWriteOffCount,
      confirmedRepaymentCount,
      confirmedContractOffsetCount,
      confirmedBilateralOffsetCount,
      pendingReductionCount
    }
  };
}

/**
 * Simulates adding a proposed confirmed reduction (repayment / contract offset /
 * bilateral offset) to preview FIFO absorption per origin vs. excess received.
 */
export function previewOutboundLoanReductionImpact(params: {
  counterpartyKey: string;
  origins: readonly OutboundLoanOriginInput[];
  writeOffs?: readonly OutboundLoanWriteOffInput[];
  reductions?: readonly OutboundLoanReductionInput[];
  proposedAmountYuan: string;
  proposedKind?: OutboundLoanReductionKind;
}): OutboundLoanReductionImpactPreview {
  const proposedKind = params.proposedKind ?? "repayment";
  if (!VALID_REDUCTION_KIND_SET.has(proposedKind)) {
    throw new Error(`未知对外出借减债类型：${String(proposedKind)}`);
  }
  const proposedUnits = parseScaled4NonNegative(params.proposedAmountYuan, "预计抵扣金额");
  if (proposedUnits <= 0n) {
    throw new Error("预计抵扣金额必须大于 0");
  }
  const normalizedProposed = formatScaled4(proposedUnits);

  const before = projectOutboundLoanRollingLedger({
    counterpartyKey: params.counterpartyKey,
    origins: params.origins,
    writeOffs: params.writeOffs,
    reductions: params.reductions
  });

  const syntheticId = makeSyntheticReductionId(
    params.reductions,
    proposedKind,
    "__preview_proposed_reduction__"
  );

  const after = projectOutboundLoanRollingLedger({
    counterpartyKey: params.counterpartyKey,
    origins: params.origins,
    writeOffs: params.writeOffs,
    reductions: [
      ...(params.reductions ?? []),
      {
        kind: proposedKind,
        id: syntheticId,
        amountYuan: normalizedProposed,
        status: "confirmed",
        reversedAt: null
      }
    ]
  });

  const newlyAllocatedUnits =
    parseScaled4NonNegative(after.summary.totalAllocatedReductionYuan, "核销合计") -
    parseScaled4NonNegative(before.summary.totalAllocatedReductionYuan, "原核销合计");
  const newlyExcessUnits =
    parseScaled4NonNegative(after.summary.excessReceivedYuan, "超收差额") -
    parseScaled4NonNegative(before.summary.excessReceivedYuan, "原超收差额");

  const afterByOrigin = new Map(
    after.origins.map((origin) => [`${origin.originKind}\u0000${origin.originId}`, origin])
  );

  const allocationsByOrigin = before.origins.map((origin) => {
    const next = afterByOrigin.get(`${origin.originKind}\u0000${origin.originId}`)!;
    const beforeAlloc = parseScaled4NonNegative(origin.allocatedReductionYuan, "原抵扣额");
    const afterAlloc = parseScaled4NonNegative(next.allocatedReductionYuan, "新抵扣额");
    return {
      originKind: origin.originKind,
      originId: origin.originId,
      loanId: origin.loanId,
      code: origin.code,
      projectId: origin.projectId,
      projectName: origin.projectName,
      occurredOn: origin.occurredOn,
      beforeAllocatedYuan: origin.allocatedReductionYuan,
      afterAllocatedYuan: next.allocatedReductionYuan,
      deltaAllocatedYuan: formatScaled4(afterAlloc - beforeAlloc),
      beforeRemainingYuan: origin.remainingPrincipalYuan,
      afterRemainingYuan: next.remainingPrincipalYuan
    };
  });

  return {
    proposedKind,
    proposedAmountYuan: normalizedProposed,
    before: before.summary,
    after: after.summary,
    newlyAllocatedYuan: formatScaled4(newlyAllocatedUnits),
    newlyExcessYuan: formatScaled4(newlyExcessUnits),
    allocationsByOrigin
  };
}

export function findOutboundLoanOrigin(
  ledger: OutboundLoanRollingLedger,
  originKind: OutboundLoanOriginKind,
  originId: string
): OutboundLoanOriginAllocation | null {
  return (
    ledger.origins.find(
      (item) => item.originKind === originKind && item.originId === originId
    ) ?? null
  );
}

/**
 * Deterministic FIFO slicing for cross-pocket contract payment offset.
 *
 * Enforces the core invariant `0 < offsetAmountYuan <= netRemainingPrincipalYuan`
 * (contract payment offset may never turn a borrower's balance negative / excess),
 * computes exact ordered origin slices consumed by this offset, and aggregates
 * cross-company obligations (`InterEntityRelationshipEntry` candidates) whenever
 * a consumed origin was funded by a different company entity (`fundingChannel === "company"`
 * and `sourceCompanyEntityId !== paymentCompanyEntityId`).
 *
 * `public_cash`, `external_channel`, and same-company slices are preserved in
 * `slices` for full audit traceability without generating inter-company debt.
 */
export function planContractPaymentOutboundLoanOffsetSlices(
  input: PlanContractPaymentOutboundLoanOffsetInput
): OutboundLoanContractOffsetPlan {
  const offsetUnits = parseScaled4NonNegative(input.offsetAmountYuan, "合同实付抵扣金额");
  if (offsetUnits <= 0n) {
    throw new Error("合同实付抵扣金额必须大于 0");
  }
  const normalizedOffset = formatScaled4(offsetUnits);
  const paymentCompanyEntityId = normalizeOptionalId(input.paymentCompanyEntityId);

  const before = projectOutboundLoanRollingLedger({
    counterpartyKey: input.counterpartyKey,
    origins: input.origins,
    writeOffs: input.writeOffs,
    reductions: input.existingReductions
  });

  const netRemainingUnits = parseScaled4NonNegative(
    before.summary.netRemainingPrincipalYuan,
    "借款人净待还本金"
  );
  if (offsetUnits > netRemainingUnits) {
    throw new Error(
      "合同实付抵扣金额超出借款人当前净待还本金，不允许抵扣成超收或负数"
    );
  }

  let remainingToSlice = offsetUnits;
  let sameCompanyUnits = 0n;
  let crossCompanyUnits = 0n;
  let publicCashUnits = 0n;
  let externalChannelUnits = 0n;
  let unattributedCompanyUnits = 0n;

  const slices: OutboundLoanContractOffsetSlice[] = [];
  const crossCompanyMap = new Map<
    string,
    {
      creditorCompanyId: string;
      creditorCompanyName: string | null;
      amountUnits: bigint;
      originRefs: Array<{
        originKind: OutboundLoanOriginKind;
        originId: string;
        sliceYuan: string;
      }>;
    }
  >();

  for (const origin of before.origins) {
    if (remainingToSlice === 0n) break;
    const originRemainingUnits = parseScaled4NonNegative(
      origin.remainingPrincipalYuan,
      "来源剩余待还本金"
    );
    if (originRemainingUnits === 0n) continue;

    const sliceUnits =
      remainingToSlice < originRemainingUnits ? remainingToSlice : originRemainingUnits;
    remainingToSlice -= sliceUnits;
    const sliceYuan = formatScaled4(sliceUnits);

    const isCrossCompany =
      origin.fundingChannel === "company" &&
      paymentCompanyEntityId !== null &&
      origin.sourceCompanyEntityId !== null &&
      origin.sourceCompanyEntityId !== paymentCompanyEntityId;

    if (origin.fundingChannel === "company") {
      if (isCrossCompany) {
        crossCompanyUnits += sliceUnits;
        const creditorId = origin.sourceCompanyEntityId!;
        const existing = crossCompanyMap.get(creditorId);
        if (existing) {
          existing.amountUnits += sliceUnits;
          if (!existing.creditorCompanyName && origin.sourceCompanyEntityName) {
            existing.creditorCompanyName = origin.sourceCompanyEntityName;
          }
          existing.originRefs.push({
            originKind: origin.originKind,
            originId: origin.originId,
            sliceYuan
          });
        } else {
          crossCompanyMap.set(creditorId, {
            creditorCompanyId: creditorId,
            creditorCompanyName: origin.sourceCompanyEntityName,
            amountUnits: sliceUnits,
            originRefs: [
              {
                originKind: origin.originKind,
                originId: origin.originId,
                sliceYuan
              }
            ]
          });
        }
      } else if (paymentCompanyEntityId !== null) {
        sameCompanyUnits += sliceUnits;
      } else {
        unattributedCompanyUnits += sliceUnits;
      }
    } else if (origin.fundingChannel === "public_cash") {
      publicCashUnits += sliceUnits;
    } else {
      externalChannelUnits += sliceUnits;
    }

    slices.push({
      sliceOrder: slices.length + 1,
      originKind: origin.originKind,
      originId: origin.originId,
      loanId: origin.loanId,
      code: origin.code,
      projectId: origin.projectId,
      projectName: origin.projectName,
      occurredOn: origin.occurredOn,
      fundingChannel: origin.fundingChannel,
      sourceCompanyEntityId: origin.sourceCompanyEntityId,
      sourceCompanyEntityName: origin.sourceCompanyEntityName,
      sourceAccountId: origin.sourceAccountId,
      sourceAccountName: origin.sourceAccountName,
      beforeRemainingPrincipalYuan: origin.remainingPrincipalYuan,
      sliceYuan,
      afterRemainingPrincipalYuan: formatScaled4(originRemainingUnits - sliceUnits),
      isCrossCompany
    });
  }

  const interEntityObligations: OutboundLoanCrossCompanyObligation[] = [
    ...crossCompanyMap.values()
  ]
    .sort((a, b) => compareText(a.creditorCompanyId, b.creditorCompanyId))
    .map((entry) => {
      if (entry.amountUnits % CENT_UNITS !== 0n) {
        throw new Error(
          `跨公司抵扣汇总金额必须精确到分，不能包含分以下小数（债权公司：${entry.creditorCompanyId}，汇总金额：${formatScaled4(entry.amountUnits)} 元）`
        );
      }
      const amountYuan = formatScaled4(entry.amountUnits);
      const amountCents = businessAmountToLegacyCents(amountYuan)!;
      if (BigInt(amountCents) <= 0n || BigInt(amountCents) * CENT_UNITS !== entry.amountUnits) {
        throw new Error(
          `跨公司抵扣汇总金额转分校验失败（债权公司：${entry.creditorCompanyId}）`
        );
      }
      return {
        originalDebtorCompanyId: paymentCompanyEntityId!,
        creditorCompanyId: entry.creditorCompanyId,
        creditorCompanyName: entry.creditorCompanyName,
        amountYuan,
        amountCents,
        sliceCount: entry.originRefs.length,
        originRefs: entry.originRefs
      };
    });

  const syntheticOffsetId = makeSyntheticReductionId(
    input.existingReductions,
    "contract_offset",
    "__planned_contract_offset__"
  );

  const after = projectOutboundLoanRollingLedger({
    counterpartyKey: input.counterpartyKey,
    origins: input.origins,
    writeOffs: input.writeOffs,
    reductions: [
      ...(input.existingReductions ?? []),
      {
        kind: "contract_offset",
        id: syntheticOffsetId,
        amountYuan: normalizedOffset,
        status: "confirmed",
        reversedAt: null
      }
    ]
  });

  return {
    counterpartyKey: before.counterpartyKey,
    paymentCompanyEntityId,
    offsetAmountYuan: normalizedOffset,
    totalSlicedYuan: formatScaled4(offsetUnits - remainingToSlice),
    sameCompanyOffsetYuan: formatScaled4(sameCompanyUnits),
    crossCompanyOffsetYuan: formatScaled4(crossCompanyUnits),
    publicCashOffsetYuan: formatScaled4(publicCashUnits),
    externalChannelOffsetYuan: formatScaled4(externalChannelUnits),
    unattributedCompanyOffsetYuan: formatScaled4(unattributedCompanyUnits),
    slices,
    interEntityObligations,
    beforeSummary: before.summary,
    afterSummary: after.summary
  };
}

/**
 * Exact integer calendar-day difference (`toDate - fromDate`) between two valid
 * Beijing calendar date strings (`YYYY-MM-DD`).
 */
export function diffChinaCalendarDays(fromDate: string, toDate: string): number {
  return toUtcDayNumber(toDate, "截止日期") - toUtcDayNumber(fromDate, "起始日期");
}

/**
 * Evaluates overdue status & exact overdue days in Beijing business time (`YYYY-MM-DD`).
 *
 * A loan is overdue if and only if:
 * - `expectedRepayOn` is set (valid `YYYY-MM-DD`),
 * - `remainingPrincipalYuan > 0`, and
 * - `chinaDateOnly(asOf) > expectedRepayOn`.
 */
export function evaluateOutboundLoanOverdue(
  input: OutboundLoanOverdueInput
): OutboundLoanOverdueStatus {
  const asOfDate = chinaDateOnly(input.asOf ?? new Date());
  const remainingUnits = parseScaled4NonNegative(
    input.remainingPrincipalYuan,
    "剩余待还本金"
  );

  const rawExpected =
    typeof input.expectedRepayOn === "string" ? input.expectedRepayOn.trim() : "";
  if (!rawExpected) {
    return {
      isOverdue: false,
      overdueDays: 0,
      expectedRepayOn: null,
      asOfDate
    };
  }

  const expectedRepayOn = assertValidChinaDateOnly(rawExpected, "约定归还日期");
  if (remainingUnits === 0n) {
    return {
      isOverdue: false,
      overdueDays: 0,
      expectedRepayOn,
      asOfDate
    };
  }

  const overdueDays = diffChinaCalendarDays(expectedRepayOn, asOfDate);
  if (overdueDays <= 0) {
    return {
      isOverdue: false,
      overdueDays: 0,
      expectedRepayOn,
      asOfDate
    };
  }

  return {
    isOverdue: true,
    overdueDays,
    expectedRepayOn,
    asOfDate
  };
}

/**
 * Convenience wrapper for evaluating overdue status of an `OutboundLoan`
 * across all its projected origins (e.g., multiple disbursements under one
 * approved loan or a single backfill loan).
 */
export function evaluateOutboundLoanOverdueFromOrigins(
  input: OutboundLoanOverdueFromOriginsInput
): OutboundLoanOverdueFromOriginsResult {
  let totalRemainingUnits = 0n;
  for (const origin of input.origins) {
    totalRemainingUnits += parseScaled4NonNegative(
      origin.remainingPrincipalYuan,
      "来源剩余待还本金"
    );
  }
  const remainingPrincipalYuan = formatScaled4(totalRemainingUnits);
  const status = evaluateOutboundLoanOverdue({
    expectedRepayOn: input.expectedRepayOn,
    remainingPrincipalYuan,
    asOf: input.asOf
  });
  return {
    ...status,
    remainingPrincipalYuan
  };
}
