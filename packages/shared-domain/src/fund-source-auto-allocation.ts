const SCALE_4DP = 10_000n;
const CENTS_TO_4DP = 100n;
const DECIMAL_24_4_MAX_UNITS = 10n ** 24n - 1n;
const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;

export type FundSourceAccountKind = "public_cash" | "company";

export type FundSourceCrossCompanyPolicy = "operational" | "contract";

export type FundSourceAllocationTier =
  | "current_project"
  | "pending_pool"
  | "company_daily"
  | "other_project"
  | "cross_company_owned"
  | "manual";

export type FundSourceAutoAllocationErrorCode =
  | "INVALID_INPUT"
  | "UNKNOWN_BALANCE"
  | "AMBIGUOUS_HOLD"
  | "INSUFFICIENT_BALANCE"
  | "PENDING_CONFLICT"
  | "SOURCE_BATCH_UNAVAILABLE"
  | "CROSS_COMPANY_SOURCE_FORBIDDEN"
  | "MANUAL_ALLOCATION_INVALID";

export class FundSourceAutoAllocationError extends Error {
  readonly code: FundSourceAutoAllocationErrorCode;

  constructor(code: FundSourceAutoAllocationErrorCode, message: string) {
    super(message);
    this.name = "FundSourceAutoAllocationError";
    this.code = code;
  }
}

export interface FundSourceBatchCandidate {
  id: string;
  lineNo: number;
  amountYuan: string | null;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  pendingAllocation?: boolean;
  /**
   * Verified continuous company owner of this source batch (for cross-company proxy payments).
   */
  ownedByCompanyId?: string | null;
  /**
   * Frontend read-model shorthand indicating verified company-owned unadvanced source.
   */
  isCompanyOwnedUnadvanced?: boolean;
}

export interface FundSourceManualAllocationInput {
  sourceBatchId: string;
  amountCents?: string | bigint | null;
  amountYuan?: string | null;
}

export interface FundSourceAutoAllocationContext {
  accountKind: FundSourceAccountKind;
  payerCompanyId?: string | null;
  originalDebtorCompanyId?: string | null;
  /**
   * Explicit cross-company proxy override. When omitted, derived from
   * `accountKind === "company" && Boolean(payerCompanyId) && Boolean(originalDebtorCompanyId) && payerCompanyId !== originalDebtorCompanyId`.
   */
  isCrossCompanyProxy?: boolean;
  projectId?: string | null;
  /**
   * Policy applied ONLY when `isCrossCompanyProxy` is true:
   * - `"operational"` (default): allows same-project batches or verified company-owned non-project batches.
   * - `"contract"`: allows same-project batches or `pending` batches (never `company_daily` or other-project batches).
   */
  crossCompanyPolicy?: FundSourceCrossCompanyPolicy;
}

export interface PlanFundSourceAllocationsInput {
  /** Payment amount in integer cents (for cents-based flows). Mutually exclusive with `amountYuan`. */
  amountCents?: string | bigint | null;
  /** Payment amount in yuan up to 4 decimal places (for yuan-based flows such as outbound loans). */
  amountYuan?: string | null;
  /** Optional account-level available balance check. If `null`, rejects with UNKNOWN_BALANCE. */
  availableBalanceYuan?: string | null;
  sources: readonly FundSourceBatchCandidate[];
  context: FundSourceAutoAllocationContext;
  pendingAllocationSourceIds?: readonly string[];
  hasAmbiguousTransferHold?: boolean;
  /**
   * Explicit manual allocations. Omit or pass `null`/`undefined` for automatic priority deduction.
   */
  manualAllocations?: readonly FundSourceManualAllocationInput[] | null;
}

export interface PlannedFundSourceAllocation {
  sourceBatchId: string;
  /** Exact integer cents string when divisible by 0.01 yuan (always non-null in cents mode). */
  amountCents: string | null;
  /** Exact 4-decimal-place yuan string (e.g. `"123.4500"`). */
  amountYuan: string;
  tier: FundSourceAllocationTier;
  lineNo: number;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  availableBeforeYuan: string;
  remainingAfterYuan: string;
}

export interface PlanFundSourceAllocationsResult {
  mode: "auto" | "manual";
  isCrossCompanyProxy: boolean;
  usedCrossProjectPool: boolean;
  totalAmountCents: string | null;
  totalAmountYuan: string;
  allocations: PlannedFundSourceAllocation[];
  eligibleAvailableYuan: string;
  remainingEligibleAvailableYuan: string;
}

