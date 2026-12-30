import { Prisma } from "@prisma/client";
import {
  isDirectPaymentContract,
  type DirectPaymentUnconfirmedCostReminderReadModel,
  type ProjectDirectPaymentUnconfirmedCostItemReadModel,
  type ProjectDirectPaymentUnconfirmedCostSummaryReadModel
} from "@jiangkong/shared-domain";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsYuan,
  moneyCentsToApi
} from "../money/decimal-money";

export interface DirectPaymentCostReminderContractLike {
  voidedAt?: Date | null;
  contractTypeKey?: string | null;
}

export interface DirectPaymentCostReminderVersionLike {
  status: string;
  signingSubjectType?: string | null;
  settlementMode?: string | null;
  draftData?: Prisma.JsonValue | null;
}

export function isDirectPaymentCostReminderCandidate(
  contract: DirectPaymentCostReminderContractLike,
  version: DirectPaymentCostReminderVersionLike
): boolean {
  if (contract.voidedAt != null) return false;
  if (version.status !== "effective") return false;
  if (version.signingSubjectType === "upward") return false;
  if (isHistoricalUpwardDraft(version.draftData ?? null)) return false;
  return isDirectPaymentContract(contract.contractTypeKey, version.settlementMode);
}

export function sumConfirmedWorkCompletionCents(
  completions: ReadonlyArray<{
    amountYuan: Prisma.Decimal | string | number | null | undefined;
  }>
): bigint {
  let totalYuan = new Prisma.Decimal(0);
  for (const row of completions) {
    if (row.amountYuan === null || row.amountYuan === undefined) continue;
    const dec =
      row.amountYuan instanceof Prisma.Decimal
        ? row.amountYuan
        : new Prisma.Decimal(row.amountYuan);
    if (!dec.isFinite() || dec.lte(0)) continue;
    totalYuan = totalYuan.plus(dec);
  }
  if (totalYuan.lte(0)) return 0n;
  return BigInt(
    totalYuan
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toFixed(0)
  );
}

/**
 * Computes net post-takeover effective paid cents for a contract:
 * - For each PaymentRequest, if PaymentExecution rows exist, sums
 *   `max(0, execution.amountCents + confirmedCorrectionDelta - refundCents)`
 *   (exact parity with `ContractReadService.settlementPayment`).
 * - Falls back to `request.paidAmountCents` only when no PaymentExecution rows
 *   exist for that request.
 * - Adds converted TemporaryContractAdvance rows (if any).
 * - Strictly EXCLUDES pre-takeover `ContractTakeover.historicalPaidCents`
 *   (already recognized via `generic_historical_cost`).
 */
export function computePostTakeoverNetPaidCents(input: {
  paymentRequests: ReadonlyArray<{
    id?: string;
    paidAmountCents: bigint | number | string;
  }>;
  paymentExecutions: ReadonlyArray<{
    id?: string;
    paymentRequestId: string;
    amountCents: bigint | number | string;
  }>;
  paymentExecutionRefunds?: ReadonlyArray<{
    paymentExecutionId: string | null;
    amountCents: bigint | number | string;
  }>;
  paymentExecutionCorrections?: ReadonlyArray<{
    paymentExecutionId: string;
    amountDeltaCents: bigint | number | string;
  }>;
  convertedTempAdvances?: ReadonlyArray<{
    amountCents: bigint | number | string;
  }>;
}): bigint {
  const refundByExecutionId = new Map<string, bigint>();
  for (const refund of input.paymentExecutionRefunds ?? []) {
    if (!refund.paymentExecutionId) continue;
    refundByExecutionId.set(
      refund.paymentExecutionId,
      (refundByExecutionId.get(refund.paymentExecutionId) ?? 0n) +
        dbMoneyToBigInt(refund.amountCents, "付款退款金额")
    );
  }

  const correctionDeltaByExecutionId = new Map<string, bigint>();
  for (const correction of input.paymentExecutionCorrections ?? []) {
    correctionDeltaByExecutionId.set(
      correction.paymentExecutionId,
      (correctionDeltaByExecutionId.get(correction.paymentExecutionId) ?? 0n) +
        dbMoneyToBigInt(correction.amountDeltaCents, "付款更正差额")
    );
  }

  const paidByPaymentRequestId = new Map<string, bigint>();
  for (const execution of input.paymentExecutions) {
    const rawCents = dbMoneyToBigInt(execution.amountCents, "付款执行金额");
    const correctionDelta = execution.id
      ? (correctionDeltaByExecutionId.get(execution.id) ?? 0n)
      : 0n;
    const refundCents = execution.id
      ? (refundByExecutionId.get(execution.id) ?? 0n)
      : 0n;
    const netExecCents = rawCents + correctionDelta - refundCents;
    const effectiveExecCents = netExecCents > 0n ? netExecCents : 0n;
    paidByPaymentRequestId.set(
      execution.paymentRequestId,
      (paidByPaymentRequestId.get(execution.paymentRequestId) ?? 0n) +
        effectiveExecCents
    );
  }

  let totalPaidCents = 0n;
  for (const request of input.paymentRequests) {
    if (request.id && paidByPaymentRequestId.has(request.id)) {
      totalPaidCents += paidByPaymentRequestId.get(request.id) ?? 0n;
    } else {
      const fallbackPaid = dbMoneyToBigInt(
        request.paidAmountCents ?? 0n,
        "付款实付金额"
      );
      if (fallbackPaid > 0n) {
        totalPaidCents += fallbackPaid;
      }
    }
  }

  for (const converted of input.convertedTempAdvances ?? []) {
    const convertedCents = dbMoneyToBigInt(
      converted.amountCents,
      "待补合同暂付转挂金额"
    );
    if (convertedCents > 0n) {
      totalPaidCents += convertedCents;
    }
  }

  return totalPaidCents;
}

