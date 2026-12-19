import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import {
  BANK_FEE_CATEGORIES,
  BANK_FEE_OPENING_TREATMENTS,
  BANK_FEE_SOURCE_BUSINESS_TYPES,
  BankFeeAllocationError,
  bankFeeCategoryLabel,
  bankFeeCentsToPlainYuan,
  bankFeeCentsToYuan4,
  buildAttachedBankFeeEvidenceReference,
  parseBankFeeAmountYuanToCents,
  requiredPastChinaDate,
  type BankFeeAllocationAdjustmentInput,
  type BankFeeCategory,
  type BankFeeEntryMode,
  type BankFeeOpeningTreatment,
  type BankFeeSourceBusinessType,
  type BankFeeStatus,
  type ClonedSourceBatchDraft,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  findDescendantSourceBatchIds,
  type ConfirmedRegistrationSnapshot,
  type LineageBatchEdge
} from "./fund-source-batch-occupancy";

export const BANK_FEE_READ_ROLES: readonly RoleKey[] = [
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "comprehensive_director"
];

export const BANK_FEE_WRITE_ROLES: readonly RoleKey[] = [
  "finance_staff",
  "finance_director"
];

export const BANK_FEE_REVIEW_ROLES: readonly RoleKey[] = ["finance_director"];

export const BANK_FEE_REVERSAL_ROLES: readonly RoleKey[] = ["finance_director"];

export const BANK_FEE_CORRECTION_BLOCKED_MESSAGE =
  "该笔银行扣费之后账户已完成新的余额核对更正，为避免与最新核对余额冲突，禁止直接冲销回补余额，请通过余额核对更正处理";

const SCALE_4DP = 10_000n;
const CENTS_TO_4DP = 100n;
const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;

export function translateBankFeeAllocationError(error: unknown): never {
  if (error instanceof BankFeeAllocationError) {
    switch (error.code) {
      case "UNKNOWN_BALANCE":
      case "AMBIGUOUS_HOLD":
      case "INSUFFICIENT_BALANCE":
      case "PENDING_CONFLICT":
      case "SOURCE_BATCH_UNAVAILABLE":
        throw new ConflictException(error.message);
      case "PUBLIC_CASH_FORBIDDEN":
      case "MANUAL_ALLOCATION_INVALID":
      case "INVALID_INPUT":
      default:
        throw new BadRequestException(error.message);
    }
  }
  throw error;
}

export function assertCorporateScopeKey(scopeKey: string): {
  scopeKey: string;
  companyEntityId: string;
} {
  const trimmed = typeof scopeKey === "string" ? scopeKey.trim() : "";
  if (!trimmed) {
    throw new BadRequestException("请选择我方公司对公资金账户");
  }
  if (trimmed === "public_cash") {
    throw new BadRequestException("公共现金账户不支持登记银行手续费");
  }
  if (!trimmed.startsWith("company:") || trimmed.length <= "company:".length) {
    throw new BadRequestException("仅支持选择我方公司对公资金账户");
  }
  const companyEntityId = trimmed.slice("company:".length).trim();
  if (!companyEntityId) {
    throw new BadRequestException("仅支持选择我方公司对公资金账户");
  }
  return { scopeKey: `company:${companyEntityId}`, companyEntityId };
}

export function allowedBankFeeOpeningTreatmentsForActor(params: {
  accountKind: "public_cash" | "company";
  roles: readonly RoleKey[];
  currentBalanceKnown: boolean;
  hasPendingCorrection: boolean;
}): {
  allowedOpeningTreatments: BankFeeOpeningTreatment[];
  canRegisterPostOpening: boolean;
  canRegisterHistorical: boolean;
  directConfirmForPostOpening: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForHistorical: boolean;
} {
  const {
    accountKind,
    roles,
    currentBalanceKnown,
    hasPendingCorrection
  } = params;
  if (accountKind !== "company") {
    return {
      allowedOpeningTreatments: [],
      canRegisterPostOpening: false,
      canRegisterHistorical: false,
      directConfirmForPostOpening: false,
      directConfirmForHistorical: false,
      requiresPasswordForHistorical: false
    };
  }
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");
  const canWrite = isFinanceDirector || isFinanceStaff;
  const canRegisterPostOpening =
    canWrite && currentBalanceKnown && !hasPendingCorrection;
  const canRegisterHistorical = canWrite;
  const allowedOpeningTreatments: BankFeeOpeningTreatment[] = [];
  if (canRegisterPostOpening) {
    allowedOpeningTreatments.push("post_opening_deduct");
  }
  if (canRegisterHistorical) {
    allowedOpeningTreatments.push("included_in_opening");
  }
  return {
    allowedOpeningTreatments,
    canRegisterPostOpening,
    canRegisterHistorical,
    directConfirmForPostOpening: canWrite,
    directConfirmForHistorical: isFinanceDirector,
    requiresPasswordForHistorical: isFinanceDirector
  };
}

