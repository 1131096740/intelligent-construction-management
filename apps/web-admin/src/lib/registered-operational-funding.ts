import {
  isFundSourceBatchEligibleForContext,
  planFundSourceAllocations,
  resolveIsCrossCompanyProxy,
  summarizeFundAccountPool,
  type FundSourceBatchCandidate,
  type FundSourceCrossCompanyPolicy,
  type PlanFundSourceAllocationsResult
} from "@jiangkong/shared-domain";
import type { FundAccount, FundAvailableSource } from "../api/fund-account.api";

function hasPositiveAmount(amountYuan: string | null): boolean {
  if (!amountYuan) return false;
  const normalized = amountYuan.trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(normalized)) return false;
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole + fraction.padEnd(4, "0")) > 0n;
}

function toBatchCandidate(source: FundAvailableSource, index: number): FundSourceBatchCandidate {
  return {
    id: source.id ?? "",
    lineNo: index + 1,
    amountYuan: source.amountYuan,
    sourceStatus: source.sourceStatus,
    sourceName: source.sourceName,
    projectStatus: source.projectStatus,
    projectId: source.projectId,
    pendingAllocation: source.pendingAllocation === true,
    isCompanyOwnedUnadvanced: source.isCompanyOwnedUnadvanced === true
  };
}

export function isCrossCompanyOperationalProxy(
  account: Pick<FundAccount, "kind" | "companyEntityId">,
  originalDebtorCompanyId: string | null | undefined
): boolean {
  return resolveIsCrossCompanyProxy({
    accountKind: account.kind,
    payerCompanyId: account.companyEntityId,
    originalDebtorCompanyId
  });
}

export function eligibleOperationalFundingSources(
  account: FundAccount,
  context: {
    projectId: string | null | undefined;
    originalDebtorCompanyId: string | null | undefined;
    crossCompanyPolicy?: FundSourceCrossCompanyPolicy;
  }
): FundAvailableSource[] {
  const autoContext = {
    accountKind: account.kind,
    payerCompanyId: account.companyEntityId,
    originalDebtorCompanyId: context.originalDebtorCompanyId,
    projectId: context.projectId,
    crossCompanyPolicy: context.crossCompanyPolicy ?? "operational"
  } as const;
  return account.sources.filter((source) => {
    if (!source.id || source.pendingAllocation === true || !hasPositiveAmount(source.amountYuan)) {
      return false;
    }
    return isFundSourceBatchEligibleForContext(
      {
        sourceStatus: source.sourceStatus,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        isCompanyOwnedUnadvanced: source.isCompanyOwnedUnadvanced === true
      },
      autoContext
    );
  });
}

export function summarizeOperationalFundingPool(
  account: FundAccount,
  context: {
    projectId: string | null | undefined;
    originalDebtorCompanyId: string | null | undefined;
    crossCompanyPolicy?: FundSourceCrossCompanyPolicy;
  }
) {
  const candidates = account.sources
    .filter((source) => Boolean(source.id))
    .map((source, index) => toBatchCandidate(source, index));
  return summarizeFundAccountPool({
    sources: candidates,
    context: {
      accountKind: account.kind,
      payerCompanyId: account.companyEntityId,
      originalDebtorCompanyId: context.originalDebtorCompanyId,
      projectId: context.projectId,
      crossCompanyPolicy: context.crossCompanyPolicy ?? "operational"
    }
  });
}

export function planOperationalAutoAllocations(params: {
  account: FundAccount;
  amountCents?: string | bigint;
  amountYuan?: string;
  projectId: string | null | undefined;
  originalDebtorCompanyId: string | null | undefined;
  crossCompanyPolicy?: FundSourceCrossCompanyPolicy;
}): PlanFundSourceAllocationsResult {
  const candidates = params.account.sources
    .filter((source) => Boolean(source.id))
    .map((source, index) => toBatchCandidate(source, index));
  return planFundSourceAllocations({
    amountCents: params.amountCents,
    amountYuan: params.amountYuan,
    availableBalanceYuan: params.account.balanceYuan,
    sources: candidates,
    context: {
      accountKind: params.account.kind,
      payerCompanyId: params.account.companyEntityId,
      originalDebtorCompanyId: params.originalDebtorCompanyId,
      projectId: params.projectId,
      crossCompanyPolicy: params.crossCompanyPolicy ?? "operational"
    }
  });
}

export function operationalFundingSourceLabel(
  source: Pick<FundAvailableSource, "sourceName" | "sourceStatus" | "projectStatus">,
  fallbackKnownLabel = "原登记来源"
): string {
  const base = source.sourceName || (source.sourceStatus === "pending" ? "基本户滚存/待核对余额" : fallbackKnownLabel);
  if (source.projectStatus === "company_daily") return `${base}（公司日常）`;
  if (source.projectStatus === "pending" && source.sourceName) return `${base}（基本户滚存）`;
  return base;
}
