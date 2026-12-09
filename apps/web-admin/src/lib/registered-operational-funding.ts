import type { FundAccount, FundAvailableSource } from "../api/fund-account.api";

function hasPositiveAmount(amountYuan: string | null): boolean {
  if (!amountYuan) return false;
  const normalized = amountYuan.trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(normalized)) return false;
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole + fraction.padEnd(4, "0")) > 0n;
}

export function eligibleOperationalFundingSources(
  account: FundAccount,
  context: {
    projectId: string | null | undefined;
    originalDebtorCompanyId: string | null | undefined;
  }
): FundAvailableSource[] {
  return account.sources.filter(source => {
    if (!source.id || source.pendingAllocation === true || !hasPositiveAmount(source.amountYuan)) {
      return false;
    }
    const sameProject = Boolean(
      context.projectId &&
      source.projectStatus === "project" &&
      source.projectId === context.projectId
    );
    if (account.kind === "public_cash") {
      if (!context.projectId) {
        return source.projectStatus === "pending" || source.projectStatus === "company_daily";
      }
      return sameProject || source.projectStatus === "pending" || source.projectStatus === "company_daily";
    }
    const ownBasicPoolEligible = Boolean(
      account.companyEntityId &&
      (!context.originalDebtorCompanyId || account.companyEntityId === context.originalDebtorCompanyId)
    );
    if (!context.projectId) {
      if (source.projectStatus === "project") return false;
      if (ownBasicPoolEligible && (source.projectStatus === "pending" || source.projectStatus === "company_daily")) {
        return true;
      }
      return source.sourceStatus === "known" && !ownBasicPoolEligible && source.isCompanyOwnedUnadvanced === true;
    }
    if (ownBasicPoolEligible && (sameProject || source.projectStatus === "pending" || source.projectStatus === "company_daily")) {
      return true;
    }
    return source.sourceStatus === "known" && (sameProject ||
      (!ownBasicPoolEligible && source.isCompanyOwnedUnadvanced === true));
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