export interface BatchFundSourceAllocationItemInput {
  itemKey: string;
  amountCents: string | bigint;
  projectId: string | null;
  originalDebtorCompanyId: string | null;
  manualAllocations?: readonly FundSourceManualAllocationInput[] | null;
}

export interface PlanFundSourceAllocationsBatchInput {
  accountKind: FundSourceAccountKind;
  payerCompanyId?: string | null;
  crossCompanyPolicy?: FundSourceCrossCompanyPolicy;
  availableBalanceYuan?: string | null;
  sources: readonly FundSourceBatchCandidate[];
  pendingAllocationSourceIds?: readonly string[];
  hasAmbiguousTransferHold?: boolean;
  items: readonly BatchFundSourceAllocationItemInput[];
}

export interface PlanFundSourceAllocationsBatchItemResult {
  itemKey: string;
  mode: "auto" | "manual";
  isCrossCompanyProxy: boolean;
  usedCrossProjectPool: boolean;
  amountCents: string;
  amountYuan: string;
  allocations: PlannedFundSourceAllocation[];
}

export interface PlanFundSourceAllocationsBatchResult {
  totalAmountCents: string;
  totalAmountYuan: string;
  items: PlanFundSourceAllocationsBatchItemResult[];
}

export interface SummarizeFundAccountPoolInput {
  sources: readonly FundSourceBatchCandidate[];
  context: FundSourceAutoAllocationContext;
  pendingAllocationSourceIds?: readonly string[];
  hasAmbiguousTransferHold?: boolean;
}

export interface SummarizeFundAccountPoolResult {
  isCrossCompanyProxy: boolean;
  eligibleSources: FundSourceBatchCandidate[];
  eligibleTotalYuan: string;
  eligibleTotalCents: string;
  hasCrossProjectSources: boolean;
  hasPendingConflictSources: boolean;
}

const VALID_PROJECT_STATUSES = new Set([
  "company_daily",
  "pending",
  "project"
]);

function parseScaled4Units(
  value: string,
  fieldLabel: string,
  errorCode: FundSourceAutoAllocationErrorCode = "INVALID_INPUT",
  options: { allowZero?: boolean } = {}
): bigint {
  if (typeof value !== "string") {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}格式不正确，请填写规范数字`
    );
  }
  const trimmed = value.trim();
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u.test(trimmed)) {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}格式不正确，最多保留 4 位小数`
    );
  }
  const negative = trimmed.startsWith("-");
  const [integerPart, fracPart = ""] = (
    negative ? trimmed.slice(1) : trimmed
  ).split(".");
  if (integerPart.length > 20) {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}超出可保存范围`
    );
  }
  const units =
    BigInt(integerPart) * SCALE_4DP + BigInt(fracPart.padEnd(4, "0"));
  if (negative && units !== 0n) {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}不能为负数`
    );
  }
  if (!options.allowZero && units === 0n) {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}必须大于 0`
    );
  }
  if (units > DECIMAL_24_4_MAX_UNITS) {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}超出可保存范围`
    );
  }
  return units;
}

function formatScaled4Units(units: bigint): string {
  if (units < 0n || units > DECIMAL_24_4_MAX_UNITS) {
    throw new FundSourceAutoAllocationError(
      "INVALID_INPUT",
      "金额计算结果超出范围"
    );
  }
  const whole = units / SCALE_4DP;
  const frac = (units % SCALE_4DP).toString().padStart(4, "0");
  return `${whole}.${frac}`;
}

