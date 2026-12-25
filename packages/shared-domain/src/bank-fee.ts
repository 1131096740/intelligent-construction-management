export const BANK_FEE_STATUSES = [
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;

export type BankFeeStatus = (typeof BANK_FEE_STATUSES)[number];

export const BANK_FEE_STATUS_LABELS: Readonly<Record<BankFeeStatus, string>> = {
  pending_review: "待财务主管复核",
  returned: "已退回待修改",
  confirmed: "已生效",
  reversed: "已冲销",
  cancelled: "已放弃"
};

export const BANK_FEE_ENTRY_MODES = [
  "attached_to_payment",
  "standalone"
] as const;

export type BankFeeEntryMode = (typeof BANK_FEE_ENTRY_MODES)[number];

export const BANK_FEE_ENTRY_MODE_LABELS: Readonly<
  Record<BankFeeEntryMode, string>
> = {
  attached_to_payment: "随单银行手续费",
  standalone: "独立登记银行扣费"
};

export const BANK_FEE_CATEGORIES = [
  "transfer_fee",
  "account_management_fee",
  "online_banking_fee",
  "sms_fee",
  "receipt_fee",
  "other"
] as const;

export type BankFeeCategory = (typeof BANK_FEE_CATEGORIES)[number];

export const BANK_FEE_CATEGORY_LABELS: Readonly<
  Record<BankFeeCategory, string>
> = {
  transfer_fee: "转账手续费",
  account_management_fee: "账户管理月费",
  online_banking_fee: "网银/U盾年费",
  sms_fee: "短信服务费",
  receipt_fee: "电子回单费",
  other: "其他银行直接扣费"
};

export function bankFeeCategoryLabel(category: string): string {
  return Object.hasOwn(BANK_FEE_CATEGORY_LABELS, category)
    ? BANK_FEE_CATEGORY_LABELS[category as BankFeeCategory]
    : "其他银行费用";
}

export const BANK_FEE_OPENING_TREATMENTS = [
  "post_opening_deduct",
  "included_in_opening"
] as const;

export type BankFeeOpeningTreatment =
  (typeof BANK_FEE_OPENING_TREATMENTS)[number];

export const BANK_FEE_OPENING_TREATMENT_LABELS: Readonly<
  Record<BankFeeOpeningTreatment, string>
> = {
  post_opening_deduct: "核对日后实扣（扣减当前余额）",
  included_in_opening: "核对日前已含期初（不重复扣余额）"
};

export const BANK_FEE_SOURCE_BUSINESS_TYPES = [
  "contract_payment_execution",
  "operational_payment",
  "expense_claim_payment_batch",
  "employee_loan_disbursement",
  "fund_account_transfer",
  "company_transfer",
  "principal_return_payment",
  "offline_paid_backfill",
  "outbound_loan_disbursement",
  "outbound_loan_backfill"
] as const;

export type BankFeeSourceBusinessType =
  (typeof BANK_FEE_SOURCE_BUSINESS_TYPES)[number];

export const BANK_FEE_SOURCE_BUSINESS_TYPE_LABELS: Readonly<
  Record<BankFeeSourceBusinessType, string>
> = {
  contract_payment_execution: "合同实付",
  operational_payment: "统一资金办理实付",
  expense_claim_payment_batch: "批量报销付款",
  employee_loan_disbursement: "员工暂支放款",
  fund_account_transfer: "账户资金转款",
  company_transfer: "公司间内部转账",
  principal_return_payment: "垫资本金归还",
  offline_paid_backfill: "线下已付补录",
  outbound_loan_disbursement: "对外出借放款",
  outbound_loan_backfill: "对外出借补录"
};

export function bankFeeSourceBusinessTypeLabel(businessType: string): string {
  return Object.hasOwn(BANK_FEE_SOURCE_BUSINESS_TYPE_LABELS, businessType)
    ? BANK_FEE_SOURCE_BUSINESS_TYPE_LABELS[
        businessType as BankFeeSourceBusinessType
      ]
    : "其他业务单据";
}

export const BANK_FEE_COST_ATTRIBUTION_LABEL = "公司日常 / 财务费用";

export function buildAttachedBankFeeEvidenceReference(
  sourceBusinessType: BankFeeSourceBusinessType,
  sourceBusinessCodeSnapshot?: string | null
): string {
  const typeLabel = bankFeeSourceBusinessTypeLabel(sourceBusinessType);
  const code = sourceBusinessCodeSnapshot?.trim();
  return code
    ? `随单${typeLabel}手续费 · 关联单据 ${code}`
    : `随单${typeLabel}手续费`;
}

const SCALE_4DP = 10_000n;
const YUAN_TO_CENTS = 100n;
const CENTS_TO_4DP = 100n;
const DECIMAL_24_4_MAX_UNITS = 10n ** 24n - 1n;
const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;

export type BankFeeAllocationErrorCode =
  | "PUBLIC_CASH_FORBIDDEN"
  | "UNKNOWN_BALANCE"
  | "AMBIGUOUS_HOLD"
  | "INSUFFICIENT_BALANCE"
  | "PENDING_CONFLICT"
  | "SOURCE_BATCH_UNAVAILABLE"
  | "MANUAL_ALLOCATION_INVALID"
  | "INVALID_INPUT";

export class BankFeeAllocationError extends Error {
  readonly code: BankFeeAllocationErrorCode;

  constructor(code: BankFeeAllocationErrorCode, message: string) {
    super(message);
    this.name = "BankFeeAllocationError";
    this.code = code;
  }
}

function parseScaled4Units(
  value: string,
  fieldLabel: string,
  errorCode: BankFeeAllocationErrorCode = "INVALID_INPUT"
): bigint {
  if (typeof value !== "string") {
    throw new BankFeeAllocationError(
      errorCode,
      `${fieldLabel}格式不正确，请填写规范数字`
    );
  }
  const trimmed = value.trim();
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u.test(trimmed)) {
    throw new BankFeeAllocationError(
      errorCode,
      `${fieldLabel}格式不正确，最多保留 4 位小数`
    );
  }
  const negative = trimmed.startsWith("-");
  const [integerPart, fracPart = ""] = (negative ? trimmed.slice(1) : trimmed).split(".");
  if (integerPart.length > 20) {
    throw new BankFeeAllocationError(errorCode, `${fieldLabel}超出可保存范围`);
  }
  const units =
    BigInt(integerPart) * SCALE_4DP + BigInt(fracPart.padEnd(4, "0"));
  if (negative && units !== 0n) {
    throw new BankFeeAllocationError(errorCode, `${fieldLabel}不能为负数`);
  }
  if (units > DECIMAL_24_4_MAX_UNITS) {
    throw new BankFeeAllocationError(errorCode, `${fieldLabel}超出可保存范围`);
  }
  return units;
}