export interface BankFeeCreateGovernanceDecision {
  directConfirm: boolean;
  requiresPassword: boolean;
  actorTrack: "finance_director" | "finance_staff";
}

export function resolveBankFeeCreateGovernance(params: {
  accountKind: "public_cash" | "company";
  openingTreatment: BankFeeOpeningTreatment;
  roles: readonly RoleKey[];
}): BankFeeCreateGovernanceDecision {
  const { accountKind, openingTreatment, roles } = params;
  if (accountKind === "public_cash") {
    throw new BadRequestException("公共现金账户不支持登记银行手续费");
  }
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");
  if (!isFinanceDirector && !isFinanceStaff) {
    throw new ForbiddenException(
      "公司对公账户银行手续费仅限出纳或财务主管办理"
    );
  }
  const actorTrack = isFinanceDirector ? "finance_director" : "finance_staff";
  if (openingTreatment === "post_opening_deduct") {
    // D1: post_opening_deduct takes effect directly for cashier/director with no threshold or approval.
    return {
      directConfirm: true,
      requiresPassword: false,
      actorTrack
    };
  }
  return {
    directConfirm: isFinanceDirector,
    requiresPassword: isFinanceDirector,
    actorTrack
  };
}

export function canActorReverseBankFee(roles: readonly RoleKey[]): boolean {
  return roles.includes("finance_director");
}

export function assertBankFeeReversalAuthority(roles: readonly RoleKey[]): void {
  if (!canActorReverseBankFee(roles)) {
    throw new ForbiddenException(
      "银行手续费冲销作废仅限财务主管本人密码二次确认办理"
    );
  }
}

export function validateBankFeeOpeningDatePolicy(params: {
  accountKind: "public_cash" | "company";
  occurredOn: string;
  openingTreatment: BankFeeOpeningTreatment;
  anchorAsOfDate: string;
  currentBalanceKnown: boolean;
  hasPendingCorrection?: boolean;
  isResubmit?: boolean;
}): void {
  const {
    accountKind,
    occurredOn,
    openingTreatment,
    anchorAsOfDate,
    currentBalanceKnown,
    hasPendingCorrection = false,
    isResubmit = false
  } = params;

  if (accountKind === "public_cash") {
    throw new BadRequestException("公共现金账户不支持登记银行手续费");
  }

  if (isResubmit) {
    if (openingTreatment !== "included_in_opening") {
      throw new BadRequestException(
        "被退回的银行扣费单重提仅支持「核对日前已含期初（不重复扣余额）」；若实为核对日后扣费，请先作废放弃再新建"
      );
    }
    if (occurredOn > anchorAsOfDate) {
      throw new BadRequestException(
        `扣费日期（${occurredOn}）晚于该账户最新核对日期（${anchorAsOfDate}），不能按历史补录重提；请先作废放弃再新建`
      );
    }
    return;
  }

  if (openingTreatment === "post_opening_deduct") {
    if (hasPendingCorrection) {
      throw new ConflictException(
        "该资金账户存在待复核余额更正，暂不可新增核对日后银行扣费；若属于核对基准日及之前的历史补录，请选择「核对日前已含期初」"
      );
    }
    if (!currentBalanceKnown) {
      throw new ConflictException(
        "该资金账户余额待核对（未知），暂不可办理核对日后实扣银行扣费；若属于核对基准日及之前的历史单据，请选择「核对日前已含期初」"
      );
    }
    if (occurredOn < anchorAsOfDate) {
      throw new BadRequestException(
        `扣费日期（${occurredOn}）早于该账户最近余额核对日期（${anchorAsOfDate}），该笔扣费应已包含在当前核对余额内，请选择「核对日前已含期初」`
      );
    }
    return;
  }

  if (occurredOn > anchorAsOfDate) {
    throw new BadRequestException(
      `扣费日期（${occurredOn}）晚于该账户最近余额核对日期（${anchorAsOfDate}），尚未含在当前核对余额内，请选择「核对日后实扣」`
    );
  }
}

