import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { allocatedProxyAmount } from "../contract-ledger/contract-proxy-capacity";
import { loadAffiliateContractPaymentCapacity } from "../payment/affiliate-contract-payment-capacity";
import { readUncappedContractAdvanceLimitCents } from "../payment/contract-advance-capacity";
import { historicalAdvancePaymentBasis } from "../payment/contract-takeover-balance";
import {
  SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND,
  orderConfirmedSignedSettlements,
  settlementAmountYuanToCents
} from "../payment/signed-settlement-payment-capacity";
import { SETTLEMENT_CAPACITY_PAYMENT_STATUSES } from "../payment/settlement-payment-capacity";

export interface PaymentPlanDetailCapacityItem {
  id: string;
  paymentSubjectType: string;
  sourceType: string;
  contractId: string | null;
  contractVersionId: string | null;
  affiliateContractLedgerId: string | null;
  settlementId: string | null;
  signedSettlementId: string | null;
  affiliateSettlementFactId: string | null;
  paymentRequestId: string | null;
}

function decimalYuanToCents(value: Prisma.Decimal | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  return BigInt(
    value
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toFixed(0)
  );
}

function requestOccupiedCents(row: {
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
  remainingVoidedAt?: Date | string | null;
}): bigint {
  if (
    !SETTLEMENT_CAPACITY_PAYMENT_STATUSES.includes(
      row.status as (typeof SETTLEMENT_CAPACITY_PAYMENT_STATUSES)[number]
    )
  ) {
    return 0n;
  }
  if (
    row.remainingVoidedAt != null ||
    (row.remainingWithdrawnCents != null && row.remainingWithdrawnCents > 0n)
  ) {
    return 0n;
  }
  const target = row.approvedAmountCents ?? row.requestedAmountCents;
  const withdrawn = row.remainingWithdrawnCents ?? 0n;
  const rem = target - row.paidAmountCents - withdrawn;
  return rem > 0n ? rem : 0n;
}

function clampNonNegative(value: bigint): bigint {
  return value > 0n ? value : 0n;
}

/**
 * 批量计算项目资金计划详情每一行的实时可付参考（maxPayableCents），
 * 口径与候选合同服务严格一致，且排除本计划自身尚未实付的在途子付款单占额，
 * 避免审批中或刚终审通过时因自我占额误报超限。
 */