function formatScaled4Units(units: bigint): string {
  if (units < 0n || units > DECIMAL_24_4_MAX_UNITS) {
    throw new BankFeeAllocationError("INVALID_INPUT", "金额计算结果超出范围");
  }
  const whole = units / SCALE_4DP;
  const frac = (units % SCALE_4DP).toString().padStart(4, "0");
  return `${whole}.${frac}`;
}

function parseCentsValue(
  raw: string | bigint,
  fieldLabel: string,
  errorCode: BankFeeAllocationErrorCode = "INVALID_INPUT",
  options: { allowZero?: boolean } = {}
): bigint {
  let cents: bigint;
  if (typeof raw === "bigint") {
    cents = raw;
  } else if (typeof raw === "string" && /^(?:0|[1-9]\d*)$/u.test(raw.trim())) {
    cents = BigInt(raw.trim());
  } else {
    throw new BankFeeAllocationError(
      errorCode,
      `${fieldLabel}必须填写规范整数分`
    );
  }
  if (cents < 0n || (!options.allowZero && cents === 0n)) {
    throw new BankFeeAllocationError(
      errorCode,
      options.allowZero ? `${fieldLabel}不能为负数` : `${fieldLabel}必须大于 0`
    );
  }
  if (cents > PG_BIGINT_MAX) {
    throw new BankFeeAllocationError(errorCode, `${fieldLabel}超出系统可保存范围`);
  }
  return cents;
}

/**
 * Parses a positive yuan input string (max 2 decimal places) into exact integer cents.
 */
export function parseBankFeeAmountYuanToCents(
  raw: string,
  fieldLabel = "银行手续费"
): bigint {
  if (typeof raw !== "string") {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      `${fieldLabel}请填写正数金额，最多保留两位小数`
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BankFeeAllocationError("INVALID_INPUT", `请填写${fieldLabel}`);
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/u.test(trimmed)) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      `${fieldLabel}请填写正数金额，最多保留两位小数`
    );
  }
  const [integerPart, fracPart = ""] = trimmed.split(".");
  const cents =
    BigInt(integerPart) * YUAN_TO_CENTS + BigInt(fracPart.padEnd(2, "0"));
  if (cents <= 0n) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      `${fieldLabel}必须大于 0`
    );
  }
  if (cents > PG_BIGINT_MAX) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      `${fieldLabel}超出系统可保存范围`
    );
  }
  return cents;
}