function parseCentsValue(
  raw: string | bigint,
  fieldLabel: string,
  errorCode: FundSourceAutoAllocationErrorCode = "INVALID_INPUT",
  options: { allowZero?: boolean } = {}
): bigint {
  let cents: bigint;
  if (typeof raw === "bigint") {
    cents = raw;
  } else if (typeof raw === "string" && /^(?:0|[1-9]\d*)$/u.test(raw.trim())) {
    cents = BigInt(raw.trim());
  } else {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}必须填写规范整数分`
    );
  }
  if (cents < 0n || (!options.allowZero && cents === 0n)) {
    throw new FundSourceAutoAllocationError(
      errorCode,
      options.allowZero ? `${fieldLabel}不能为负数` : `${fieldLabel}必须大于 0`
    );
  }
  if (cents > PG_BIGINT_MAX) {
    throw new FundSourceAutoAllocationError(
      errorCode,
      `${fieldLabel}超出系统可保存范围`
    );
  }
  return cents;
}

function unitsToExactCentsOrNull(units: bigint): string | null {
  return units % CENTS_TO_4DP === 0n ? (units / CENTS_TO_4DP).toString() : null;
}

function resolveRequestedTarget(input: {
  amountCents?: string | bigint | null;
  amountYuan?: string | null;
}): { units: bigint; centsMode: boolean } {
  const hasCents =
    input.amountCents !== undefined &&
    input.amountCents !== null &&
    String(input.amountCents).trim() !== "";
  const hasYuan =
    input.amountYuan !== undefined &&
    input.amountYuan !== null &&
    input.amountYuan.trim() !== "";

  if (!hasCents && !hasYuan) {
    throw new FundSourceAutoAllocationError(
      "INVALID_INPUT",
      "请提供有效的付款金额"
    );
  }
  const unitsFromCents = hasCents
    ? parseCentsValue(input.amountCents!, "付款金额", "INVALID_INPUT") *
      CENTS_TO_4DP
    : null;
  const unitsFromYuan = hasYuan
    ? parseScaled4Units(input.amountYuan!, "付款金额", "INVALID_INPUT")
    : null;

  if (
    unitsFromCents !== null &&
    unitsFromYuan !== null &&
    unitsFromCents !== unitsFromYuan
  ) {
    throw new FundSourceAutoAllocationError(
      "INVALID_INPUT",
      "付款金额的元与分不一致"
    );
  }
  if (unitsFromCents !== null) {
    return { units: unitsFromCents, centsMode: true };
  }
  return { units: unitsFromYuan!, centsMode: false };
}

function resolveManualLineUnits(
  line: FundSourceManualAllocationInput,
  centsMode: boolean
): bigint {
  const hasCents =
    line.amountCents !== undefined &&
    line.amountCents !== null &&
    String(line.amountCents).trim() !== "";
  const hasYuan =
    line.amountYuan !== undefined &&
    line.amountYuan !== null &&
    line.amountYuan.trim() !== "";

  if (!hasCents && !hasYuan) {
    throw new FundSourceAutoAllocationError(
      "MANUAL_ALLOCATION_INVALID",
      "请填写手工来源分摊金额"
    );
  }
  const unitsFromCents = hasCents
    ? parseCentsValue(
        line.amountCents!,
        "手工来源分摊金额",
        "MANUAL_ALLOCATION_INVALID"
      ) * CENTS_TO_4DP
    : null;
  const unitsFromYuan = hasYuan
    ? parseScaled4Units(
        line.amountYuan!,
        "手工来源分摊金额",
        "MANUAL_ALLOCATION_INVALID"
      )
    : null;

  if (
    unitsFromCents !== null &&
    unitsFromYuan !== null &&
    unitsFromCents !== unitsFromYuan
  ) {
    throw new FundSourceAutoAllocationError(
      "MANUAL_ALLOCATION_INVALID",
      "手工来源分摊的元金额与分金额不一致"
    );
  }
  const units = unitsFromCents ?? unitsFromYuan!;
  if (centsMode && units % CENTS_TO_4DP !== 0n) {
    throw new FundSourceAutoAllocationError(
      "MANUAL_ALLOCATION_INVALID",
      "手工来源分摊金额必须精确到分"
    );
  }
  return units;
}

/**
 * Determines whether this payment is a cross-company proxy payment
 * (a corporate account paying on behalf of a DIFFERENT debtor corporate entity).
 */
export function resolveIsCrossCompanyProxy(
  context: FundSourceAutoAllocationContext
): boolean {
  if (context.accountKind === "public_cash") {
    return false;
  }
  if (typeof context.isCrossCompanyProxy === "boolean") {
    return context.isCrossCompanyProxy;
  }
  const payer = context.payerCompanyId?.trim() || null;
  const debtor = context.originalDebtorCompanyId?.trim() || null;
  return Boolean(payer && debtor && payer !== debtor);
}

function isVerifiedCompanyOwnedBatch(
  batch: Pick<
    FundSourceBatchCandidate,
    "ownedByCompanyId" | "isCompanyOwnedUnadvanced"
  >,
  payerCompanyId: string | null | undefined
): boolean {
  const payer = payerCompanyId?.trim() || null;
  if (payer && batch.ownedByCompanyId && batch.ownedByCompanyId === payer) {
    return true;
  }
  return batch.isCompanyOwnedUnadvanced === true;
}

/**
 * Checks whether a single source batch is eligible under the given payment context
 * (ignoring balance / pending state).
 *
 * - Public cash & same-company corporate accounts: all valid batches in the account are
 *   eligible (current project -> pending pool -> company_daily -> other project batches).
 * - Cross-company proxy payments: strictly enforces the corporate compliance redline
 *   (no other-project batches; non-project batches require verified company ownership
 *   under operational policy, or `pending` only under contract policy).
 */
export function isFundSourceBatchEligibleForContext(
  batch: Pick<
    FundSourceBatchCandidate,
    | "projectStatus"
    | "projectId"
    | "ownedByCompanyId"
    | "isCompanyOwnedUnadvanced"
  > & { sourceStatus?: string },
  context: FundSourceAutoAllocationContext
): boolean {
  if (!VALID_PROJECT_STATUSES.has(batch.projectStatus)) {
    return false;
  }
  const isCrossCompany = resolveIsCrossCompanyProxy(context);
  if (!isCrossCompany) {
    return true;
  }
  const policy = context.crossCompanyPolicy ?? "operational";
  if (
    policy === "operational" &&
    batch.sourceStatus !== undefined &&
    batch.sourceStatus !== "known"
  ) {
    return false;
  }
  const targetProjectId = context.projectId?.trim() || null;
  if (batch.projectStatus === "project") {
    return Boolean(targetProjectId && batch.projectId === targetProjectId);
  }
  if (policy === "contract") {
    return batch.projectStatus === "pending";
  }
  return isVerifiedCompanyOwnedBatch(batch, context.payerCompanyId);
}

interface WorkingBatch {
  id: string;
  lineNo: number;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  ownedByCompanyId: string | null;
  isCompanyOwnedUnadvanced: boolean;
  isPending: boolean;
  availableUnits: bigint;
}

function buildWorkingBatches(
  sources: readonly FundSourceBatchCandidate[],
  pendingAllocationSourceIds?: readonly string[]
): Map<string, WorkingBatch> {
  const pendingSet = new Set<string>();
  for (const id of pendingAllocationSourceIds ?? []) {
    if (typeof id === "string" && id.trim()) pendingSet.add(id.trim());
  }

  const batchesById = new Map<string, WorkingBatch>();
  for (const source of sources) {
    const id = typeof source.id === "string" ? source.id.trim() : "";
    if (!id) {
      throw new FundSourceAutoAllocationError(
        "INVALID_INPUT",
        "资金来源批次标识不能为空"
      );
    }
    if (batchesById.has(id)) {
      throw new FundSourceAutoAllocationError(
        "INVALID_INPUT",
        "资金来源批次列表存在重复编号"
      );
    }
    if (!VALID_PROJECT_STATUSES.has(source.projectStatus)) {
      throw new FundSourceAutoAllocationError(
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
        : parseScaled4Units(source.amountYuan, "来源批次可用余额", "INVALID_INPUT", {
            allowZero: true
          });
    batchesById.set(id, {
      id,
      lineNo: source.lineNo,
      sourceStatus: source.sourceStatus,
      sourceName: source.sourceName,
      projectStatus: source.projectStatus,
      projectId: source.projectId,
      ownedByCompanyId: source.ownedByCompanyId ?? null,
      isCompanyOwnedUnadvanced: source.isCompanyOwnedUnadvanced === true,
      isPending,
      availableUnits
    });
  }
  return batchesById;
}

function usableBatchUnits(batch: WorkingBatch, centsMode: boolean): bigint {
  if (batch.isPending || batch.availableUnits <= 0n) return 0n;
  return centsMode
    ? (batch.availableUnits / CENTS_TO_4DP) * CENTS_TO_4DP
    : batch.availableUnits;
}

function planSingleFromWorkingBatches(params: {
  targetUnits: bigint;
  centsMode: boolean;
  batchesById: Map<string, WorkingBatch>;
  context: FundSourceAutoAllocationContext;
  manualAllocations?: readonly FundSourceManualAllocationInput[] | null;
}): PlanFundSourceAllocationsResult {
  const { targetUnits, centsMode, batchesById, context, manualAllocations } =
    params;
  const isCrossCompany = resolveIsCrossCompanyProxy(context);
  const targetProjectId = context.projectId?.trim() || null;

  let eligibleAvailableUnits = 0n;
  for (const batch of batchesById.values()) {
    if (isFundSourceBatchEligibleForContext(batch, context)) {
      eligibleAvailableUnits += usableBatchUnits(batch, centsMode);
    }
  }

  if (manualAllocations !== undefined && manualAllocations !== null) {
    if (manualAllocations.length === 0) {
      throw new FundSourceAutoAllocationError(
        "MANUAL_ALLOCATION_INVALID",
        "手工指定的资金来源分摊不能为空，且合计必须等于实际付款金额"
      );
    }

    const seen = new Set<string>();
    const pendingCommit: Array<{
      batch: WorkingBatch;
      units: bigint;
      beforeUnits: bigint;
    }> = [];
    let manualTotalUnits = 0n;

    for (const line of manualAllocations) {
      const batchId =
        typeof line.sourceBatchId === "string" ? line.sourceBatchId.trim() : "";
      if (!batchId) {
        throw new FundSourceAutoAllocationError(
          "MANUAL_ALLOCATION_INVALID",
          "手工资金来源批次标识不能为空"
        );
      }
      if (seen.has(batchId)) {
        throw new FundSourceAutoAllocationError(
          "MANUAL_ALLOCATION_INVALID",
          "资金来源分摊不能重复选择同一批次"
        );
      }
      seen.add(batchId);

      const units = resolveManualLineUnits(line, centsMode);
      const batch = batchesById.get(batchId);
      if (!batch) {
        throw new FundSourceAutoAllocationError(
          "SOURCE_BATCH_UNAVAILABLE",
          "所选资金来源批次不存在，请刷新后重试"
        );
      }
      if (batch.isPending) {
        throw new FundSourceAutoAllocationError(
          "PENDING_CONFLICT",
          "所选资金来源存在待核对占用，暂不可扣减"
        );
      }
      if (!isFundSourceBatchEligibleForContext(batch, context)) {
        throw new FundSourceAutoAllocationError(
          "CROSS_COMPANY_SOURCE_FORBIDDEN",
          "跨我方公司代付严禁挪用其他项目专款或未核实归属资金，请重新核对代付资金来源"
        );
      }
      if (batch.availableUnits < units) {
        throw new FundSourceAutoAllocationError(
          "INSUFFICIENT_BALANCE",
          "所选资金来源可用余额不足，请重新核对来源"
        );
      }
      manualTotalUnits += units;
      pendingCommit.push({ batch, units, beforeUnits: batch.availableUnits });
    }

    if (manualTotalUnits !== targetUnits) {
      throw new FundSourceAutoAllocationError(
        "MANUAL_ALLOCATION_INVALID",
        "资金来源分摊合计必须严格等于实际付款金额"
      );
    }

    const allocations: PlannedFundSourceAllocation[] = [];
    let usedCrossProjectPool = false;
    for (const entry of pendingCommit) {
      const afterUnits = entry.beforeUnits - entry.units;
      entry.batch.availableUnits = afterUnits;
      if (
        entry.batch.projectStatus === "project" &&
        entry.batch.projectId !== targetProjectId
      ) {
        usedCrossProjectPool = true;
      }
      allocations.push({
        sourceBatchId: entry.batch.id,
        amountCents: unitsToExactCentsOrNull(entry.units),
        amountYuan: formatScaled4Units(entry.units),
        tier: "manual",
        lineNo: entry.batch.lineNo,
        sourceStatus: entry.batch.sourceStatus,
        sourceName: entry.batch.sourceName,
        projectStatus: entry.batch.projectStatus,
        projectId: entry.batch.projectId,
        availableBeforeYuan: formatScaled4Units(entry.beforeUnits),
        remainingAfterYuan: formatScaled4Units(afterUnits)
      });
    }

    allocations.sort(
      (a, b) =>
        a.lineNo - b.lineNo || a.sourceBatchId.localeCompare(b.sourceBatchId)
    );

    return {
      mode: "manual",
      isCrossCompanyProxy: isCrossCompany,
      usedCrossProjectPool,
      totalAmountCents: unitsToExactCentsOrNull(targetUnits),
      totalAmountYuan: formatScaled4Units(targetUnits),
      allocations,
      eligibleAvailableYuan: formatScaled4Units(eligibleAvailableUnits),
      remainingEligibleAvailableYuan: formatScaled4Units(
        eligibleAvailableUnits - targetUnits
      )
    };
  }

  // Automatic deterministic priority deduction
  const byFifo = (a: WorkingBatch, b: WorkingBatch) =>
    a.lineNo - b.lineNo || a.id.localeCompare(b.id);

  const eligibleBatches = [...batchesById.values()].filter(
    (batch) =>
      !batch.isPending &&
      usableBatchUnits(batch, centsMode) > 0n &&
      isFundSourceBatchEligibleForContext(batch, context)
  );

  const visited = new Set<string>();
  const orderedSteps: Array<{
    batch: WorkingBatch;
    tier: FundSourceAllocationTier;
  }> = [];

  const pushTier = (
    tier: FundSourceAllocationTier,
    predicate: (batch: WorkingBatch) => boolean
  ) => {
    const matches = eligibleBatches
      .filter((batch) => !visited.has(batch.id) && predicate(batch))
      .sort(byFifo);
    for (const batch of matches) {
      visited.add(batch.id);
      orderedSteps.push({ batch, tier });
    }
  };

  // Tier 1: current project earmarked funds (when payment is project-scoped)
  if (targetProjectId) {
    pushTier(
      "current_project",
      (batch) =>
        batch.projectStatus === "project" &&
        batch.projectId === targetProjectId
    );
  }

  if (isCrossCompany) {
    // Cross-company proxy: strictly preserve redline (never touch other projects' batches)
    const policy = context.crossCompanyPolicy ?? "operational";
    if (policy === "contract") {
      pushTier("pending_pool", (batch) => batch.projectStatus === "pending");
    } else {
      pushTier(
        "cross_company_owned",
        (batch) =>
          batch.projectStatus === "pending" &&
          isVerifiedCompanyOwnedBatch(batch, context.payerCompanyId)
      );
      pushTier(
        "cross_company_owned",
        (batch) =>
          batch.projectStatus === "company_daily" &&
          isVerifiedCompanyOwnedBatch(batch, context.payerCompanyId)
      );
    }
  } else {
    // Public cash or same-company corporate account:
    // Tier 2: pending / company pool (FIFO)
    pushTier("pending_pool", (batch) => batch.projectStatus === "pending");
    // Tier 3: company_daily pool (FIFO)
    pushTier("company_daily", (batch) => batch.projectStatus === "company_daily");
    // Tier 4: remaining project batches within the same account (FIFO, intra-account liquidity)
    pushTier("other_project", (batch) => batch.projectStatus === "project");
  }

  let remaining = targetUnits;
  const allocations: PlannedFundSourceAllocation[] = [];
  let usedCrossProjectPool = false;

  for (const { batch, tier } of orderedSteps) {
    if (remaining === 0n) break;
    const usable = usableBatchUnits(batch, centsMode);
    if (usable <= 0n) continue;
    const take = remaining < usable ? remaining : usable;
    if (take <= 0n) continue;
    const beforeUnits = batch.availableUnits;
    const afterUnits = beforeUnits - take;
    batch.availableUnits = afterUnits;
    remaining -= take;
    if (tier === "other_project") {
      usedCrossProjectPool = true;
    }
    allocations.push({
      sourceBatchId: batch.id,
      amountCents: unitsToExactCentsOrNull(take),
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
    const hasPendingConflict = [...batchesById.values()].some(
      (batch) =>
        batch.isPending && isFundSourceBatchEligibleForContext(batch, context)
    );
    if (hasPendingConflict) {
      throw new FundSourceAutoAllocationError(
        "PENDING_CONFLICT",
        "所选资金账户存在待核对占用，剩余可用资金不足以自动分摊本次付款"
      );
    }
    throw new FundSourceAutoAllocationError(
      "INSUFFICIENT_BALANCE",
      isCrossCompany
        ? "跨我方公司代付可用自有资金来源不足，请核对代付账户资金来源"
        : "资金账户可用余额不足，无法自动分摊本次付款"
    );
  }

  return {
    mode: "auto",
    isCrossCompanyProxy: isCrossCompany,
    usedCrossProjectPool,
    totalAmountCents: unitsToExactCentsOrNull(targetUnits),
    totalAmountYuan: formatScaled4Units(targetUnits),
    allocations,
    eligibleAvailableYuan: formatScaled4Units(eligibleAvailableUnits),
    remainingEligibleAvailableYuan: formatScaled4Units(
      eligibleAvailableUnits - targetUnits
    )
  };
}

/**
 * Pure, deterministic fund-source auto-allocation engine shared by backend transactions
 * and frontend previews.
 *
 * Priority order (for `public_cash` and same-company `company` accounts):
 * 1. Current project earmarked funds (`projectStatus === "project" && projectId === context.projectId`, FIFO)
 * 2. Company/public pooling funds (`projectStatus === "pending"`, FIFO)
 * 3. Company daily pool (`projectStatus === "company_daily"`, FIFO)
 * 4. Remaining available project batches in the same account (`projectStatus === "project"`, FIFO)
 *
 * Cross-company proxy payments (`payerCompanyId !== originalDebtorCompanyId`) strictly
 * preserve the corporate compliance redline and never draw from unrelated projects' batches.
 */
export function planFundSourceAllocations(
  input: PlanFundSourceAllocationsInput
): PlanFundSourceAllocationsResult {
  if (
    input.context.accountKind !== "public_cash" &&
    input.context.accountKind !== "company"
  ) {
    throw new FundSourceAutoAllocationError(
      "INVALID_INPUT",
      "资金账户类型不正确"
    );
  }
  const { units: targetUnits, centsMode } = resolveRequestedTarget({
    amountCents: input.amountCents,
    amountYuan: input.amountYuan
  });

  if (input.availableBalanceYuan === null) {
    throw new FundSourceAutoAllocationError(
      "UNKNOWN_BALANCE",
      "资金账户余额待核对（未知），暂不可扣减余额"
    );
  }
  if (input.hasAmbiguousTransferHold) {
    throw new FundSourceAutoAllocationError(
      "AMBIGUOUS_HOLD",
      "资金账户存在待核对转款占用，暂不可扣减余额"
    );
  }
  if (input.availableBalanceYuan !== undefined) {
    const accountUnits = parseScaled4Units(
      input.availableBalanceYuan,
      "账户可用余额",
      "INVALID_INPUT",
      { allowZero: true }
    );
    if (accountUnits < targetUnits) {
      throw new FundSourceAutoAllocationError(
        "INSUFFICIENT_BALANCE",
        "资金账户可用余额不足，请先核对实际资金"
      );
    }
  }

  const batchesById = buildWorkingBatches(
    input.sources,
    input.pendingAllocationSourceIds
  );

  return planSingleFromWorkingBatches({
    targetUnits,
    centsMode,
    batchesById,
    context: input.context,
    manualAllocations: input.manualAllocations
  });
}

/**
 * Deterministic multi-item sequential auto-allocation planner (e.g., batch expense payments).
 * Each item deducts from the running working balances of the same account snapshot so
 * batches are never over-allocated across items in a batch.
 */
export function planFundSourceAllocationsBatch(
  input: PlanFundSourceAllocationsBatchInput
): PlanFundSourceAllocationsBatchResult {
  if (
    input.accountKind !== "public_cash" &&
    input.accountKind !== "company"
  ) {
    throw new FundSourceAutoAllocationError(
      "INVALID_INPUT",
      "资金账户类型不正确"
    );
  }
  if (!input.items.length) {
    throw new FundSourceAutoAllocationError(
      "INVALID_INPUT",
      "批量付款明细不能为空"
    );
  }
  if (input.availableBalanceYuan === null) {
    throw new FundSourceAutoAllocationError(
      "UNKNOWN_BALANCE",
      "资金账户余额待核对（未知），暂不可扣减余额"
    );
  }
  if (input.hasAmbiguousTransferHold) {
    throw new FundSourceAutoAllocationError(
      "AMBIGUOUS_HOLD",
      "资金账户存在待核对转款占用，暂不可扣减余额"
    );
  }

  const parsedItems = input.items.map((item) => {
    const cents = parseCentsValue(item.amountCents, "实付金额", "INVALID_INPUT");
    return { item, cents, units: cents * CENTS_TO_4DP };
  });
  const totalCents = parsedItems.reduce((sum, entry) => sum + entry.cents, 0n);
  const totalUnits = totalCents * CENTS_TO_4DP;

  if (input.availableBalanceYuan !== undefined) {
    const accountUnits = parseScaled4Units(
      input.availableBalanceYuan,
      "账户可用余额",
      "INVALID_INPUT",
      { allowZero: true }
    );
    if (accountUnits < totalUnits) {
      throw new FundSourceAutoAllocationError(
        "INSUFFICIENT_BALANCE",
        "资金账户可用余额不足以支付本次批量付款总额"
      );
    }
  }

  const batchesById = buildWorkingBatches(
    input.sources,
    input.pendingAllocationSourceIds
  );

  // Reserve explicit manual allocations first? No: process items in caller's deterministic order
  // so that sequential registration snapshots match per-item deductions cleanly.
  // To guarantee manual items cannot be starved by earlier auto items, we validate manual items
  // first against a cloned pool if mixed, OR run in caller order (in practice batch UI is either
  // all-auto or all-manual, and running manual items' reservations first guarantees no starvation).
  const resultsByIndex = new Array<PlanFundSourceAllocationsBatchItemResult>(
    parsedItems.length
  );

  const manualIndices: number[] = [];
  const autoIndices: number[] = [];
  parsedItems.forEach((entry, index) => {
    if (
      entry.item.manualAllocations !== undefined &&
      entry.item.manualAllocations !== null
    ) {
      manualIndices.push(index);
    } else {
      autoIndices.push(index);
    }
  });

  for (const idx of [...manualIndices, ...autoIndices]) {
    const entry = parsedItems[idx]!;
    const planned = planSingleFromWorkingBatches({
      targetUnits: entry.units,
      centsMode: true,
      batchesById,
      context: {
        accountKind: input.accountKind,
        payerCompanyId: input.payerCompanyId,
        originalDebtorCompanyId: entry.item.originalDebtorCompanyId,
        projectId: entry.item.projectId,
        crossCompanyPolicy: input.crossCompanyPolicy ?? "operational"
      },
      manualAllocations: entry.item.manualAllocations
    });
    resultsByIndex[idx] = {
      itemKey: entry.item.itemKey,
      mode: planned.mode,
      isCrossCompanyProxy: planned.isCrossCompanyProxy,
      usedCrossProjectPool: planned.usedCrossProjectPool,
      amountCents: entry.cents.toString(),
      amountYuan: planned.totalAmountYuan,
      allocations: planned.allocations
    };
  }

  return {
    totalAmountCents: totalCents.toString(),
    totalAmountYuan: formatScaled4Units(totalUnits),
    items: resultsByIndex
  };
}

/**
 * Summarizes the unified available funding pool for an account in a given payment context
 * (used by frontend payment forms to display a single unified balance and eligible sources).
 */
export function summarizeFundAccountPool(
  input: SummarizeFundAccountPoolInput
): SummarizeFundAccountPoolResult {
  const isCrossCompanyProxy = resolveIsCrossCompanyProxy(input.context);
  const targetProjectId = input.context.projectId?.trim() || null;
  const pendingSet = new Set<string>();
  for (const id of input.pendingAllocationSourceIds ?? []) {
    if (typeof id === "string" && id.trim()) pendingSet.add(id.trim());
  }

  const eligibleSources: FundSourceBatchCandidate[] = [];
  let totalUnits = 0n;
  let totalCents = 0n;
  let hasCrossProjectSources = false;
  let hasPendingConflictSources = Boolean(input.hasAmbiguousTransferHold);

  for (const source of input.sources) {
    if (!source.id || !VALID_PROJECT_STATUSES.has(source.projectStatus)) {
      continue;
    }
    if (!isFundSourceBatchEligibleForContext(source, input.context)) {
      continue;
    }
    const isPending =
      source.pendingAllocation === true ||
      pendingSet.has(source.id) ||
      source.amountYuan === null;
    if (isPending) {
      hasPendingConflictSources = true;
      continue;
    }
    let units: bigint;
    try {
      units = parseScaled4Units(source.amountYuan!, "来源批次余额", "INVALID_INPUT", {
        allowZero: true
      });
    } catch {
      continue;
    }
    if (units <= 0n) continue;
    eligibleSources.push(source);
    totalUnits += units;
    totalCents += units / CENTS_TO_4DP;
    if (
      source.projectStatus === "project" &&
      source.projectId !== targetProjectId
    ) {
      hasCrossProjectSources = true;
    }
  }

  return {
    isCrossCompanyProxy,
    eligibleSources,
    eligibleTotalYuan: formatScaled4Units(totalUnits),
    eligibleTotalCents: totalCents.toString(),
    hasCrossProjectSources,
    hasPendingConflictSources
  };
}
