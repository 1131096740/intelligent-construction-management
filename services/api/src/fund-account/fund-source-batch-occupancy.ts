import type { Prisma } from "@prisma/client";
import type { availableRegisteredBalance } from "../payment/registered-payment-funding";

export type LineageBatchEdge = {
  id: string;
  previousSourceBatchId: string | null;
};

export type ConfirmedRegistrationSnapshot = {
  id: string;
  version: number;
  balanceYuan: Prisma.Decimal | null;
  sources: Array<{
    id: string;
    lineNo: number;
    amountYuan: Prisma.Decimal;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
  }>;
};

export type AvailableBalanceSnapshot = Awaited<
  ReturnType<typeof availableRegisteredBalance>
>;

export type PostOpeningReversalEvaluation =
  | {
      reversible: true;
      blockedReason: null;
      targetBatchId: string;
    }
  | {
      reversible: false;
      blockedReason: string;
      targetBatchId: null;
    };

export const POST_OPENING_CORRECTION_BLOCKED_MESSAGE =
  "该笔到账之后账户已完成新的余额核对更正，为避免与最新核对余额冲突，禁止直接冲销扣余额，请通过余额核对更正处理";

export async function hasSubsequentConfirmedCorrection(
  tx: Prisma.TransactionClient,
  accountId: string,
  originRegistrationVersion: number
): Promise<boolean> {
  const found = await tx.fundAccountBalanceRegistration.findFirst({
    where: {
      accountId,
      status: "confirmed",
      kind: "correction",
      version: { gt: originRegistrationVersion }
    },
    select: { id: true }
  });
  return Boolean(found);
}

export function findDescendantSourceBatchIds(
  sourceBatchId: string,
  currentSourceIds: readonly string[],
  lineageBatches: readonly LineageBatchEdge[]
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const batch of lineageBatches) {
    if (!batch.previousSourceBatchId) continue;
    const list = childrenByParent.get(batch.previousSourceBatchId);
    if (list) list.push(batch.id);
    else childrenByParent.set(batch.previousSourceBatchId, [batch.id]);
  }
  const reached = new Set<string>([sourceBatchId]);
  const queue: string[] = [sourceBatchId];
  for (let head = 0; head < queue.length; head += 1) {
    const children = childrenByParent.get(queue[head]!);
    if (!children) continue;
    for (const childId of children) {
      if (!reached.has(childId)) {
        reached.add(childId);
        queue.push(childId);
      }
    }
  }
  return currentSourceIds.filter((id) => reached.has(id));
}

export function evaluatePostOpeningReceiptReversal(params: {
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  available: AvailableBalanceSnapshot | null;
  pendingReview: boolean;
  lineageBatches: readonly LineageBatchEdge[];
  originRegistrationVersion: number | null;
  maxConfirmedCorrectionVersion: number | null;
  sourceBatchId: string | null;
  expectedDebitYuan: Prisma.Decimal;
  receiptLabel: string;
}): PostOpeningReversalEvaluation {
  const {
    currentConfirmed,
    available,
    pendingReview,
    lineageBatches,
    originRegistrationVersion,
    maxConfirmedCorrectionVersion,
    sourceBatchId,
    expectedDebitYuan,
    receiptLabel
  } = params;

  if (
    pendingReview ||
    !currentConfirmed ||
    currentConfirmed.balanceYuan === null ||
    !available ||
    available.balanceYuan === null
  ) {
    return {
      reversible: false,
      blockedReason: "资金账户存在待复核余额更正或余额未核对，暂不可冲销",
      targetBatchId: null
    };
  }

  if (
    originRegistrationVersion !== null &&
    maxConfirmedCorrectionVersion !== null &&
    maxConfirmedCorrectionVersion > originRegistrationVersion
  ) {
    return {
      reversible: false,
      blockedReason: POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
      targetBatchId: null
    };
  }

  if (!sourceBatchId) {
    return {
      reversible: false,
      blockedReason: `该笔${receiptLabel}缺少来源批次，无法自动冲销`,
      targetBatchId: null
    };
  }

  const descendants = findDescendantSourceBatchIds(
    sourceBatchId,
    currentConfirmed.sources.map((source) => source.id),
    lineageBatches
  );
  if (descendants.length !== 1) {
    return {
      reversible: false,
      blockedReason: `该笔${receiptLabel}来源批次已拆分或已核对调整，无法自动整笔冲销`,
      targetBatchId: null
    };
  }

  const targetBatchId = descendants[0];
  const currentSource = currentConfirmed.sources.find(
    (source) => source.id === targetBatchId
  );
  const availableTarget = available.sources.find(
    (source) => source.id === targetBatchId
  );
  const hasAmbiguousPending = available.pendingAllocations.some((allocation) =>
    allocation.candidateSourceIds.includes(targetBatchId)
  );
  const hasAmbiguousHold = available.heldTransferAllocations.some(
    (hold) =>
      hold.candidateSourceIds.includes(targetBatchId) &&
      hold.candidateSourceIds.length !== 1
  );

  if (
    !currentSource ||
    !availableTarget ||
    hasAmbiguousPending ||
    hasAmbiguousHold ||
    currentSource.amountYuan.lt(expectedDebitYuan) ||
    availableTarget.amountYuan.lt(expectedDebitYuan) ||
    available.balanceYuan.lt(expectedDebitYuan)
  ) {
    return {
      reversible: false,
      blockedReason: `该笔${receiptLabel}资金已有部分被实际付款或转款占用，当前剩余可用余额不足，不能直接整笔冲销`,
      targetBatchId: null
    };
  }

  return {
    reversible: true,
    blockedReason: null,
    targetBatchId
  };
}