/**
 * Parses an optional yuan input string (empty/null/"0"/"0.00" -> 0n) into non-negative integer cents.
 */
export function parseOptionalBankFeeAmountYuanToCents(
  raw: string | null | undefined,
  fieldLabel = "银行手续费"
): bigint {
  if (raw === null || raw === undefined) return 0n;
  const trimmed = raw.trim();
  if (!trimmed) return 0n;
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/u.test(trimmed)) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      `${fieldLabel}请填写非负金额，最多保留两位小数`
    );
  }
  const [integerPart, fracPart = ""] = trimmed.split(".");
  const cents =
    BigInt(integerPart) * YUAN_TO_CENTS + BigInt(fracPart.padEnd(2, "0"));
  if (cents > PG_BIGINT_MAX) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      `${fieldLabel}超出系统可保存范围`
    );
  }
  return cents;
}

export function bankFeeCentsToYuan4(cents: bigint | string): string {
  const parsed = parseCentsValue(cents, "金额", "INVALID_INPUT", {
    allowZero: true
  });
  return formatScaled4Units(parsed * CENTS_TO_4DP);
}

export function bankFeeCentsToPlainYuan(cents: bigint | string): string {
  const parsed = parseCentsValue(cents, "金额", "INVALID_INPUT", {
    allowZero: true
  });
  const whole = parsed / YUAN_TO_CENTS;
  const frac = (parsed % YUAN_TO_CENTS).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

export interface BankFeeSourceBatchInput {
  id: string;
  lineNo: number;
  amountYuan: string | null;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  pendingAllocation?: boolean;
}

export interface BankFeeAllocationAdjustmentInput {
  sourceBatchId: string;
  amountYuan?: string | null;
  amountCents?: string | bigint | null;
}

export interface BankFeePrimaryPaymentDeductionInput {
  sourceBatchId: string;
  amountYuan?: string | null;
  amountCents?: string | bigint | null;
}

export type BankFeeAllocationTier =
  | "company_daily"
  | "pending"
  | "attached_payment_source"
  | "project"
  | "manual";

export interface BankFeePlannedSourceAllocation {
  sourceBatchId: string;
  amountYuan: string;
  tier: BankFeeAllocationTier;
  lineNo: number;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  availableBeforeYuan: string;
  remainingAfterYuan: string;
}

export interface PlanBankFeeSourceAllocationsInput {
  entryMode: BankFeeEntryMode;
  feeCents: bigint | string;
  accountKind?: "company" | "public_cash";
  availableBalanceYuan: string | null | undefined;
  sources: readonly BankFeeSourceBatchInput[];
  pendingAllocationSourceIds?: readonly string[];
  hasAmbiguousTransferHold?: boolean;
  /**
   * Batch IDs already selected by the primary payment when `sources` already
   * reflects the primary payment deduction.
   */
  preferredSourceBatchIds?: readonly string[];
  /**
   * Pre-deductions of the primary payment when `sources` & `availableBalanceYuan`
   * have NOT yet had the primary payment subtracted (e.g., frontend preview or
   * contract payment before registration snapshot).
   */
  primaryPaymentAllocations?: readonly BankFeePrimaryPaymentDeductionInput[];
  /**
   * Explicit manual override allocations. Omit or pass undefined/null for automatic
   * priority deduction.
   */
  manualAllocations?: readonly BankFeeAllocationAdjustmentInput[] | null;
}

export interface PlanBankFeeSourceAllocationsResult {
  mode: "auto" | "manual";
  feeCents: string;
  feeYuan: string;
  availableBalanceBeforeFeeYuan: string;
  remainingAccountBalanceYuan: string;
  allocations: BankFeePlannedSourceAllocation[];
}

const VALID_PROJECT_STATUSES = new Set([
  "company_daily",
  "pending",
  "project"
]);

function resolveLineAmountUnits(
  item: { amountYuan?: string | null; amountCents?: string | bigint | null },
  fieldLabel: string,
  errorCode: BankFeeAllocationErrorCode
): bigint {
  const hasYuan =
    item.amountYuan !== undefined &&
    item.amountYuan !== null &&
    item.amountYuan.trim() !== "";
  const hasCents =
    item.amountCents !== undefined &&
    item.amountCents !== null &&
    String(item.amountCents).trim() !== "";

  if (!hasYuan && !hasCents) {
    throw new BankFeeAllocationError(
      errorCode,
      `请填写${fieldLabel}的扣减金额`
    );
  }
  const unitsFromYuan = hasYuan
    ? parseScaled4Units(item.amountYuan!, fieldLabel, errorCode)
    : null;
  const unitsFromCents = hasCents
    ? parseCentsValue(item.amountCents!, fieldLabel, errorCode) * CENTS_TO_4DP
    : null;

  if (
    unitsFromYuan !== null &&
    unitsFromCents !== null &&
    unitsFromYuan !== unitsFromCents
  ) {
    throw new BankFeeAllocationError(
      errorCode,
      `${fieldLabel}的元金额与分金额不一致`
    );
  }
  const units = unitsFromYuan ?? unitsFromCents!;
  if (units <= 0n) {
    throw new BankFeeAllocationError(
      errorCode,
      `${fieldLabel}必须大于 0`
    );
  }
  return units;
}

interface WorkingBatch {
  id: string;
  lineNo: number;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  isPending: boolean;
  availableUnits: bigint;
}

/**
 * Plans source-batch deductions for a company bank fee (`post_opening_deduct`).
 *
 * Enforces:
 * - Active corporate bank accounts only (never `public_cash`)
 * - Known balance and no ambiguous pending transfer holds
 * - Exclusion of `pendingAllocations`-conflicting or zero-balance batches
 * - Optional primary-payment pre-deductions (`attached_to_payment`)
 * - Explicit manual override sum & per-batch bounds validation, OR
 * - Automatic 3-tier priority deduction:
 *   1. `company_daily` (`lineNo ASC`)
 *   2. `pending` (`lineNo ASC`)
 *   3. `attached_payment_source` (`lineNo ASC`, attached mode only) -> `project` (`lineNo ASC`)
 */
export function planBankFeeSourceAllocations(
  input: PlanBankFeeSourceAllocationsInput
): PlanBankFeeSourceAllocationsResult {
  if (!BANK_FEE_ENTRY_MODES.includes(input.entryMode)) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      "银行手续费登记方式不正确"
    );
  }
  if (input.accountKind === "public_cash") {
    throw new BankFeeAllocationError(
      "PUBLIC_CASH_FORBIDDEN",
      "公共现金账户不支持登记银行手续费"
    );
  }

  const feeCents = parseCentsValue(
    input.feeCents,
    "银行手续费金额",
    "INVALID_INPUT"
  );
  const feeUnits = feeCents * CENTS_TO_4DP;
  const feeYuan = formatScaled4Units(feeUnits);

  if (
    input.availableBalanceYuan === null ||
    input.availableBalanceYuan === undefined ||
    input.availableBalanceYuan.trim() === ""
  ) {
    throw new BankFeeAllocationError(
      "UNKNOWN_BALANCE",
      "资金账户余额待核对（未知），暂不可扣减银行手续费"
    );
  }
  let availableBalanceUnits = parseScaled4Units(
    input.availableBalanceYuan,
    "账户可用余额"
  );

  if (input.hasAmbiguousTransferHold) {
    throw new BankFeeAllocationError(
      "AMBIGUOUS_HOLD",
      "资金账户存在待核对转款占用，暂不可扣减银行手续费"
    );
  }

  if (
    input.entryMode === "standalone" &&
    input.primaryPaymentAllocations &&
    input.primaryPaymentAllocations.length > 0
  ) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      "独立登记银行扣费不能包含原出款分摊"
    );
  }

  const pendingSet = new Set<string>();
  for (const id of input.pendingAllocationSourceIds ?? []) {
    if (typeof id === "string" && id.trim()) pendingSet.add(id.trim());
  }

  const batchesById = new Map<string, WorkingBatch>();
  for (const source of input.sources) {
    const id = typeof source.id === "string" ? source.id.trim() : "";
    if (!id) {
      throw new BankFeeAllocationError(
        "INVALID_INPUT",
        "资金来源批次标识不能为空"
      );
    }
    if (batchesById.has(id)) {
      throw new BankFeeAllocationError(
        "INVALID_INPUT",
        "资金来源批次列表存在重复编号"
      );
    }
    if (!VALID_PROJECT_STATUSES.has(source.projectStatus)) {
      throw new BankFeeAllocationError(
        "INVALID_INPUT",
        "资金来源批次归属状态无效"
      );
    }
    const isPending =
      source.pendingAllocation === true ||
      pendingSet.has(id) ||
      source.amountYuan === null;
    const availableUnits =
      isPending || source.amountYuan === null
        ? 0n
        : parseScaled4Units(source.amountYuan, "来源批次可用余额");
    batchesById.set(id, {
      id,
      lineNo: source.lineNo,
      sourceStatus: source.sourceStatus,
      sourceName: source.sourceName,
      projectStatus: source.projectStatus,
      projectId: source.projectId,
      isPending,
      availableUnits
    });
  }

  const preferredSet = new Set<string>();
  if (input.entryMode === "attached_to_payment") {
    for (const id of input.preferredSourceBatchIds ?? []) {
      if (typeof id === "string" && id.trim()) preferredSet.add(id.trim());
    }
  }

  const primaryAllocations = input.primaryPaymentAllocations ?? [];
  if (primaryAllocations.length > 0) {
    const seenPrimary = new Set<string>();
    let totalPrimaryUnits = 0n;
    const resolvedPrimary: Array<{ batch: WorkingBatch; units: bigint }> = [];
    for (const line of primaryAllocations) {
      const batchId =
        typeof line.sourceBatchId === "string" ? line.sourceBatchId.trim() : "";
      if (!batchId) {
        throw new BankFeeAllocationError(
          "INVALID_INPUT",
          "原出款资金来源批次标识不能为空"
        );
      }
      if (seenPrimary.has(batchId)) {
        throw new BankFeeAllocationError(
          "INVALID_INPUT",
          "原出款资金来源批次不能重复"
        );
      }
      seenPrimary.add(batchId);
      const units = resolveLineAmountUnits(
        line,
        "原出款来源金额",
        "INVALID_INPUT"
      );
      const batch = batchesById.get(batchId);
      if (!batch) {
        throw new BankFeeAllocationError(
          "SOURCE_BATCH_UNAVAILABLE",
          "原出款所选资金来源批次不存在"
        );
      }
      if (batch.isPending) {
        throw new BankFeeAllocationError(
          "PENDING_CONFLICT",
          "原出款所选资金来源存在待核对实付占用，暂不可扣减"
        );
      }
      if (batch.availableUnits < units) {
        throw new BankFeeAllocationError(
          "INSUFFICIENT_BALANCE",
          "原出款所选资金来源可用余额不足"
        );
      }
      totalPrimaryUnits += units;
      resolvedPrimary.push({ batch, units });
      preferredSet.add(batchId);
    }

    if (availableBalanceUnits < totalPrimaryUnits) {
      throw new BankFeeAllocationError(
        "INSUFFICIENT_BALANCE",
        "账户可用余额不足以支付原出款金额"
      );
    }
    availableBalanceUnits -= totalPrimaryUnits;
    for (const entry of resolvedPrimary) {
      entry.batch.availableUnits -= entry.units;
    }
  }

  if (availableBalanceUnits < feeUnits) {
    throw new BankFeeAllocationError(
      "INSUFFICIENT_BALANCE",
      primaryAllocations.length > 0
        ? "扣减本次出款后，账户剩余可用余额不足以支付银行手续费"
        : "账户可用余额不足以支付银行手续费"
    );
  }

  const availableBalanceBeforeFeeYuan = formatScaled4Units(availableBalanceUnits);
  const remainingAccountBalanceYuan = formatScaled4Units(
    availableBalanceUnits - feeUnits
  );

  if (input.manualAllocations !== undefined && input.manualAllocations !== null) {
    if (input.manualAllocations.length === 0) {
      throw new BankFeeAllocationError(
        "MANUAL_ALLOCATION_INVALID",
        "手工调整的资金来源分摊不能为空，且合计须等于银行手续费金额"
      );
    }

    const seenManual = new Set<string>();
    const planned: BankFeePlannedSourceAllocation[] = [];
    let manualTotalUnits = 0n;

    for (const line of input.manualAllocations) {
      const batchId =
        typeof line.sourceBatchId === "string" ? line.sourceBatchId.trim() : "";
      if (!batchId) {
        throw new BankFeeAllocationError(
          "MANUAL_ALLOCATION_INVALID",
          "手工调整分摊中的资金来源批次标识不能为空"
        );
      }
      if (seenManual.has(batchId)) {
        throw new BankFeeAllocationError(
          "MANUAL_ALLOCATION_INVALID",
          "手工调整的资金来源批次不能重复选择"
        );
      }
      seenManual.add(batchId);

      const units = resolveLineAmountUnits(
        line,
        "手工来源分摊金额",
        "MANUAL_ALLOCATION_INVALID"
      );

      const batch = batchesById.get(batchId);
      if (!batch) {
        throw new BankFeeAllocationError(
          "SOURCE_BATCH_UNAVAILABLE",
          "手工选择的资金来源批次不存在，请刷新后重试"
        );
      }
      if (batch.isPending) {
        throw new BankFeeAllocationError(
          "PENDING_CONFLICT",
          "所选资金来源批次存在待核对实付占用，不能用于扣减银行手续费"
        );
      }
      if (batch.availableUnits < units) {
        throw new BankFeeAllocationError(
          "SOURCE_BATCH_UNAVAILABLE",
          "所选资金来源批次可用余额不足以覆盖该笔手续费分摊"
        );
      }

      manualTotalUnits += units;
      planned.push({
        sourceBatchId: batch.id,
        amountYuan: formatScaled4Units(units),
        tier: "manual",
        lineNo: batch.lineNo,
        sourceStatus: batch.sourceStatus,
        sourceName: batch.sourceName,
        projectStatus: batch.projectStatus,
        projectId: batch.projectId,
        availableBeforeYuan: formatScaled4Units(batch.availableUnits),
        remainingAfterYuan: formatScaled4Units(batch.availableUnits - units)
      });
    }

    if (manualTotalUnits !== feeUnits) {
      throw new BankFeeAllocationError(
        "MANUAL_ALLOCATION_INVALID",
        "手工调整的资金来源分摊合计必须严格等于银行手续费金额"
      );
    }

    planned.sort(
      (a, b) => a.lineNo - b.lineNo || a.sourceBatchId.localeCompare(b.sourceBatchId)
    );

    return {
      mode: "manual",
      feeCents: feeCents.toString(),
      feeYuan,
      availableBalanceBeforeFeeYuan,
      remainingAccountBalanceYuan,
      allocations: planned
    };
  }

  const eligibleBatches = [...batchesById.values()].filter(
    (batch) => !batch.isPending && batch.availableUnits > 0n
  );
  const byLineOrder = (a: WorkingBatch, b: WorkingBatch) =>
    a.lineNo - b.lineNo || a.id.localeCompare(b.id);

  const visited = new Set<string>();
  const orderedSteps: Array<{ batch: WorkingBatch; tier: BankFeeAllocationTier }> =
    [];

  const pushBucket = (
    tier: BankFeeAllocationTier,
    predicate: (batch: WorkingBatch) => boolean
  ) => {
    const matches = eligibleBatches
      .filter((batch) => !visited.has(batch.id) && predicate(batch))
      .sort(byLineOrder);
    for (const batch of matches) {
      visited.add(batch.id);
      orderedSteps.push({ batch, tier });
    }
  };

  pushBucket("company_daily", (batch) => batch.projectStatus === "company_daily");
  pushBucket("pending", (batch) => batch.projectStatus === "pending");
  if (input.entryMode === "attached_to_payment" && preferredSet.size > 0) {
    pushBucket("attached_payment_source", (batch) => preferredSet.has(batch.id));
  }
  pushBucket("project", (batch) => batch.projectStatus === "project");

  let remaining = feeUnits;
  const allocations: BankFeePlannedSourceAllocation[] = [];

  for (const { batch, tier } of orderedSteps) {
    if (remaining === 0n) break;
    if (batch.availableUnits <= 0n) continue;
    const take =
      remaining < batch.availableUnits ? remaining : batch.availableUnits;
    if (take <= 0n) continue;
    const beforeUnits = batch.availableUnits;
    const afterUnits = beforeUnits - take;
    batch.availableUnits = afterUnits;
    remaining -= take;
    allocations.push({
      sourceBatchId: batch.id,
      amountYuan: formatScaled4Units(take),
      tier,
      lineNo: batch.lineNo,
      sourceStatus: batch.sourceStatus,
      sourceName: batch.sourceName,
      projectStatus: batch.projectStatus,
      projectId: batch.projectId,
      availableBeforeYuan: formatScaled4Units(beforeUnits),
      remainingAfterYuan: formatScaled4Units(afterUnits)
    });
  }

  if (remaining > 0n) {
    throw new BankFeeAllocationError(
      "INSUFFICIENT_BALANCE",
      "可用且未待核对的资金来源批次余额不足以覆盖银行手续费（可能存在待核对实付占用）"
    );
  }

  return {
    mode: "auto",
    feeCents: feeCents.toString(),
    feeYuan,
    availableBalanceBeforeFeeYuan,
    remainingAccountBalanceYuan,
    allocations
  };
}