function parseScaled4Positive(value: string, label: string): bigint {
  const trimmed = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u.test(trimmed)) {
    throw new BadRequestException(`${label}格式不正确，最多保留 4 位小数`);
  }
  const [integerPart, fracPart = ""] = trimmed.split(".");
  if (integerPart.length > 20) {
    throw new BadRequestException(`${label}超出可保存范围`);
  }
  const units =
    BigInt(integerPart) * SCALE_4DP + BigInt(fracPart.padEnd(4, "0"));
  if (units <= 0n) {
    throw new BadRequestException(`${label}必须大于 0`);
  }
  return units;
}

function formatScaled4(units: bigint): string {
  const whole = units / SCALE_4DP;
  const frac = (units % SCALE_4DP).toString().padStart(4, "0");
  return `${whole}.${frac}`;
}

export function normalizeManualFeeSourceAllocations(
  allocations: readonly BankFeeAllocationAdjustmentInput[] | null | undefined,
  expectedFeeCents: bigint
): Array<{ sourceBatchId: string; amountYuan: string }> | undefined {
  if (allocations === undefined || allocations === null) {
    return undefined;
  }
  if (!Array.isArray(allocations) || allocations.length === 0) {
    throw new BadRequestException(
      "手工调整的资金来源分摊不能为空，且合计须等于银行手续费金额"
    );
  }
  const expectedUnits = expectedFeeCents * CENTS_TO_4DP;
  const seen = new Set<string>();
  const normalized: Array<{ sourceBatchId: string; amountYuan: string }> = [];
  let sumUnits = 0n;

  for (const item of allocations) {
    const sourceBatchId =
      typeof item?.sourceBatchId === "string" ? item.sourceBatchId.trim() : "";
    if (!sourceBatchId) {
      throw new BadRequestException("手工调整分摊中的资金来源批次标识不能为空");
    }
    if (seen.has(sourceBatchId)) {
      throw new BadRequestException("手工调整的资金来源批次不能重复选择");
    }
    seen.add(sourceBatchId);

    const hasYuan =
      typeof item.amountYuan === "string" && item.amountYuan.trim() !== "";
    const hasCents =
      item.amountCents !== undefined &&
      item.amountCents !== null &&
      String(item.amountCents).trim() !== "";
    if (!hasYuan && !hasCents) {
      throw new BadRequestException("请填写每笔手工来源分摊的扣减金额");
    }
    const unitsFromYuan = hasYuan
      ? parseScaled4Positive(item.amountYuan!, "手工来源分摊金额")
      : null;
    let unitsFromCents: bigint | null = null;
    if (hasCents) {
      const rawCents =
        typeof item.amountCents === "bigint"
          ? item.amountCents.toString()
          : item.amountCents!.trim();
      if (!/^[1-9]\d*$/u.test(rawCents)) {
        throw new BadRequestException("手工来源分摊金额必须大于 0，请填写有效金额（元）");
      }
      const parsedCents = BigInt(rawCents);
      if (parsedCents > PG_BIGINT_MAX) {
        throw new BadRequestException("手工来源分摊金额超出系统可保存范围");
      }
      unitsFromCents = parsedCents * CENTS_TO_4DP;
    }
    if (
      unitsFromYuan !== null &&
      unitsFromCents !== null &&
      unitsFromYuan !== unitsFromCents
    ) {
      throw new BadRequestException("手工来源分摊的元金额与分金额不一致");
    }
    const units = unitsFromYuan ?? unitsFromCents!;
    sumUnits += units;
    normalized.push({
      sourceBatchId,
      amountYuan: formatScaled4(units)
    });
  }

  if (sumUnits !== expectedUnits) {
    throw new BadRequestException(
      "手工调整的资金来源分摊合计必须严格等于银行手续费金额"
    );
  }

  normalized.sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId));
  return normalized;
}

export interface NormalizedStandaloneBankFeeInput {
  scopeKey: string;
  companyEntityId: string;
  openingTreatment: BankFeeOpeningTreatment;
  feeCategory: BankFeeCategory;
  amountCents: bigint;
  amountYuan4: string;
  amountYuan2: string;
  occurredOn: string;
  evidenceReference: string;
  evidenceFileId: string | null;
  note: string | null;
  manualAllocations?: Array<{ sourceBatchId: string; amountYuan: string }>;
}

