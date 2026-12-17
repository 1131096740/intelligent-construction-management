import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import type { FundAccount, FundAvailableSource } from "../../api/fund-account.api";
import type { OperationalPaymentOpeningTreatment } from "../../lib/operational-payment-opening";
import { eligibleOperationalFundingSources } from "../../lib/registered-operational-funding";

export interface BatchAllocationClaimInput {
  id: string;
  code: string;
  projectId: string | null;
  originalDebtorCompanyId?: string | null;
  remainingPayableCents: string;
  cashCostAllocationOptions?: Array<{
    costImpactId: string;
    lineNumber?: string;
    description: string | null;
    availableAmountCents: string;
  }>;
}

export type BatchSourceAllocationMap = Record<string, Record<string, string>>;
export type BatchCostAllocationMap = Record<string, Record<string, string>>;

export interface AutoBatchAllocationResult {
  sourceAllocationsByClaim: BatchSourceAllocationMap;
  costAllocationsByClaim: BatchCostAllocationMap;
  eligibleSourcesByClaim: Record<string, FundAvailableSource[]>;
  isSimpleAutoBalanced: boolean;
  claimDeficits: Record<string, string>;
  totalDeficitCents: string;
  remainingPoolBySourceId: Record<string, string>;
}

export interface BatchSourcePoolUsage {
  poolCents: string;
  totalUsedCents: string;
  remainingCents: string;
  overAllocated: boolean;
}

export interface BatchAllocationValidationResult {
  valid: boolean;
  errors: string[];
  claimErrors: Record<string, string | null>;
  sourcePoolUsage: Record<string, BatchSourcePoolUsage>;
  claimAllocatedCents: Record<string, string>;
  claimRemainingDeficitCents: Record<string, string>;
}

export interface BatchPaymentItemPayload {
  expenseClaimId: string;
  amountCents: string;
  expectedRemainingCents: string;
  sourceAllocations: Array<{ sourceBatchId: string; amountCents: string }>;
  costAllocations?: Array<{ costImpactId: string; amountCents: string }>;
}

export function yuanDecimalToCents(amountYuan: string | null | undefined): bigint {
  if (!amountYuan) return 0n;
  const normalized = normalizeBusinessAmount(amountYuan);
  if (!normalized) return 0n;
  const units4 = BigInt(normalized.replace(".", ""));
  return units4 > 0n ? units4 / 100n : 0n;
}

export function safeParseCents(value: string | null | undefined): bigint {
  if (typeof value !== "string") return 0n;
  const trimmed = value.trim();
  if (!/^\d+$/u.test(trimmed)) return 0n;
  return BigInt(trimmed);
}

function sourcePriorityRank(source: FundAvailableSource): number {
  if (source.projectStatus === "project") return 0;
  if (source.projectStatus === "company_daily") return 1;
  return 2;
}

export function eligibleBatchClaimFundingSources(
  account: FundAccount | null | undefined,
  claim: Pick<BatchAllocationClaimInput, "projectId" | "originalDebtorCompanyId">
): FundAvailableSource[] {
  if (!account) return [];
  const eligible = eligibleOperationalFundingSources(account, {
    projectId: claim.projectId,
    originalDebtorCompanyId: claim.originalDebtorCompanyId
  });
  return [...eligible].sort((left, right) => {
    const rankDiff = sourcePriorityRank(left) - sourcePriorityRank(right);
    if (rankDiff !== 0) return rankDiff;
    return 0;
  });
}

