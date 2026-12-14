import {
  BankFeeAllocationError,
  parseBankFeeAmountYuanToCents,
  planBankFeeSourceAllocations,
  type BankFeeAllocationAdjustmentInput,
  type BankFeeAllocationTier,
  type BankFeePlannedSourceAllocation,
  type PlanBankFeeSourceAllocationsResult
} from "@jiangkong/shared-domain";
import type {
  BankFeeAccountOption,
  BankFeeAccountSourceOption,
  BankFeeRecord
} from "../../api/bank-fee.api";

export interface BankFeeOriginLink {
  path: string;
  label: string;
}

export interface BankFeePreviewResult {
  plan: PlanBankFeeSourceAllocationsResult | null;
  error: string;
}

export function formatBankFeeSourceBatchLabel(source: {
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectName?: string | null;
}): string {
  const originText =
    source.sourceStatus === "known" && source.sourceName?.trim()
      ? source.sourceName.trim()
      : "来源待核对";
  const projectText =
    source.projectStatus === "company_daily"
      ? "公司日常"
      : source.projectStatus === "pending"
        ? "统筹待归属"
        : source.projectName?.trim() || "项目专款";
  return `${originText} · ${projectText}`;
}

export function bankFeeAllocationTierLabel(tier: BankFeeAllocationTier): string {
  switch (tier) {
    case "company_daily":
      return "第 1 优先级 · 公司日常";
    case "pending":
      return "第 2 优先级 · 统筹待归属";
    case "attached_payment_source":
      return "第 3 优先级 · 原出款同批次顺延";
    case "project":
      return "第 3 优先级 · 项目资金池顺延";
    case "manual":
      return "手工微调";
    default:
      return tier;
  }
}

export function resolveBankFeeOriginLink(
  record: Pick<
    BankFeeRecord,
    "entryMode" | "sourceBusinessType" | "sourceBusinessId" | "sourceBusinessCodeSnapshot"
  >
): BankFeeOriginLink | null {
  if (record.entryMode !== "attached_to_payment" || !record.sourceBusinessType) {
    return null;
  }
  const id = record.sourceBusinessId?.trim();
  const code = record.sourceBusinessCodeSnapshot?.trim();
  const codeSuffix = code ? `（${code}）` : "";

  switch (record.sourceBusinessType) {
    case "offline_paid_backfill":
      return id
        ? { path: `/线下已付补录/${encodeURIComponent(id)}`, label: `查看线下已付补录单${codeSuffix}` }
        : null;
    case "principal_return_payment":
      return id
        ? { path: `/垫资本金归还/${encodeURIComponent(id)}`, label: `查看垫资本金归还单${codeSuffix}` }
        : null;
    case "company_transfer":
      return { path: "/公司互转台账", label: `查看公司互转台账${codeSuffix}` };
    case "fund_account_transfer":
      return { path: "/资金账户", label: `查看资金账户转款${codeSuffix}` };
    case "expense_claim_payment_batch":
    case "operational_payment":
    case "employee_loan_disbursement":
      return { path: "/统一资金办理工作台", label: `查看统一资金办理工作台${codeSuffix}` };
    case "contract_payment_execution":
      return { path: "/付款管理", label: `查看合同付款台账${codeSuffix}` };
    default:
      return null;
  }
}

export function computeStandaloneBankFeePreview(params: {
  account: BankFeeAccountOption | null;
  amountYuan: string;
  manualMode: boolean;
  manualInputs: Readonly<Record<string, string>>;
}): BankFeePreviewResult {
  const { account, amountYuan, manualMode, manualInputs } = params;
  if (!account) {
    return { plan: null, error: "" };
  }
  if (!amountYuan.trim()) {
    return { plan: null, error: "" };
  }

  let feeCents: bigint;
  try {
    feeCents = parseBankFeeAmountYuanToCents(amountYuan, "银行扣费金额");
  } catch (error) {
    return {
      plan: null,
      error: error instanceof Error ? error.message : "请填写规范的银行扣费金额（元）"
    };
  }

  let manualAllocations: BankFeeAllocationAdjustmentInput[] | undefined;
  if (manualMode) {
    const entries: BankFeeAllocationAdjustmentInput[] = [];
    for (const [sourceBatchId, rawVal] of Object.entries(manualInputs)) {
      const trimmed = typeof rawVal === "string" ? rawVal.trim() : "";
      if (!trimmed || trimmed === "0" || trimmed === "0.0" || trimmed === "0.00") {
        continue;
      }
      entries.push({ sourceBatchId, amountYuan: trimmed });
    }
    manualAllocations = entries;
  }

  try {
    const plan = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents,
      accountKind: "company",
      availableBalanceYuan: account.availableBalanceYuan,
      sources: account.sources.map((source) => ({
        id: source.id,
        lineNo: source.lineNo,
        amountYuan: source.availableYuan,
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        pendingAllocation: source.pendingAllocation
      })),
      hasAmbiguousTransferHold: account.hasAmbiguousTransferHold,
      ...(manualMode ? { manualAllocations } : {})
    });
    return { plan, error: "" };
  } catch (error) {
    if (error instanceof BankFeeAllocationError) {
      return { plan: null, error: error.message };
    }
    return {
      plan: null,
      error: error instanceof Error ? error.message : "来源批次分摊校验失败"
    };
  }
}

export function buildManualInputsFromPlan(
  allocations: readonly BankFeePlannedSourceAllocation[]
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const item of allocations) {
    const parsed = Number(item.amountYuan);
    next[item.sourceBatchId] = Number.isFinite(parsed) ? parsed.toFixed(2) : item.amountYuan;
  }
  return next;
}

export function eligibleManualBankFeeSources(
  account: BankFeeAccountOption | null
): BankFeeAccountSourceOption[] {
  if (!account) return [];
  return account.sources.filter(
    (source) => !source.pendingAllocation && Number(source.availableYuan) > 0
  );
}