export function normalizeStandaloneBankFeeInput(
  input: {
    scopeKey: string;
    openingTreatment?: BankFeeOpeningTreatment;
    feeCategory: BankFeeCategory;
    amountYuan: string;
    occurredOn: string;
    evidenceReference: string;
    evidenceFileId?: string | null;
    note?: string | null;
    feeSourceAllocations?: readonly BankFeeAllocationAdjustmentInput[] | null;
  },
  now: Date = new Date()
): NormalizedStandaloneBankFeeInput {
  const { scopeKey, companyEntityId } = assertCorporateScopeKey(input.scopeKey);

  const openingTreatment: BankFeeOpeningTreatment =
    input.openingTreatment ?? "post_opening_deduct";
  if (!BANK_FEE_OPENING_TREATMENTS.includes(openingTreatment)) {
    throw new BadRequestException("银行扣费的期初核对口径不正确");
  }

  if (!BANK_FEE_CATEGORIES.includes(input.feeCategory)) {
    throw new BadRequestException("请选择有效的银行扣费费用类别");
  }

  let amountCents: bigint;
  try {
    amountCents = parseBankFeeAmountYuanToCents(input.amountYuan, "银行扣费金额");
  } catch (error) {
    if (error instanceof BankFeeAllocationError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }

  const occurredOn = typeof input.occurredOn === "string" ? input.occurredOn.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(occurredOn)) {
    throw new BadRequestException("实际扣费日期格式须为 YYYY-MM-DD");
  }
  try {
    requiredPastChinaDate(occurredOn, "扣费日期", now);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "扣费日期格式不正确"
    );
  }

  const evidenceReference =
    typeof input.evidenceReference === "string"
      ? input.evidenceReference.trim()
      : "";
  if (!evidenceReference) {
    throw new BadRequestException("请填写银行扣费摘要或核对说明");
  }
  if (evidenceReference.length > 1000) {
    throw new BadRequestException("扣费说明请控制在一千字以内");
  }

  const evidenceFileId = input.evidenceFileId?.trim() || null;
  const note = input.note?.trim() || null;
  if (note && note.length > 500) {
    throw new BadRequestException("备注说明请控制在五百字以内");
  }

  if (
    openingTreatment === "included_in_opening" &&
    input.feeSourceAllocations &&
    input.feeSourceAllocations.length > 0
  ) {
    throw new BadRequestException(
      "核对日前已含期初的银行扣费不扣减当前账户余额，不能填写资金来源扣减分摊"
    );
  }

  const manualAllocations =
    openingTreatment === "post_opening_deduct"
      ? normalizeManualFeeSourceAllocations(input.feeSourceAllocations, amountCents)
      : undefined;

  return {
    scopeKey,
    companyEntityId,
    openingTreatment,
    feeCategory: input.feeCategory,
    amountCents,
    amountYuan4: bankFeeCentsToYuan4(amountCents),
    amountYuan2: bankFeeCentsToPlainYuan(amountCents),
    occurredOn,
    evidenceReference,
    evidenceFileId,
    note,
    ...(manualAllocations ? { manualAllocations } : {})
  };
}

export type NormalizedAttachedBankFeeResult =
  | { enabled: false }
  | {
      enabled: true;
      sourceBusinessType: BankFeeSourceBusinessType;
      sourceBusinessId: string;
      sourceBusinessCodeSnapshot: string | null;
      feeCategory: BankFeeCategory;
      openingTreatment: BankFeeOpeningTreatment;
      amountCents: bigint;
      amountYuan4: string;
      amountYuan2: string;
      occurredOn: string;
      evidenceReference: string;
      manualAllocations?: Array<{ sourceBatchId: string; amountYuan: string }>;
    };