export function computeAutoBatchAllocations(input: {
  claims: readonly BatchAllocationClaimInput[];
  account: FundAccount | null | undefined;
  openingTreatment: OperationalPaymentOpeningTreatment;
}): AutoBatchAllocationResult {
  const sourceAllocationsByClaim: BatchSourceAllocationMap = {};
  const costAllocationsByClaim: BatchCostAllocationMap = {};
  const eligibleSourcesByClaim: Record<string, FundAvailableSource[]> = {};
  const claimDeficits: Record<string, string> = {};
  const remainingPool = new Map<string, bigint>();

  for (const source of input.account?.sources ?? []) {
    if (!source.id) continue;
    remainingPool.set(source.id, yuanDecimalToCents(source.amountYuan));
  }

  for (const claim of input.claims) {
    sourceAllocationsByClaim[claim.id] = {};
    costAllocationsByClaim[claim.id] = {};
    eligibleSourcesByClaim[claim.id] = eligibleBatchClaimFundingSources(input.account, claim);
    claimDeficits[claim.id] = "0";
  }

  if (!input.account || input.openingTreatment === "included_in_opening") {
    const remainingPoolBySourceId: Record<string, string> = {};
    for (const [sourceId, cents] of remainingPool.entries()) {
      remainingPoolBySourceId[sourceId] = cents.toString();
    }
    return {
      sourceAllocationsByClaim,
      costAllocationsByClaim,
      eligibleSourcesByClaim,
      isSimpleAutoBalanced: true,
      claimDeficits,
      totalDeficitCents: "0",
      remainingPoolBySourceId
    };
  }

  const remainingNeedByClaim = new Map<string, bigint>();
  for (const claim of input.claims) {
    remainingNeedByClaim.set(claim.id, safeParseCents(claim.remainingPayableCents));
  }

  // Pass 1: Allocate same-project exclusive sources first so project claims never consume shared pools unnecessarily.
  for (const claim of input.claims) {
    if (claim.projectId === null) continue;
    let need = remainingNeedByClaim.get(claim.id) ?? 0n;
    if (need <= 0n) continue;
    const projectSources = (eligibleSourcesByClaim[claim.id] ?? []).filter(
      (source) =>
        source.projectStatus === "project" &&
        source.projectId === claim.projectId &&
        Boolean(source.id)
    );
    for (const source of projectSources) {
      if (need <= 0n) break;
      const sourceId = source.id!;
      const pool = remainingPool.get(sourceId) ?? 0n;
      if (pool <= 0n) continue;
      const take = need < pool ? need : pool;
      if (take > 0n) {
        const existing = safeParseCents(sourceAllocationsByClaim[claim.id]![sourceId]);
        sourceAllocationsByClaim[claim.id]![sourceId] = (existing + take).toString();
        remainingPool.set(sourceId, pool - take);
        need -= take;
      }
    }
    remainingNeedByClaim.set(claim.id, need);
  }

  // Pass 2: Allocate remaining claim deficits across pending -> company_daily -> company-owned pools.
  for (const claim of input.claims) {
    let need = remainingNeedByClaim.get(claim.id) ?? 0n;
    if (need <= 0n) continue;
    const sharedSources = (eligibleSourcesByClaim[claim.id] ?? [])
      .filter((source) => source.projectStatus !== "project" && Boolean(source.id))
      .sort((a, b) => {
        const rank = (s: string) => (s === "pending" ? 0 : s === "company_daily" ? 1 : 2);
        return rank(a.projectStatus) - rank(b.projectStatus);
      });
    for (const source of sharedSources) {
      if (need <= 0n) break;
      const sourceId = source.id!;
      const pool = remainingPool.get(sourceId) ?? 0n;
      if (pool <= 0n) continue;
      const take = need < pool ? need : pool;
      if (take > 0n) {
        const existing = safeParseCents(sourceAllocationsByClaim[claim.id]![sourceId]);
        sourceAllocationsByClaim[claim.id]![sourceId] = (existing + take).toString();
        remainingPool.set(sourceId, pool - take);
        need -= take;
      }
    }
    remainingNeedByClaim.set(claim.id, need);
  }

  // Pass 3 (Phase 2 intra-account cross-project pool): overflow remaining deficits into other project batches
  // (eligibleSourcesByClaim already excludes cross-project sources for cross-company proxy claims).
  for (const claim of input.claims) {
    let need = remainingNeedByClaim.get(claim.id) ?? 0n;
    if (need <= 0n) continue;
    const overflowProjectSources = (eligibleSourcesByClaim[claim.id] ?? []).filter(
      (source) =>
        source.projectStatus === "project" &&
        source.projectId !== claim.projectId &&
        Boolean(source.id)
    );
    for (const source of overflowProjectSources) {
      if (need <= 0n) break;
      const sourceId = source.id!;
      const pool = remainingPool.get(sourceId) ?? 0n;
      if (pool <= 0n) continue;
      const take = need < pool ? need : pool;
      if (take > 0n) {
        const existing = safeParseCents(sourceAllocationsByClaim[claim.id]![sourceId]);
        sourceAllocationsByClaim[claim.id]![sourceId] = (existing + take).toString();
        remainingPool.set(sourceId, pool - take);
        need -= take;
      }
    }
    remainingNeedByClaim.set(claim.id, need);
  }

  // Public cash costAllocations: project claims ONLY (strictly omit for company_daily projectId === null).
  if (input.account.kind === "public_cash") {
    for (const claim of input.claims) {
      if (claim.projectId === null || !claim.cashCostAllocationOptions?.length) continue;
      let budget = safeParseCents(claim.remainingPayableCents);
      for (const option of claim.cashCostAllocationOptions) {
        if (budget <= 0n) break;
        const avail = safeParseCents(option.availableAmountCents);
        if (avail <= 0n) continue;
        const take = budget < avail ? budget : avail;
        if (take > 0n) {
          costAllocationsByClaim[claim.id]![option.costImpactId] = take.toString();
          budget -= take;
        }
      }
    }
  }

  let totalDeficit = 0n;
  let allSingleSourceBalanced = input.claims.length > 0;
  for (const claim of input.claims) {
    const deficit = remainingNeedByClaim.get(claim.id) ?? 0n;
    claimDeficits[claim.id] = deficit.toString();
    totalDeficit += deficit;
    const usedCount = Object.values(sourceAllocationsByClaim[claim.id] ?? {}).filter(
      (cents) => safeParseCents(cents) > 0n
    ).length;
    if (deficit > 0n || usedCount !== 1) {
      allSingleSourceBalanced = false;
    }
  }

  const remainingPoolBySourceId: Record<string, string> = {};
  for (const [sourceId, cents] of remainingPool.entries()) {
    remainingPoolBySourceId[sourceId] = cents.toString();
  }

  return {
    sourceAllocationsByClaim,
    costAllocationsByClaim,
    eligibleSourcesByClaim,
    isSimpleAutoBalanced: allSingleSourceBalanced,
    claimDeficits,
    totalDeficitCents: totalDeficit.toString(),
    remainingPoolBySourceId
  };
}