export async function computePaymentPlanDetailMaxPayableMap(
  prisma: PrismaService,
  plan: {
    id: string;
    projectId: string;
    items: readonly PaymentPlanDetailCapacityItem[];
  },
  ineligibleItemIds: ReadonlySet<string>
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  for (const item of plan.items) {
    if (ineligibleItemIds.has(item.id)) {
      result.set(item.id, "0");
    }
  }

  const eligibleItems = plan.items.filter((item) => !ineligibleItemIds.has(item.id));
  if (eligibleItems.length === 0) {
    return result;
  }

  const contractIds = [
    ...new Set(
      eligibleItems
        .map((item) => item.contractId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  ];

  const affiliateLedgerIds = [
    ...new Set(
      eligibleItems
        .filter((item) => !item.contractId && Boolean(item.affiliateContractLedgerId))
        .map((item) => item.affiliateContractLedgerId!)
    )
  ];

  if (
    contractIds.length > 0 &&
    typeof prisma.contractVersion?.findMany === "function"
  ) {
    const contractLegacyProxyClient = (prisma as unknown as {
      projectProxyPayment?: {
        findMany?: (args: {
          where: { contractId: { in: string[] }; voidedAt: null };
          select: { contractId: true; settlementId: true; amountCents: true };
        }) => Promise<
          Array<{ contractId: string | null; settlementId: string | null; amountCents: bigint }>
        >;
      };
    }).projectProxyPayment;
    const tempAdvanceConversionClient = (prisma as unknown as {
      temporaryContractAdvanceContractConversion?: {
        findMany?: (args: {
          where: { contractId: { in: string[] } };
          select: { contractId: true; amountCents: true };
        }) => Promise<Array<{ contractId: string; amountCents: bigint }>>;
      };
    }).temporaryContractAdvanceContractConversion;

    const [
      effectiveVersions,
      signedSettlements,
      effectiveSettlements,
      paymentRequests,
      signedChanges,
      takeovers,
      contractLegacyProxyRows,
      convertedTempAdvanceRows
    ] = await Promise.all([
      prisma.contractVersion.findMany({
        where: {
          contractId: { in: contractIds },
          status: "effective"
        },
        orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
        select: {
          id: true,
          contractId: true,
          versionNo: true,
          signingSubjectType: true,
          amountCents: true,
          amountYuan: true,
          amountLimitType: true,
          draftData: true
        }
      }),
      typeof prisma.signedContractSettlement?.findMany === "function"
        ? prisma.signedContractSettlement.findMany({
            where: {
              projectId: plan.projectId,
              contractKind: SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND,
              contractId: { in: contractIds },
              state: "confirmed"
            },
            select: {
              id: true,
              contractId: true,
              number: true,
              amountYuan: true,
              retentionWithheldYuan: true,
              retentionReleasedYuan: true,
              payableAmountYuan: true,
              confirmationNo: true,
              reviewedAt: true
            }
          })
        : Promise.resolve([]),
      typeof prisma.settlement?.findMany === "function"
        ? prisma.settlement.findMany({
            where: {
              projectId: plan.projectId,
              contractId: { in: contractIds },
              status: { in: ["effective", "partially_paid", "paid"] }
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              code: true,
              contractId: true,
              status: true,
              amountCents: true,
              payableAmountCents: true,
              paidAmountCents: true,
              sourceType: true,
              sourceTakeoverId: true,
              updatedAt: true
            }
          })
        : Promise.resolve([]),
      typeof prisma.paymentRequest?.findMany === "function"
        ? prisma.paymentRequest.findMany({
            where: {
              projectId: plan.projectId,
              contractId: { in: contractIds },
              paymentSubjectType: { in: ["our_company", "affiliate"] },
              status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
            },
            select: {
              id: true,
              paymentPlanId: true,
              contractId: true,
              settlementId: true,
              paymentSubjectType: true,
              status: true,
              sourceType: true,
              requestedAmountCents: true,
              approvedAmountCents: true,
              paidAmountCents: true,
              remainingWithdrawnCents: true,
              remainingVoidedAt: true
            }
          })
        : Promise.resolve([]),
      typeof prisma.contractSignedChange?.findMany === "function"
        ? prisma.contractSignedChange.findMany({
            where: {
              contractId: { in: contractIds },
              status: "approved"
            },
            orderBy: [{ contractId: "asc" }, { sequenceNo: "asc" }],
            select: {
              contractId: true,
              sequenceNo: true,
              effectiveAmountYuan: true,
              amountDeltaYuan: true
            }
          })
        : Promise.resolve([]),
      typeof prisma.contractTakeover?.findMany === "function"
        ? prisma.contractTakeover.findMany({
            where: {
              contractId: { in: contractIds }
            },
            select: {
              contractId: true,
              contractVersionId: true,
              takeoverStatus: true,
              takeoverLevel: true,
              historicalBalanceConfirmedAt: true,
              historicalSettledCents: true,
              historicalApprovalPendingPaymentCents: true,
              historicalApprovedPendingPaymentCents: true,
              historicalPaidCents: true,
              historicalProxyPaidCents: true,
              historicalAdvancePaidCents: true,
              historicalAdvanceDeductedCents: true,
              historicalRetentionWithheldCents: true,
              historicalRetentionReleasedCents: true,
              otherConfirmedOccupancyCents: true
            }
          })
        : Promise.resolve([]),
      typeof contractLegacyProxyClient?.findMany === "function"
        ? contractLegacyProxyClient.findMany({
            where: { contractId: { in: contractIds }, voidedAt: null },
            select: { contractId: true, settlementId: true, amountCents: true }
          })
        : Promise.resolve([]),
      typeof tempAdvanceConversionClient?.findMany === "function"
        ? tempAdvanceConversionClient.findMany({
            where: { contractId: { in: contractIds } },
            select: { contractId: true, amountCents: true }
          })
        : Promise.resolve([])
    ]);

    const settlementIds = effectiveSettlements.map((s) => s.id);
    const settlementContractIdById = new Map(effectiveSettlements.map((s) => [s.id, s.contractId]));
    const proxyPaidBySettlementId = new Map<string, bigint>();
    const unlinkedContractProxyByContractId = new Map<string, bigint>();
    const dueAllocatedBySettlementId = new Map<string, bigint>();
    const legacyProxyPaidByContractId = new Map<string, bigint>();
    for (const row of contractLegacyProxyRows) {
      if (!row.contractId) continue;
      legacyProxyPaidByContractId.set(
        row.contractId,
        (legacyProxyPaidByContractId.get(row.contractId) ?? 0n) + row.amountCents
      );
    }
    const convertedTempAdvanceByContractId = new Map<string, bigint>();
    for (const row of convertedTempAdvanceRows) {
      if (!row.contractId) continue;
      convertedTempAdvanceByContractId.set(
        row.contractId,
        (convertedTempAdvanceByContractId.get(row.contractId) ?? 0n) + row.amountCents
      );
    }

    if (settlementIds.length > 0) {
      const legacyProxyClient = (prisma as unknown as {
        projectProxyPayment?: {
          findMany?: (args: {
            where: { settlementId: { in: string[] }; voidedAt: null };
            select: { settlementId: true; amountCents: true };
          }) => Promise<Array<{ settlementId: string | null; amountCents: bigint }>>;
        };
      }).projectProxyPayment;
      const contractProxyClient = (prisma as unknown as {
        contractProxyExecution?: {
          findMany?: (args: unknown) => Promise<
            Array<{
              entryKind: string;
              amountCents: bigint;
              sourceRef: string;
              frozenSource: unknown;
              paymentRequestId?: string | null;
            }>
          >;
        };
      }).contractProxyExecution;
      const allocationClient = (prisma as unknown as {
        paymentExecutionAllocation?: {
          findMany?: (args: {
            where: {
              settlementId: { in: string[] };
              allocationType: { in: string[] };
            };
            select: { settlementId: true; amountCents: true };
          }) => Promise<Array<{ settlementId: string; amountCents: bigint }>>;
        };
      }).paymentExecutionAllocation;

      const sourceRefs = settlementIds.map((id) => `settlement:${id}`);
      const [legacyProxyRows, contractProxyRows, dueAllocationRows] = await Promise.all([
        typeof legacyProxyClient?.findMany === "function"
          ? legacyProxyClient.findMany({
              where: { settlementId: { in: settlementIds }, voidedAt: null },
              select: { settlementId: true, amountCents: true }
            })
          : Promise.resolve([]),
        typeof contractProxyClient?.findMany === "function"
          ? contractProxyClient.findMany({
              where: {
                AND: [
                  {
                    OR: [
                      { sourceRef: { in: sourceRefs } },
                      ...sourceRefs.map((ref) => ({
                        frozenSource: { path: ["sourceRefs"], array_contains: [ref] }
                      }))
                    ]
                  },
                  {
                    OR: [
                      { entryKind: "payment", status: "confirmed" },
                      { entryKind: "refund", status: "confirmed" }
                    ]
                  }
                ]
              },
              select: {
                entryKind: true,
                amountCents: true,
                sourceRef: true,
                frozenSource: true,
                paymentRequestId: true
              }
            })
          : Promise.resolve([]),
        typeof allocationClient?.findMany === "function"
          ? allocationClient.findMany({
              where: {
                settlementId: { in: settlementIds },
                allocationType: { in: ["contract_due_payment", "advance_deduction"] }
              },
              select: { settlementId: true, amountCents: true }
            })
          : Promise.resolve([])
      ]);

      for (const row of legacyProxyRows) {
        if (!row.settlementId) continue;
        proxyPaidBySettlementId.set(
          row.settlementId,
          (proxyPaidBySettlementId.get(row.settlementId) ?? 0n) + row.amountCents
        );
      }
      for (const sid of settlementIds) {
        const ref = `settlement:${sid}`;
        let extra = 0n;
        let unlinkedExtra = 0n;
        for (const row of contractProxyRows) {
          const allocated = allocatedProxyAmount(row, ref);
          if (allocated !== 0n) {
            const signed = (row.entryKind === "refund" ? -1n : 1n) * allocated;
            extra += signed;
            if ((row.paymentRequestId ?? null) === null) {
              unlinkedExtra += signed;
            }
          }
        }
        if (extra !== 0n) {
          proxyPaidBySettlementId.set(sid, (proxyPaidBySettlementId.get(sid) ?? 0n) + extra);
        }
        if (unlinkedExtra !== 0n) {
          const cid = settlementContractIdById.get(sid);
          if (cid) {
            unlinkedContractProxyByContractId.set(
              cid,
              (unlinkedContractProxyByContractId.get(cid) ?? 0n) + unlinkedExtra
            );
          }
        }
      }
      for (const row of dueAllocationRows) {
        dueAllocatedBySettlementId.set(
          row.settlementId,
          (dueAllocatedBySettlementId.get(row.settlementId) ?? 0n) + row.amountCents
        );
      }
    }

    const versionByContractId = new Map<string, (typeof effectiveVersions)[number]>();
    const versionById = new Map<string, (typeof effectiveVersions)[number]>();
    for (const v of effectiveVersions) {
      versionById.set(v.id, v);
      if (!versionByContractId.has(v.contractId)) {
        versionByContractId.set(v.contractId, v);
      }
    }

    const signedSettlementsByContract = new Map<string, typeof signedSettlements>();
    for (const ss of signedSettlements) {
      const list = signedSettlementsByContract.get(ss.contractId) ?? [];
      list.push(ss);
      signedSettlementsByContract.set(ss.contractId, list);
    }

    const settlementsByContract = new Map<string, typeof effectiveSettlements>();
    const settlementById = new Map<string, (typeof effectiveSettlements)[number]>();
    for (const s of effectiveSettlements) {
      settlementById.set(s.id, s);
      const list = settlementsByContract.get(s.contractId) ?? [];
      list.push(s);
      settlementsByContract.set(s.contractId, list);
    }

    const requestsByContract = new Map<string, typeof paymentRequests>();
    const occupiedBySettlementId = new Map<string, bigint>();
    for (const pr of paymentRequests) {
      if (pr.contractId) {
        const list = requestsByContract.get(pr.contractId) ?? [];
        list.push(pr);
        requestsByContract.set(pr.contractId, list);
      }
      if (pr.settlementId && pr.paymentPlanId !== plan.id) {
        occupiedBySettlementId.set(
          pr.settlementId,
          (occupiedBySettlementId.get(pr.settlementId) ?? 0n) + requestOccupiedCents(pr)
        );
      }
    }

    const signedChangesByContract = new Map<string, typeof signedChanges>();
    for (const sc of signedChanges) {
      const list = signedChangesByContract.get(sc.contractId) ?? [];
      list.push(sc);
      signedChangesByContract.set(sc.contractId, list);
    }

    const takeoverByContractId = new Map<string, (typeof takeovers)[number]>();
    for (const t of takeovers) {
      const existing = takeoverByContractId.get(t.contractId);
      if (
        !existing ||
        (existing.takeoverStatus !== "confirmed" && t.takeoverStatus === "confirmed")
      ) {
        takeoverByContractId.set(t.contractId, t);
      }
    }

    const isTakeoverOpeningSettlement = (row: (typeof effectiveSettlements)[number]) =>
      row.sourceType === "historical_takeover" ||
      row.sourceTakeoverId !== null ||
      (typeof row.code === "string" && row.code.startsWith("HT-OPEN-"));

    const settlementRemaining = (
      s: (typeof effectiveSettlements)[number],
      openingHistoricalOutstandingCents = 0n
    ): bigint =>
      clampNonNegative(
        s.payableAmountCents -
          s.paidAmountCents -
          (occupiedBySettlementId.get(s.id) ?? 0n) -
          (proxyPaidBySettlementId.get(s.id) ?? 0n) -
          (dueAllocatedBySettlementId.get(s.id) ?? 0n) -
          (isTakeoverOpeningSettlement(s) ? openingHistoricalOutstandingCents : 0n)
      );

    for (const item of eligibleItems) {
      if (!item.contractId) continue;
      const version =
        (item.contractVersionId ? versionById.get(item.contractVersionId) : undefined) ??
        versionByContractId.get(item.contractId);
      if (!version) {
        result.set(item.id, null);
        continue;
      }

      const changes = signedChangesByContract.get(item.contractId) ?? [];
      const takeover = takeoverByContractId.get(item.contractId);
      const contractSignedSettlements = orderConfirmedSignedSettlements(
        signedSettlementsByContract.get(item.contractId) ?? []
      );
      const contractAllSettlements = settlementsByContract.get(item.contractId) ?? [];
      const contractRequests = (requestsByContract.get(item.contractId) ?? []).filter(
        (pr) => (pr.paymentSubjectType ?? version.signingSubjectType) === item.paymentSubjectType
      );

      let baseAmountCents =
        version.amountYuan !== null && version.amountYuan !== undefined
          ? decimalYuanToCents(version.amountYuan)
          : (version.amountCents ?? 0n);

      const orderedChanges = [...changes].sort((a, b) => a.sequenceNo - b.sequenceNo);
      for (const change of orderedChanges) {
        if (change.effectiveAmountYuan !== null && change.effectiveAmountYuan !== undefined) {
          baseAmountCents = decimalYuanToCents(change.effectiveAmountYuan);
        } else {
          baseAmountCents += decimalYuanToCents(change.amountDeltaYuan);
        }
      }
      if (baseAmountCents < 0n) baseAmountCents = 0n;

      const isUncapped =
        version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped";

      const historicalSettledCents =
        takeover?.takeoverStatus === "confirmed" ? takeover.historicalSettledCents : 0n;
      const historicalAdvanceBasis =
        takeover?.takeoverStatus === "confirmed"
          ? historicalAdvancePaymentBasis({
              takeoverLevel: takeover.takeoverLevel,
              historicalAdvancePaidCents: takeover.historicalAdvancePaidCents,
              historicalAdvanceDeductedCents: takeover.historicalAdvanceDeductedCents
            })
          : { netAdvanceCents: 0n, advanceOutsidePaidTotalCents: 0n };
      const historicalPaidCents =
        takeover?.takeoverStatus === "confirmed"
          ? takeover.historicalPaidCents +
            takeover.historicalProxyPaidCents +
            historicalAdvanceBasis.advanceOutsidePaidTotalCents
          : 0n;
      const historicalProxyPaidCents =
        takeover?.takeoverStatus === "confirmed" ? takeover.historicalProxyPaidCents : 0n;
      const historicalRetentionUnreleasedCents =
        takeover?.takeoverStatus === "confirmed"
          ? clampNonNegative(
              (takeover.historicalRetentionWithheldCents ?? 0n) -
                (takeover.historicalRetentionReleasedCents ?? 0n)
            )
          : 0n;
      const historicalInTransitOccupancyCents =
        takeover?.takeoverStatus === "confirmed"
          ? (takeover.historicalApprovalPendingPaymentCents ?? 0n) +
            (takeover.historicalApprovedPendingPaymentCents ?? 0n) +
            (takeover.otherConfirmedOccupancyCents ?? 0n)
          : 0n;
      const historicalOutstandingCents =
        historicalRetentionUnreleasedCents + historicalInTransitOccupancyCents;
      const contractLevelProxyPaidCents =
        (legacyProxyPaidByContractId.get(item.contractId) ?? 0n) +
        (unlinkedContractProxyByContractId.get(item.contractId) ?? 0n);
      const convertedTempAdvanceCents =
        convertedTempAdvanceByContractId.get(item.contractId) ?? 0n;

      const ordinarySettlements = contractAllSettlements.filter(
        (s) => !isTakeoverOpeningSettlement(s)
      );
      const openingTakeoverSettlements = contractAllSettlements.filter(isTakeoverOpeningSettlement);
      const hasOpeningTakeoverSettlement = openingTakeoverSettlements.length > 0;

      const seenSettlementCodes = new Set<string>();
      let ordinaryPayableCents = 0n;
      for (const ls of ordinarySettlements) {
        const code = ls.code?.trim();
        if (code) seenSettlementCodes.add(code);
        ordinaryPayableCents += ls.payableAmountCents;
      }

      let signedPayableYuan = new Prisma.Decimal(0);
      for (const ss of contractSignedSettlements) {
        const code =
          ss.number?.trim() || `YSJS-${ss.confirmationNo?.toString() ?? ss.id.slice(0, 6)}`;
        if (seenSettlementCodes.has(code)) continue;
        seenSettlementCodes.add(code);
        if (ss.amountYuan !== null && ss.amountYuan !== undefined) {
          const amount = new Prisma.Decimal(ss.amountYuan.toString());
          if (ss.payableAmountYuan !== null && ss.payableAmountYuan !== undefined) {
            signedPayableYuan = signedPayableYuan.plus(
              new Prisma.Decimal(ss.payableAmountYuan.toString())
            );
          } else {
            const withheld = new Prisma.Decimal(ss.retentionWithheldYuan?.toString() ?? "0");
            const released = new Prisma.Decimal(ss.retentionReleasedYuan?.toString() ?? "0");
            signedPayableYuan = signedPayableYuan.plus(amount.minus(withheld).plus(released));
          }
        }
      }
      const signedPayableCents = settlementAmountYuanToCents(signedPayableYuan);
      const openingPayableCents = hasOpeningTakeoverSettlement
        ? openingTakeoverSettlements.reduce((sum, s) => sum + s.payableAmountCents, 0n)
        : historicalSettledCents;
      const payableAmountCents = openingPayableCents + ordinaryPayableCents + signedPayableCents;

      const paidFromRequestsCents = contractRequests.reduce(
        (sum, pr) => sum + pr.paidAmountCents,
        0n
      );
      const settlementRecordedPaidCents = contractAllSettlements.reduce(
        (sum, s) => sum + s.paidAmountCents,
        0n
      );
      const nonSettlementPaidCents = contractRequests
        .filter((pr) => pr.sourceType !== "settlement")
        .reduce((sum, pr) => sum + pr.paidAmountCents, 0n);

      const historicalExtraOutsideOpeningSettlementCents =
        historicalProxyPaidCents + historicalAdvanceBasis.advanceOutsidePaidTotalCents;
      const basePaidAmountCents =
        contractSignedSettlements.length > 0 || !hasOpeningTakeoverSettlement
          ? paidFromRequestsCents + historicalPaidCents
          : settlementRecordedPaidCents +
            nonSettlementPaidCents +
            historicalExtraOutsideOpeningSettlementCents;
      const paidAmountCents =
        basePaidAmountCents + convertedTempAdvanceCents + contractLevelProxyPaidCents;

      // Exclude this plan's own child PaymentRequests from in-transit occupation
      const otherInTransitCents = contractRequests
        .filter((pr) => pr.paymentPlanId !== plan.id)
        .reduce((sum, pr) => sum + requestOccupiedCents(pr), 0n);

      const openingSettlementExtraDeductionCents =
        historicalOutstandingCents + historicalProxyPaidCents;

      if (item.sourceType === "signed_settlement") {
        result.set(
          item.id,
          clampNonNegative(
            payableAmountCents -
              paidAmountCents -
              otherInTransitCents -
              historicalOutstandingCents
          ).toString()
        );
      } else if (item.sourceType === "settlement") {
        const targetSettlement =
          (item.settlementId ? settlementById.get(item.settlementId) : undefined) ??
          contractAllSettlements.find(
            (s) =>
              ["effective", "partially_paid"].includes(s.status) &&
              settlementRemaining(s, openingSettlementExtraDeductionCents) > 0n
          ) ??
          contractAllSettlements[0] ??
          null;
        result.set(
          item.id,
          targetSettlement
            ? settlementRemaining(targetSettlement, openingSettlementExtraDeductionCents).toString()
            : "0"
        );
      } else if (item.sourceType === "contract_advance") {
        if (isUncapped) {
          const uncappedAdvanceCap = readUncappedContractAdvanceLimitCents(version);
          if (uncappedAdvanceCap !== null && uncappedAdvanceCap > 0n) {
            const existingAdvanceOccupied =
              contractRequests
                .filter((pr) => pr.sourceType === "contract_advance")
                .reduce(
                  (sum, pr) =>
                    sum +
                    pr.paidAmountCents +
                    (pr.paymentPlanId === plan.id ? 0n : requestOccupiedCents(pr)),
                  0n
                ) +
              convertedTempAdvanceCents +
              historicalAdvanceBasis.netAdvanceCents;
            result.set(
              item.id,
              clampNonNegative(uncappedAdvanceCap - existingAdvanceOccupied).toString()
            );
          } else {
            result.set(item.id, null);
          }
        } else {
          result.set(
            item.id,
            clampNonNegative(
              baseAmountCents -
                paidAmountCents -
                otherInTransitCents -
                historicalInTransitOccupancyCents
            ).toString()
          );
        }
      } else if (item.sourceType === "contract_due") {
        if (isUncapped) {
          result.set(item.id, null);
        } else {
          result.set(
            item.id,
            clampNonNegative(
              baseAmountCents -
                paidAmountCents -
                otherInTransitCents -
                historicalInTransitOccupancyCents
            ).toString()
          );
        }
      } else {
        result.set(item.id, null);
      }
    }
  }

  if (
    affiliateLedgerIds.length > 0 &&
    typeof prisma.projectAffiliateContractFact?.findMany === "function"
  ) {
    const ownAffiliateRequests =
      typeof prisma.paymentRequest?.findMany === "function"
        ? await prisma.paymentRequest.findMany({
            where: {
              projectId: plan.projectId,
              paymentPlanId: plan.id,
              paymentSubjectType: "affiliate",
              affiliateContractLedgerId: { in: affiliateLedgerIds },
              status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES] }
            },
            select: {
              affiliateContractLedgerId: true,
              status: true,
              requestedAmountCents: true,
              approvedAmountCents: true,
              paidAmountCents: true,
              remainingWithdrawnCents: true,
              remainingVoidedAt: true
            }
          })
        : [];
    const ownOccupiedByLedger = new Map<string, bigint>();
    for (const pr of ownAffiliateRequests) {
      if (!pr.affiliateContractLedgerId) continue;
      ownOccupiedByLedger.set(
        pr.affiliateContractLedgerId,
        (ownOccupiedByLedger.get(pr.affiliateContractLedgerId) ?? 0n) + requestOccupiedCents(pr)
      );
    }

    const capacityByLedger = new Map<
      string,
      Awaited<ReturnType<typeof loadAffiliateContractPaymentCapacity>> | null
    >();
    await Promise.all(
      affiliateLedgerIds.map(async (ledgerId) => {
        try {
          const snapshot = await loadAffiliateContractPaymentCapacity(
            prisma as unknown as Prisma.TransactionClient,
            {
              projectId: plan.projectId,
              affiliateContractLedgerId: ledgerId
            }
          );
          capacityByLedger.set(ledgerId, snapshot);
        } catch {
          capacityByLedger.set(ledgerId, null);
        }
      })
    );

    for (const item of eligibleItems) {
      if (item.contractId || !item.affiliateContractLedgerId) continue;
      const snapshot = capacityByLedger.get(item.affiliateContractLedgerId);
      if (!snapshot) {
        result.set(item.id, "0");
        continue;
      }
      const ownExcluded = ownOccupiedByLedger.get(item.affiliateContractLedgerId) ?? 0n;
      const otherOutstandingCents = clampNonNegative(
        snapshot.outstandingPaymentRequestCents - ownExcluded
      );
      if (item.sourceType === "affiliate_direct_payment") {
        result.set(
          item.id,
          snapshot.remainingDirectPaymentCents !== null &&
            snapshot.effectiveContractAmountCents !== null
            ? clampNonNegative(
                snapshot.effectiveContractAmountCents -
                  snapshot.actualPaidCents -
                  snapshot.proxyPaidCents -
                  otherOutstandingCents
              ).toString()
            : null
        );
      } else {
        result.set(
          item.id,
          clampNonNegative(
            snapshot.totalConfirmedPayableCents -
              snapshot.actualPaidCents -
              snapshot.proxyPaidCents -
              otherOutstandingCents
          ).toString()
        );
      }
    }
  }

  return result;
}