export {
  assertAttachedBankFeeAccountEligible,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "./bank-fee-attached-helpers";

export function normalizeAttachedBankFeeInput(
  input: {
    sourceBusinessType: BankFeeSourceBusinessType;
    sourceBusinessId: string;
    sourceBusinessCodeSnapshot?: string | null;
    bankFeeCents?: bigint | string | null;
    openingTreatment?: BankFeeOpeningTreatment;
    feeCategory?: BankFeeCategory;
    occurredOn: string;
    evidenceReference?: string | null;
    feeSourceAllocations?: readonly BankFeeAllocationAdjustmentInput[] | null;
  },
  now: Date = new Date()
): NormalizedAttachedBankFeeResult {
  if (!BANK_FEE_SOURCE_BUSINESS_TYPES.includes(input.sourceBusinessType)) {
    throw new BadRequestException("随单银行手续费关联的原业务类型不正确");
  }
  const sourceBusinessId =
    typeof input.sourceBusinessId === "string" ? input.sourceBusinessId.trim() : "";
  if (!sourceBusinessId) {
    throw new BadRequestException("随单银行手续费缺少关联原业务单号");
  }

  const rawCents = input.bankFeeCents;
  if (rawCents === undefined || rawCents === null) {
    return { enabled: false };
  }
  let amountCents: bigint;
  if (typeof rawCents === "bigint") {
    amountCents = rawCents;
  } else if (typeof rawCents === "string") {
    const trimmed = rawCents.trim();
    if (!trimmed) return { enabled: false };
    if (!/^-?\d+$/u.test(trimmed)) {
      throw new BadRequestException("随单银行手续费金额格式不正确，请填写有效金额（元）");
    }
    amountCents = BigInt(trimmed);
  } else {
    throw new BadRequestException("随单银行手续费金额格式不正确");
  }

  if (amountCents < 0n) {
    throw new BadRequestException("银行手续费金额不能为负数");
  }
  if (amountCents === 0n) {
    return { enabled: false };
  }
  if (amountCents > PG_BIGINT_MAX) {
    throw new BadRequestException("银行手续费金额超出系统可保存范围");
  }

  const openingTreatment: BankFeeOpeningTreatment =
    input.openingTreatment ?? "post_opening_deduct";
  if (!BANK_FEE_OPENING_TREATMENTS.includes(openingTreatment)) {
    throw new BadRequestException("随单银行手续费的期初核对口径不正确");
  }

  const feeCategory: BankFeeCategory = input.feeCategory ?? "transfer_fee";
  if (!BANK_FEE_CATEGORIES.includes(feeCategory)) {
    throw new BadRequestException("银行手续费费用类别不正确");
  }

  const occurredOn = typeof input.occurredOn === "string" ? input.occurredOn.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(occurredOn)) {
    throw new BadRequestException("扣费日期格式须为 YYYY-MM-DD");
  }
  try {
    requiredPastChinaDate(occurredOn, "扣费日期", now);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "扣费日期格式不正确"
    );
  }

  const sourceBusinessCodeSnapshot =
    input.sourceBusinessCodeSnapshot?.trim() || null;
  const customEvidence = input.evidenceReference?.trim() || "";
  const evidenceReference =
    customEvidence ||
    buildAttachedBankFeeEvidenceReference(
      input.sourceBusinessType,
      sourceBusinessCodeSnapshot
    );

  if (
    openingTreatment === "included_in_opening" &&
    input.feeSourceAllocations &&
    input.feeSourceAllocations.length > 0
  ) {
    throw new BadRequestException(
      "核对日前已含期初的随单手续费不扣减当前账户余额，不能填写资金来源扣减分摊"
    );
  }

  const manualAllocations =
    openingTreatment === "post_opening_deduct"
      ? normalizeManualFeeSourceAllocations(input.feeSourceAllocations, amountCents)
      : undefined;

  return {
    enabled: true,
    sourceBusinessType: input.sourceBusinessType,
    sourceBusinessId,
    sourceBusinessCodeSnapshot,
    feeCategory,
    openingTreatment,
    amountCents,
    amountYuan4: bankFeeCentsToYuan4(amountCents),
    amountYuan2: bankFeeCentsToPlainYuan(amountCents),
    occurredOn,
    evidenceReference,
    ...(manualAllocations ? { manualAllocations } : {})
  };
}

export function buildBankFeePayloadFingerprint(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(payload), "utf8")
    .digest("hex");
}

export interface BankFeeStoredAllocationEdge {
  sourceBatchId: string;
  amountYuan: Prisma.Decimal | string;
}

export type BankFeeReversalEvaluation =
  | {
      reversible: true;
      blockedReason: null;
      requiresBalanceRestore: boolean;
      targetRestorations: Array<{
        originalSourceBatchId: string;
        targetBatchId: string;
        amountYuan: string;
      }>;
    }
  | {
      reversible: false;
      blockedReason: string;
      requiresBalanceRestore: boolean;
      targetRestorations: [];
    };