export function fillClaimRemainingFromSource(input: {
  claimTargetCents: bigint;
  currentClaimAllocations: Record<string, string> | undefined;
  sourceId: string;
  totalSourcePoolCents: bigint;
  otherClaimsUsedCents: bigint;
}): string {
  let otherSourcesInClaim = 0n;
  for (const [id, raw] of Object.entries(input.currentClaimAllocations ?? {})) {
    if (id === input.sourceId) continue;
    otherSourcesInClaim += safeParseCents(raw);
  }
  const needForThisSource =
    input.claimTargetCents > otherSourcesInClaim ? input.claimTargetCents - otherSourcesInClaim : 0n;
  const availableInPool =
    input.totalSourcePoolCents > input.otherClaimsUsedCents
      ? input.totalSourcePoolCents - input.otherClaimsUsedCents
      : 0n;
  const filled = needForThisSource < availableInPool ? needForThisSource : availableInPool;
  return filled > 0n ? filled.toString() : "";
}

export function validateBatchAllocations(input: {
  claims: readonly BatchAllocationClaimInput[];
  account: FundAccount | null | undefined;
  openingTreatment: OperationalPaymentOpeningTreatment;
  sourceAllocationsByClaim: BatchSourceAllocationMap;
  costAllocationsByClaim?: BatchCostAllocationMap;
}): BatchAllocationValidationResult {
  const errors: string[] = [];
  const claimErrors: Record<string, string | null> = {};
  const sourcePoolUsage: Record<string, BatchSourcePoolUsage> = {};
  const claimAllocatedCents: Record<string, string> = {};
  const claimRemainingDeficitCents: Record<string, string> = {};

  const poolBySourceId = new Map<string, bigint>();
  const usedBySourceId = new Map<string, bigint>();
  for (const source of input.account?.sources ?? []) {
    if (!source.id) continue;
    poolBySourceId.set(source.id, yuanDecimalToCents(source.amountYuan));
    usedBySourceId.set(source.id, 0n);
  }

  if (input.openingTreatment === "included_in_opening") {
    for (const claim of input.claims) {
      claimErrors[claim.id] = null;
      claimAllocatedCents[claim.id] = "0";
      claimRemainingDeficitCents[claim.id] = "0";
      const hasSource = Object.values(input.sourceAllocationsByClaim[claim.id] ?? {}).some(
        (v) => safeParseCents(v) > 0n
      );
      const hasCost = Object.values(input.costAllocationsByClaim?.[claim.id] ?? {}).some(
        (v) => safeParseCents(v) > 0n
      );
      if (hasSource || hasCost) {
        const msg = `报销单 ${claim.code} 为已含期初余额内历史实付，不可填写资金来源或费用分摊`;
        claimErrors[claim.id] = msg;
        errors.push(msg);
      }
    }
    return {
      valid: errors.length === 0,
      errors,
      claimErrors,
      sourcePoolUsage,
      claimAllocatedCents,
      claimRemainingDeficitCents
    };
  }

  if (!input.account) {
    errors.push("请选择有效的登记资金账户");
    for (const claim of input.claims) {
      claimErrors[claim.id] = "请选择付款账户";
      claimAllocatedCents[claim.id] = "0";
      claimRemainingDeficitCents[claim.id] = claim.remainingPayableCents;
    }
    return {
      valid: false,
      errors,
      claimErrors,
      sourcePoolUsage,
      claimAllocatedCents,
      claimRemainingDeficitCents
    };
  }

  for (const claim of input.claims) {
    claimErrors[claim.id] = null;
    const targetCents = safeParseCents(claim.remainingPayableCents);
    const eligibleSet = new Set(
      eligibleBatchClaimFundingSources(input.account, claim)
        .map((source) => source.id)
        .filter((id): id is string => Boolean(id))
    );

    let claimSum = 0n;
    for (const [sourceId, raw] of Object.entries(input.sourceAllocationsByClaim[claim.id] ?? {})) {
      const cents = safeParseCents(raw);
      if (cents <= 0n) continue;
      if (!eligibleSet.has(sourceId)) {
        const msg = `报销单 ${claim.code} 选择了不适用的资金来源`;
        claimErrors[claim.id] = msg;
        errors.push(msg);
        continue;
      }
      claimSum += cents;
      usedBySourceId.set(sourceId, (usedBySourceId.get(sourceId) ?? 0n) + cents);
    }

    claimAllocatedCents[claim.id] = claimSum.toString();
    const deficit = targetCents > claimSum ? targetCents - claimSum : 0n;
    claimRemainingDeficitCents[claim.id] = deficit.toString();

    if (targetCents <= 0n) {
      const msg = `报销单 ${claim.code} 当前待付余额为零，不能合并实付`;
      claimErrors[claim.id] = msg;
      errors.push(msg);
    } else if (claimSum !== targetCents) {
      const msg = `报销单 ${claim.code} 资金来源分摊合计须等于待付全额`;
      claimErrors[claim.id] = msg;
      errors.push(msg);
    }

    const costMap = input.costAllocationsByClaim?.[claim.id] ?? {};
    const nonZeroCosts = Object.entries(costMap).filter(([, v]) => safeParseCents(v) > 0n);
    if (nonZeroCosts.length > 0) {
      if (input.account.kind !== "public_cash") {
        const msg = `报销单 ${claim.code} 仅公共现金实付可填写原确认费用分摊`;
        claimErrors[claim.id] = claimErrors[claim.id] ?? msg;
        errors.push(msg);
      } else if (claim.projectId === null) {
        const msg = `公司日常报销单 ${claim.code} 不能填写项目原确认费用分摊`;
        claimErrors[claim.id] = claimErrors[claim.id] ?? msg;
        errors.push(msg);
      } else {
        const optionById = new Map(
          (claim.cashCostAllocationOptions ?? []).map((opt) => [opt.costImpactId, opt])
        );
        let costSum = 0n;
        for (const [costImpactId, raw] of nonZeroCosts) {
          const cents = safeParseCents(raw);
          const opt = optionById.get(costImpactId);
          if (!opt) {
            const msg = `报销单 ${claim.code} 包含无效的公共现金费用分摊明细`;
            claimErrors[claim.id] = claimErrors[claim.id] ?? msg;
            errors.push(msg);
            continue;
          }
          if (cents > safeParseCents(opt.availableAmountCents)) {
            const msg = `报销单 ${claim.code} 费用分摊超出原确认费用可分摊余额`;
            claimErrors[claim.id] = claimErrors[claim.id] ?? msg;
            errors.push(msg);
          }
          costSum += cents;
        }
        if (costSum > targetCents) {
          const msg = `报销单 ${claim.code} 费用分摊合计不能超过本单实付金额`;
          claimErrors[claim.id] = claimErrors[claim.id] ?? msg;
          errors.push(msg);
        }
      }
    }
  }

  for (const [sourceId, poolCents] of poolBySourceId.entries()) {
    const totalUsed = usedBySourceId.get(sourceId) ?? 0n;
    const overAllocated = totalUsed > poolCents;
    const remaining = overAllocated ? 0n : poolCents - totalUsed;
    sourcePoolUsage[sourceId] = {
      poolCents: poolCents.toString(),
      totalUsedCents: totalUsed.toString(),
      remainingCents: remaining.toString(),
      overAllocated
    };
    if (overAllocated) {
      const source = input.account.sources.find((s) => s.id === sourceId);
      const label = source?.sourceName || "共享资金来源";
      errors.push(`资金来源「${label}」跨单合计使用金额超过可用余额`);
    }
  }

  return {
    valid: errors.length === 0,
    errors: [...new Set(errors)],
    claimErrors,
    sourcePoolUsage,
    claimAllocatedCents,
    claimRemainingDeficitCents
  };
}

