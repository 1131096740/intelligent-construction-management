import {
  FundSourceAutoAllocationError,
  planFundSourceAllocations,
  planFundSourceAllocationsBatch,
  type BatchFundSourceAllocationItemInput,
  type FundSourceAutoAllocationContext,
  type FundSourceBatchCandidate,
  type FundSourceCrossCompanyPolicy,
  type FundSourceManualAllocationInput,
  type PlanFundSourceAllocationsBatchResult,
  type PlanFundSourceAllocationsResult
} from "@jiangkong/shared-domain";
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

export interface AvailableRegisteredBalanceShape {
  balanceYuan: Prisma.Decimal | null;
  pendingAllocations: Array<{ candidateSourceIds: string[] }>;
  heldTransferAllocations: Array<{ candidateSourceIds: string[] }>;
  sources: Array<{
    id: string;
    lineNo: number;
    amountYuan: Prisma.Decimal;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
  }>;
}

export function mapAutoAllocationErrorToHttpException(error: unknown): never {
  if (error instanceof FundSourceAutoAllocationError) {
    switch (error.code) {
      case "INVALID_INPUT":
      case "MANUAL_ALLOCATION_INVALID":
        throw new BadRequestException(error.message);
      default:
        throw new ConflictException(error.message);
    }
  }
  throw error;
}

export function buildAutoAllocationInputsFromAvailable(
  available: AvailableRegisteredBalanceShape,
  ownedByCompanyIdMap?: ReadonlyMap<string, string | null>
): {
  availableBalanceYuan: string | null;
  sources: FundSourceBatchCandidate[];
  pendingAllocationSourceIds: string[];
  hasAmbiguousTransferHold: boolean;
} {
  const pendingIds = new Set<string>();
  for (const pending of available.pendingAllocations) {
    for (const id of pending.candidateSourceIds) {
      pendingIds.add(id);
    }
  }
  let hasAmbiguousTransferHold = false;
  for (const hold of available.heldTransferAllocations) {
    if (hold.candidateSourceIds.length !== 1) {
      hasAmbiguousTransferHold = true;
      for (const id of hold.candidateSourceIds) {
        pendingIds.add(id);
      }
    }
  }

  const sources: FundSourceBatchCandidate[] = available.sources.map((source) => ({
    id: source.id,
    lineNo: source.lineNo,
    amountYuan: source.amountYuan.toFixed(4),
    sourceStatus: source.sourceStatus,
    sourceName: source.sourceName,
    projectStatus: source.projectStatus,
    projectId: source.projectId,
    pendingAllocation: pendingIds.has(source.id),
    ownedByCompanyId: ownedByCompanyIdMap?.get(source.id) ?? null
  }));

  return {
    availableBalanceYuan:
      available.balanceYuan === null ? null : available.balanceYuan.toFixed(4),
    sources,
    pendingAllocationSourceIds: [...pendingIds],
    hasAmbiguousTransferHold
  };
}

export function planAccountSourceAllocations(params: {
  available: AvailableRegisteredBalanceShape;
  amountCents?: string | bigint;
  amountYuan?: string;
  context: FundSourceAutoAllocationContext;
  ownedByCompanyIdMap?: ReadonlyMap<string, string | null>;
  manualAllocations?: readonly FundSourceManualAllocationInput[] | null;
}): PlanFundSourceAllocationsResult {
  const mapped = buildAutoAllocationInputsFromAvailable(
    params.available,
    params.ownedByCompanyIdMap
  );
  try {
    return planFundSourceAllocations({
      amountCents: params.amountCents,
      amountYuan: params.amountYuan,
      availableBalanceYuan: mapped.availableBalanceYuan,
      sources: mapped.sources,
      pendingAllocationSourceIds: mapped.pendingAllocationSourceIds,
      hasAmbiguousTransferHold: mapped.hasAmbiguousTransferHold,
      context: params.context,
      manualAllocations: params.manualAllocations
    });
  } catch (error) {
    mapAutoAllocationErrorToHttpException(error);
  }
}

export function planAccountSourceAllocationsBatch(params: {
  available: AvailableRegisteredBalanceShape;
  accountKind: "public_cash" | "company";
  payerCompanyId?: string | null;
  crossCompanyPolicy?: FundSourceCrossCompanyPolicy;
  ownedByCompanyIdMap?: ReadonlyMap<string, string | null>;
  items: readonly BatchFundSourceAllocationItemInput[];
}): PlanFundSourceAllocationsBatchResult {
  const mapped = buildAutoAllocationInputsFromAvailable(
    params.available,
    params.ownedByCompanyIdMap
  );
  try {
    return planFundSourceAllocationsBatch({
      accountKind: params.accountKind,
      payerCompanyId: params.payerCompanyId,
      crossCompanyPolicy: params.crossCompanyPolicy,
      availableBalanceYuan: mapped.availableBalanceYuan,
      sources: mapped.sources,
      pendingAllocationSourceIds: mapped.pendingAllocationSourceIds,
      hasAmbiguousTransferHold: mapped.hasAmbiguousTransferHold,
      items: params.items
    });
  } catch (error) {
    mapAutoAllocationErrorToHttpException(error);
  }
}