export function evaluateBankFeeReversalEligibility(params: {
  status: string;
  openingTreatment: BankFeeOpeningTreatment;
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  pendingReview: boolean;
  lineageBatches: readonly LineageBatchEdge[];
  originRegistrationVersion: number | null;
  maxConfirmedCorrectionVersion: number | null;
  allocations: readonly BankFeeStoredAllocationEdge[];
  expectedFeeYuan: string;
}): BankFeeReversalEvaluation {
  const {
    status,
    openingTreatment,
    currentConfirmed,
    pendingReview,
    lineageBatches,
    originRegistrationVersion,
    maxConfirmedCorrectionVersion,
    allocations,
    expectedFeeYuan
  } = params;

  if (status !== "confirmed") {
    return {
      reversible: false,
      blockedReason: "仅已生效的银行扣费单允许冲销作废",
      requiresBalanceRestore: openingTreatment === "post_opening_deduct",
      targetRestorations: []
    };
  }

  if (openingTreatment === "included_in_opening") {
    return {
      reversible: true,
      blockedReason: null,
      requiresBalanceRestore: false,
      targetRestorations: []
    };
  }

  if (
    pendingReview ||
    !currentConfirmed ||
    currentConfirmed.balanceYuan === null
  ) {
    return {
      reversible: false,
      blockedReason: "资金账户存在待复核余额更正或余额未核对，暂不可冲销回补",
      requiresBalanceRestore: true,
      targetRestorations: []
    };
  }

  if (originRegistrationVersion === null) {
    return {
      reversible: false,
      blockedReason: "该笔银行扣费缺少扣款登记版本，无法自动冲销回补",
      requiresBalanceRestore: true,
      targetRestorations: []
    };
  }

  if (
    maxConfirmedCorrectionVersion !== null &&
    maxConfirmedCorrectionVersion > originRegistrationVersion
  ) {
    return {
      reversible: false,
      blockedReason: BANK_FEE_CORRECTION_BLOCKED_MESSAGE,
      requiresBalanceRestore: true,
      targetRestorations: []
    };
  }

  if (!allocations.length) {
    return {
      reversible: false,
      blockedReason: "该笔银行扣费缺少来源扣减明细，无法自动冲销回补",
      requiresBalanceRestore: true,
      targetRestorations: []
    };
  }

  const currentSourceIds = currentConfirmed.sources.map((source) => source.id);
  const targetRestorations: Array<{
    originalSourceBatchId: string;
    targetBatchId: string;
    amountYuan: string;
  }> = [];
  let sumRestored = new RegisteredBalanceDecimal(0);

  for (const allocation of allocations) {
    const amountDecimal =
      allocation.amountYuan instanceof Prisma.Decimal
        ? allocation.amountYuan
        : new RegisteredBalanceDecimal(allocation.amountYuan);
    if (amountDecimal.lte(0)) {
      return {
        reversible: false,
        blockedReason: "该笔银行扣费来源扣减明细金额异常，无法自动冲销回补",
        requiresBalanceRestore: true,
        targetRestorations: []
      };
    }
    const descendants = findDescendantSourceBatchIds(
      allocation.sourceBatchId,
      currentSourceIds,
      lineageBatches
    );
    if (descendants.length !== 1) {
      return {
        reversible: false,
        blockedReason: "该笔银行扣费关联的来源批次已拆分或已核对调整，无法自动冲销回补",
        requiresBalanceRestore: true,
        targetRestorations: []
      };
    }
    sumRestored = sumRestored.plus(amountDecimal);
    targetRestorations.push({
      originalSourceBatchId: allocation.sourceBatchId,
      targetBatchId: descendants[0]!,
      amountYuan: amountDecimal.toFixed(4)
    });
  }

  if (!sumRestored.eq(new RegisteredBalanceDecimal(expectedFeeYuan))) {
    return {
      reversible: false,
      blockedReason: "该笔银行扣费来源扣减明细金额不一致，无法自动冲销回补",
      requiresBalanceRestore: true,
      targetRestorations: []
    };
  }

  return {
    reversible: true,
    blockedReason: null,
    requiresBalanceRestore: true,
    targetRestorations
  };
}