export interface ReconciledSourceBatchSnapshot {
  id: string;
  lineNo: number;
  amountYuan: string;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
}

export interface ClonedSourceBatchDraft {
  previousSourceBatchId: string;
  lineNo: number;
  amountYuan: string;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
}

/**
 * Clones the latest confirmed registration's reconciled source batches and subtracts
 * the planned bank-fee allocations, verifying exact 4-decimal balance conservation.
 */
export function applyBankFeeDeductionsToReconciledBatches(params: {
  reconciledBalanceYuan: string;
  reconciledSources: readonly ReconciledSourceBatchSnapshot[];
  allocations: ReadonlyArray<{ sourceBatchId: string; amountYuan: string }>;
  expectedFeeYuan: string;
}): {
  nextBalanceYuan: string;
  clonedSources: ClonedSourceBatchDraft[];
} {
  const prevBalanceUnits = parseScaled4Units(
    params.reconciledBalanceYuan,
    "当前核对余额"
  );
  const feeUnits = parseScaled4Units(
    params.expectedFeeYuan,
    "银行手续费金额"
  );
  if (feeUnits <= 0n) {
    throw new BankFeeAllocationError("INVALID_INPUT", "银行手续费必须大于 0");
  }
  if (prevBalanceUnits < feeUnits) {
    throw new BankFeeAllocationError(
      "INSUFFICIENT_BALANCE",
      "账户当前核对余额不足以扣减银行手续费"
    );
  }

  const debitByBatchId = new Map<string, bigint>();
  let totalDebitUnits = 0n;
  for (const allocation of params.allocations) {
    const id = allocation.sourceBatchId.trim();
    if (!id || debitByBatchId.has(id)) {
      throw new BankFeeAllocationError(
        "INVALID_INPUT",
        "银行手续费来源扣减分摊存在无效或重复批次"
      );
    }
    const units = parseScaled4Units(allocation.amountYuan, "扣减分摊金额");
    if (units <= 0n) {
      throw new BankFeeAllocationError(
        "INVALID_INPUT",
        "来源扣减分摊金额必须大于 0"
      );
    }
    debitByBatchId.set(id, units);
    totalDebitUnits += units;
  }

  if (totalDebitUnits !== feeUnits) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      "银行手续费来源扣减合计与手续费金额不守恒"
    );
  }

  let matchedDebits = 0n;
  let nextSourceSumUnits = 0n;
  const clonedSources: ClonedSourceBatchDraft[] = params.reconciledSources.map(
    (source) => {
      const sourceUnits = parseScaled4Units(source.amountYuan, "来源批次金额");
      const debitUnits = debitByBatchId.get(source.id) ?? 0n;
      if (sourceUnits < debitUnits) {
        throw new BankFeeAllocationError(
          "INSUFFICIENT_BALANCE",
          "来源批次核对金额不足以扣减银行手续费"
        );
      }
      matchedDebits += debitUnits;
      const nextUnits = sourceUnits - debitUnits;
      nextSourceSumUnits += nextUnits;
      return {
        previousSourceBatchId: source.id,
        lineNo: source.lineNo,
        amountYuan: formatScaled4Units(nextUnits),
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId
      };
    }
  );

  if (matchedDebits !== feeUnits) {
    throw new BankFeeAllocationError(
      "SOURCE_BATCH_UNAVAILABLE",
      "部分银行手续费分摊批次未命中当前确认登记来源"
    );
  }

  const nextBalanceUnits = prevBalanceUnits - feeUnits;
  if (nextSourceSumUnits !== nextBalanceUnits) {
    throw new BankFeeAllocationError(
      "INVALID_INPUT",
      "银行手续费扣减后账户余额与来源批次合计不守恒"
    );
  }

  return {
    nextBalanceYuan: formatScaled4Units(nextBalanceUnits),
    clonedSources
  };
}