export function buildBatchPaymentItemsPayload(input: {
  claims: readonly BatchAllocationClaimInput[];
  accountKind: FundAccount["kind"] | null | undefined;
  openingTreatment: OperationalPaymentOpeningTreatment;
  sourceAllocationsByClaim: BatchSourceAllocationMap;
  costAllocationsByClaim?: BatchCostAllocationMap;
}): BatchPaymentItemPayload[] {
  return input.claims.map((claim) => {
    if (input.openingTreatment === "included_in_opening") {
      return {
        expenseClaimId: claim.id,
        amountCents: claim.remainingPayableCents,
        expectedRemainingCents: claim.remainingPayableCents,
        sourceAllocations: []
      };
    }

    const sourceAllocations = Object.entries(input.sourceAllocationsByClaim[claim.id] ?? {})
      .filter(([, raw]) => safeParseCents(raw) > 0n)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([sourceBatchId, amountCents]) => ({
        sourceBatchId,
        amountCents: safeParseCents(amountCents).toString()
      }));

    const costAllocations =
      input.accountKind === "public_cash" && claim.projectId !== null
        ? Object.entries(input.costAllocationsByClaim?.[claim.id] ?? {})
            .filter(([, raw]) => safeParseCents(raw) > 0n)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([costImpactId, amountCents]) => ({
              costImpactId,
              amountCents: safeParseCents(amountCents).toString()
            }))
        : [];

    return {
      expenseClaimId: claim.id,
      amountCents: claim.remainingPayableCents,
      expectedRemainingCents: claim.remainingPayableCents,
      sourceAllocations,
      ...(costAllocations.length > 0 ? { costAllocations } : {})
    };
  });
}