export function planBankFeeReversalBatchRestoration(params: {
  currentConfirmed: ConfirmedRegistrationSnapshot;
  targetRestorations: ReadonlyArray<{ targetBatchId: string; amountYuan: string }>;
  expectedFeeYuan: string;
}): {
  nextBalanceYuan: string;
  clonedSources: ClonedSourceBatchDraft[];
} {
  const { currentConfirmed, targetRestorations, expectedFeeYuan } = params;
  if (currentConfirmed.balanceYuan === null) {
    throw new ConflictException("资金账户余额待核对，暂不可冲销回补");
  }
  const restoreByBatchId = new Map<string, Prisma.Decimal>();
  let totalRestore = new RegisteredBalanceDecimal(0);
  for (const row of targetRestorations) {
    const amount = new RegisteredBalanceDecimal(row.amountYuan);
    if (amount.lte(0)) {
      throw new ConflictException("冲销回补明细金额必须大于 0");
    }
    restoreByBatchId.set(
      row.targetBatchId,
      (restoreByBatchId.get(row.targetBatchId) ?? new RegisteredBalanceDecimal(0)).plus(
        amount
      )
    );
    totalRestore = totalRestore.plus(amount);
  }
  const expectedFee = new RegisteredBalanceDecimal(expectedFeeYuan);
  if (!totalRestore.eq(expectedFee)) {
    throw new ConflictException("冲销回补合计金额与原银行扣费金额不一致");
  }

  let matchedRestore = new RegisteredBalanceDecimal(0);
  let nextSourceSum = new RegisteredBalanceDecimal(0);
  const clonedSources: ClonedSourceBatchDraft[] = currentConfirmed.sources.map(
    (source) => {
      const restore =
        restoreByBatchId.get(source.id) ?? new RegisteredBalanceDecimal(0);
      matchedRestore = matchedRestore.plus(restore);
      const nextAmount = new RegisteredBalanceDecimal(
        source.amountYuan.toFixed(4)
      ).plus(restore);
      nextSourceSum = nextSourceSum.plus(nextAmount);
      return {
        previousSourceBatchId: source.id,
        lineNo: source.lineNo,
        amountYuan: nextAmount.toFixed(4),
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId
      };
    }
  );

  if (!matchedRestore.eq(expectedFee)) {
    throw new ConflictException("冲销回补目标来源批次与当前账户登记不匹配");
  }

  const nextBalance = new RegisteredBalanceDecimal(
    currentConfirmed.balanceYuan.toFixed(4)
  ).plus(expectedFee);
  if (!nextSourceSum.eq(nextBalance)) {
    throw new ConflictException("冲销回补后账户余额与来源批次合计不守恒");
  }

  return {
    nextBalanceYuan: nextBalance.toFixed(4),
    clonedSources
  };
}

export function parseBankFeeDateRangeQuery(query: {
  year?: string;
  dateFrom?: string;
  dateTo?: string;
}): { dateFrom?: string; dateTo?: string } {
  const year = query.year?.trim();
  let dateFrom = query.dateFrom?.trim();
  let dateTo = query.dateTo?.trim();

  if (year) {
    if (!/^\d{4}$/u.test(year)) {
      throw new BadRequestException("年度筛选格式须为四位年份");
    }
    const yearStart = `${year}-01-01`;
    const yearEnd = `${year}-12-31`;
    if (dateFrom && dateFrom > yearEnd) {
      throw new BadRequestException("筛选开始日期超出所选年度范围");
    }
    if (dateTo && dateTo < yearStart) {
      throw new BadRequestException("筛选结束日期早于所选年度范围");
    }
    dateFrom = dateFrom && dateFrom > yearStart ? dateFrom : yearStart;
    dateTo = dateTo && dateTo < yearEnd ? dateTo : yearEnd;
  }

  if (dateFrom && !/^\d{4}-\d{2}-\d{2}$/u.test(dateFrom)) {
    throw new BadRequestException("开始日期格式须为 YYYY-MM-DD");
  }
  if (dateTo && !/^\d{4}-\d{2}-\d{2}$/u.test(dateTo)) {
    throw new BadRequestException("结束日期格式须为 YYYY-MM-DD");
  }
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new BadRequestException("开始日期不能晚于结束日期");
  }

  return {
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {})
  };
}

export interface BankFeeSummaryRecordInput {
  status: BankFeeStatus | string;
  openingTreatment: BankFeeOpeningTreatment | string;
  entryMode: BankFeeEntryMode | string;
  feeCategory: BankFeeCategory | string;
  companyEntityId: string;
  companyName: string;
  amountCents: bigint;
  occurredOn: string;
}

export interface BankFeeSummaryResult {
  confirmedPostOpeningCount: number;
  confirmedPostOpeningAmountCents: string;
  confirmedPostOpeningAmountYuan: string;
  confirmedIncludedInOpeningCount: number;
  confirmedIncludedInOpeningAmountCents: string;
  confirmedIncludedInOpeningAmountYuan: string;
  totalConfirmedCount: number;
  totalConfirmedAmountCents: string;
  totalConfirmedAmountYuan: string;
  byCompany: Array<{
    companyEntityId: string;
    companyName: string;
    count: number;
    amountCents: string;
    amountYuan: string;
    postOpeningAmountCents: string;
    postOpeningAmountYuan: string;
    includedInOpeningAmountCents: string;
    includedInOpeningAmountYuan: string;
  }>;
  byCategory: Array<{
    feeCategory: string;
    feeCategoryLabel: string;
    count: number;
    amountCents: string;
    amountYuan: string;
  }>;
  byMonth: Array<{
    month: string;
    count: number;
    amountCents: string;
    amountYuan: string;
  }>;
}