export function buildDirectPaymentUnconfirmedCostReminder(input: {
  source?: string | null;
  postTakeoverPaidCents: bigint;
  confirmedWorkCompletionCents: bigint;
  canRegisterWorkCompletion: boolean;
}): DirectPaymentUnconfirmedCostReminderReadModel | null {
  if (input.postTakeoverPaidCents <= input.confirmedWorkCompletionCents) {
    return null;
  }
  const unconfirmedPaidCents =
    input.postTakeoverPaidCents - input.confirmedWorkCompletionCents;
  const paidPrefix =
    input.source === "historical_takeover" ? "接管后已实付" : "已实付";
  const message = `${paidPrefix} ${formatMoneyCentsAsYuan(input.postTakeoverPaidCents)}，已确认履约成本 ${formatMoneyCentsAsYuan(input.confirmedWorkCompletionCents)}，尚有 ${formatMoneyCentsAsYuan(unconfirmedPaidCents)} 未确认项目成本；直接付款合同实付不会自动入成本，请及时登记并完成三岗履约确认。`;
  return {
    paidCents: moneyCentsToApi(input.postTakeoverPaidCents),
    confirmedWorkCompletionCents: moneyCentsToApi(
      input.confirmedWorkCompletionCents
    ),
    unconfirmedPaidCents: moneyCentsToApi(unconfirmedPaidCents),
    canRegisterWorkCompletion: input.canRegisterWorkCompletion,
    message
  };
}

export interface ProjectDirectPaymentCostEntryInput {
  contractId: string;
  contractVersionId: string;
  contractCode: string;
  contractName: string;
  counterpartyName: string;
  postTakeoverPaidCents: bigint;
  confirmedWorkCompletionCents: bigint;
}

export function buildProjectDirectPaymentUnconfirmedCostSummary(
  entries: ReadonlyArray<ProjectDirectPaymentCostEntryInput>
): ProjectDirectPaymentUnconfirmedCostSummaryReadModel {
  const unconfirmedRows: Array<{
    unconfirmedCents: bigint;
    item: ProjectDirectPaymentUnconfirmedCostItemReadModel;
  }> = [];
  let totalUnconfirmedPaidCents = 0n;

  for (const entry of entries) {
    if (entry.postTakeoverPaidCents <= entry.confirmedWorkCompletionCents) {
      continue;
    }
    const unconfirmedCents =
      entry.postTakeoverPaidCents - entry.confirmedWorkCompletionCents;
    totalUnconfirmedPaidCents += unconfirmedCents;
    unconfirmedRows.push({
      unconfirmedCents,
      item: {
        contractId: entry.contractId,
        contractVersionId: entry.contractVersionId,
        contractCode: entry.contractCode,
        contractName: entry.contractName,
        counterpartyName: entry.counterpartyName,
        paidCents: moneyCentsToApi(entry.postTakeoverPaidCents),
        confirmedWorkCompletionCents: moneyCentsToApi(
          entry.confirmedWorkCompletionCents
        ),
        unconfirmedPaidCents: moneyCentsToApi(unconfirmedCents),
        detailPath: `/合同管理/${encodeURIComponent(entry.contractId)}`
      }
    });
  }

  unconfirmedRows.sort((left, right) => {
    if (left.unconfirmedCents !== right.unconfirmedCents) {
      return left.unconfirmedCents > right.unconfirmedCents ? -1 : 1;
    }
    const codeCompare = left.item.contractCode.localeCompare(
      right.item.contractCode,
      "zh-CN"
    );
    if (codeCompare !== 0) return codeCompare;
    return left.item.contractId.localeCompare(right.item.contractId);
  });

  return {
    count: unconfirmedRows.length,
    totalUnconfirmedPaidCents: moneyCentsToApi(totalUnconfirmedPaidCents),
    items: unconfirmedRows.map((row) => row.item)
  };
}