export function summarizeBankFeeRecords(
  records: readonly BankFeeSummaryRecordInput[],
  options: { includeIncludedInOpening?: boolean } = {}
): BankFeeSummaryResult {
  const includeIncludedInOpening = options.includeIncludedInOpening ?? true;

  let postCount = 0;
  let postCents = 0n;
  let openingCount = 0;
  let openingCents = 0n;

  const companyMap = new Map<
    string,
    {
      companyEntityId: string;
      companyName: string;
      count: number;
      amountCents: bigint;
      postCents: bigint;
      openingCents: bigint;
    }
  >();
  const categoryMap = new Map<
    string,
    { feeCategory: string; count: number; amountCents: bigint }
  >();
  const monthMap = new Map<
    string,
    { month: string; count: number; amountCents: bigint }
  >();

  for (const row of records) {
    if (row.status !== "confirmed") continue;
    const isIncludedInOpening = row.openingTreatment === "included_in_opening";
    if (isIncludedInOpening) {
      openingCount += 1;
      openingCents += row.amountCents;
      if (!includeIncludedInOpening) continue;
    } else {
      postCount += 1;
      postCents += row.amountCents;
    }

    const comp = companyMap.get(row.companyEntityId) ?? {
      companyEntityId: row.companyEntityId,
      companyName: row.companyName,
      count: 0,
      amountCents: 0n,
      postCents: 0n,
      openingCents: 0n
    };
    comp.count += 1;
    comp.amountCents += row.amountCents;
    if (isIncludedInOpening) comp.openingCents += row.amountCents;
    else comp.postCents += row.amountCents;
    companyMap.set(row.companyEntityId, comp);

    const cat = categoryMap.get(row.feeCategory) ?? {
      feeCategory: row.feeCategory,
      count: 0,
      amountCents: 0n
    };
    cat.count += 1;
    cat.amountCents += row.amountCents;
    categoryMap.set(row.feeCategory, cat);

    const month = row.occurredOn.slice(0, 7);
    const mon = monthMap.get(month) ?? { month, count: 0, amountCents: 0n };
    mon.count += 1;
    mon.amountCents += row.amountCents;
    monthMap.set(month, mon);
  }

  const totalCount =
    postCount + (includeIncludedInOpening ? openingCount : 0);
  const totalCents =
    postCents + (includeIncludedInOpening ? openingCents : 0n);

  return {
    confirmedPostOpeningCount: postCount,
    confirmedPostOpeningAmountCents: postCents.toString(),
    confirmedPostOpeningAmountYuan: bankFeeCentsToPlainYuan(postCents),
    confirmedIncludedInOpeningCount: openingCount,
    confirmedIncludedInOpeningAmountCents: openingCents.toString(),
    confirmedIncludedInOpeningAmountYuan: bankFeeCentsToPlainYuan(openingCents),
    totalConfirmedCount: totalCount,
    totalConfirmedAmountCents: totalCents.toString(),
    totalConfirmedAmountYuan: bankFeeCentsToPlainYuan(totalCents),
    byCompany: [...companyMap.values()]
      .sort((a, b) => a.companyName.localeCompare(b.companyName, "zh"))
      .map((item) => ({
        companyEntityId: item.companyEntityId,
        companyName: item.companyName,
        count: item.count,
        amountCents: item.amountCents.toString(),
        amountYuan: bankFeeCentsToPlainYuan(item.amountCents),
        postOpeningAmountCents: item.postCents.toString(),
        postOpeningAmountYuan: bankFeeCentsToPlainYuan(item.postCents),
        includedInOpeningAmountCents: item.openingCents.toString(),
        includedInOpeningAmountYuan: bankFeeCentsToPlainYuan(item.openingCents)
      })),
    byCategory: [...categoryMap.values()]
      .sort((a, b) => a.feeCategory.localeCompare(b.feeCategory))
      .map((item) => ({
        feeCategory: item.feeCategory,
        feeCategoryLabel: bankFeeCategoryLabel(item.feeCategory),
        count: item.count,
        amountCents: item.amountCents.toString(),
        amountYuan: bankFeeCentsToPlainYuan(item.amountCents)
      })),
    byMonth: [...monthMap.values()]
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((item) => ({
        month: item.month,
        count: item.count,
        amountCents: item.amountCents.toString(),
        amountYuan: bankFeeCentsToPlainYuan(item.amountCents)
      }))
  };
}
