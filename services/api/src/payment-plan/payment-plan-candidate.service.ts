import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  canPerform,
  isContractSettlementMode,
  isDirectPaymentContract,
  isSettlementRequiredContract,
  resolvePaymentPlanBalanceVisibility,
  type PaymentPlanAffiliateCandidate,
  type PaymentPlanAffiliateSourceType,
  type PaymentPlanOurCompanyCandidate,
  type PaymentPlanOurCompanySourceType,
  type PaymentPlanProjectCandidatesResponse
} from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { allocatedProxyAmount } from "../contract-ledger/contract-proxy-capacity";
import { readUncappedContractAdvanceLimitCents } from "../payment/contract-advance-capacity";
import { historicalAdvancePaymentBasis } from "../payment/contract-takeover-balance";
import {
  SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND,
  orderConfirmedSignedSettlements,
  settlementAmountYuanToCents
} from "../payment/signed-settlement-payment-capacity";
import { SETTLEMENT_CAPACITY_PAYMENT_STATUSES } from "../payment/settlement-payment-capacity";
import { SETTLEMENT_PAYMENT_CONTRACT_TYPES } from "../payment/payment-request-common";
import { PaymentPlanBalanceService } from "./payment-plan-balance.service";
import { previewPaymentPlanApprovalRoles } from "./payment-plan-approval-nodes";
import {
  isEffectiveAffiliateDownstreamContract,
  isEffectiveInsideDownstreamContract,
  loadTakeoverRootDraftDataByContractIds
} from "../contract/contract-subject-guard";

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

@Injectable()
export class PaymentPlanCandidateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projectVisibility: ProjectVisibilityService,
    private readonly balanceService: PaymentPlanBalanceService
  ) {}

  async getProjectCandidates(input: {
    projectId: string;
    actorUserId: string;
    excludePlanId?: string;
  }): Promise<PaymentPlanProjectCandidatesResponse> {
    const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
      input.actorUserId,
      input.projectId
    );
    if (!canPerform("payment_plan.create", effectiveRoleKeys)) {
      throw new ForbiddenException("当前账号无权在本项目编制项目资金计划表");
    }

    const visibility = resolvePaymentPlanBalanceVisibility(effectiveRoleKeys);

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const project = await tx.project.findUnique({
        where: { id: input.projectId },
        select: { id: true, name: true, contractingMode: true }
      });
      if (!project) {
        throw new NotFoundException("未找到目标项目");
      }

      const hideAffiliateSection = project.contractingMode === "self_operated";

      const [
        payerAccounts,
        balancePreview,
        approvalRolePreview,
        systemContractBatch,
        factAffiliateCandidates
      ] = await Promise.all([
        this.balanceService.listActivePayerAccounts(tx),
        this.balanceService.computeBalancePreviewInTx(tx, {
          projectId: project.id,
          actorUserId: input.actorUserId,
          visibility,
          excludePlanId: input.excludePlanId,
          contractingMode: project.contractingMode
        }),
        previewPaymentPlanApprovalRoles(tx, project.id),
        this.loadSystemContractCandidatesBatch(tx, project.id, input.excludePlanId, hideAffiliateSection),
        hideAffiliateSection
          ? Promise.resolve<PaymentPlanAffiliateCandidate[]>([])
          : this.loadAffiliateFactCandidatesBatch(tx, project.id, input.excludePlanId)
      ]);

      const affiliateCandidates = hideAffiliateSection
        ? []
        : [...systemContractBatch.affiliateCandidates, ...factAffiliateCandidates];

      return {
        project: {
          id: project.id,
          name: project.name,
          contractingMode: project.contractingMode,
          hideAffiliateSection
        },
        payerAccounts,
        ourCompanyCandidates: systemContractBatch.ourCompanyCandidates,
        affiliateCandidates,
        balancePreview,
        approvalRolePreview
      };
    });
  }

  private async loadSystemContractCandidatesBatch(
    tx: Prisma.TransactionClient,
    projectId: string,
    excludePlanId: string | undefined,
    hideAffiliateSection: boolean
  ): Promise<{
    ourCompanyCandidates: PaymentPlanOurCompanyCandidate[];
    affiliateCandidates: PaymentPlanAffiliateCandidate[];
  }> {
    const activeCompanies = await tx.companyEntity.findMany({
      where: { isActive: true },
      select: { id: true }
    });
    const activeCompanyIds = new Set(activeCompanies.map((c) => c.id));

    const contracts = await tx.contract.findMany({
      where: {
        projectId,
        voidedAt: null
      },
      orderBy: [{ code: "asc" }, { id: "asc" }],
      select: {
        id: true,
        code: true,
        name: true,
        contractTypeKey: true,
        counterparty: true
      }
    });
    if (contracts.length === 0) {
      return { ourCompanyCandidates: [], affiliateCandidates: [] };
    }

    const contractIds = contracts.map((c) => c.id);

    const contractLegacyProxyClient = (tx as unknown as {
      projectProxyPayment?: {
        findMany?: (args: {
          where: { contractId: { in: string[] }; voidedAt: null };
          select: { contractId: true; settlementId: true; amountCents: true };
        }) => Promise<
          Array<{ contractId: string | null; settlementId: string | null; amountCents: bigint }>
        >;
      };
    }).projectProxyPayment;
    const tempAdvanceConversionClient = (tx as unknown as {
      temporaryContractAdvanceContractConversion?: {
        findMany?: (args: {
          where: { contractId: { in: string[] } };
          select: { contractId: true; amountCents: true };
        }) => Promise<Array<{ contractId: string; amountCents: bigint }>>;
      };
    }).temporaryContractAdvanceContractConversion;

    const [
      effectiveVersions,
      paymentTermsVersions,
      signedSettlements,
      effectiveSettlements,
      paymentRequests,
      signedChanges,
      takeovers,
      takeoverRootDraftByContractId,
      contractLegacyProxyRows,
      convertedTempAdvanceRows
    ] = await Promise.all([
      tx.contractVersion.findMany({
        where: {
          contractId: { in: contractIds },
          status: "effective"
        },
        orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
        select: {
          id: true,
          contractId: true,
          versionNo: true,
          status: true,
          signingSubjectType: true,
          companyEntityIdSnapshot: true,
          amountCents: true,
          amountYuan: true,
          amountLimitType: true,
          numericProtocolVersion: true,
          draftData: true,
          settlementMode: true,
          settlementModeConfirmedAt: true,
          effectiveAt: true
        }
      }),
      tx.paymentTermsVersion.findMany({
        where: {
          contractId: { in: contractIds },
          status: "effective"
        },
        orderBy: [{ contractVersionId: "asc" }, { versionNo: "desc" }],
        select: {
          id: true,
          contractId: true,
          contractVersionId: true,
          originalText: true
        }
      }),
      tx.signedContractSettlement.findMany({
        where: {
          projectId,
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
      }),
      tx.settlement.findMany({
        where: {
          projectId,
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
      }),
      tx.paymentRequest.findMany({
        where: {
          projectId,
          contractId: { in: contractIds },
          paymentSubjectType: { in: ["our_company", "affiliate"] },
          status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] },
          ...(excludePlanId ? { NOT: { paymentPlanId: excludePlanId, status: "approval_pending" } } : {})
        },
        select: {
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
      }),
      tx.contractSignedChange.findMany({
        where: {
          contractId: { in: contractIds },
          status: "approved"
        },
        orderBy: [{ contractId: "asc" }, { sequenceNo: "desc" }],
        select: {
          contractId: true,
          sequenceNo: true,
          paymentAgreementText: true,
          effectiveAmountYuan: true,
          amountDeltaYuan: true
        }
      }),
      tx.contractTakeover.findMany({
        where: {
          contractId: { in: contractIds }
        },
        select: {
          contractId: true,
          contractVersionId: true,
          takeoverStatus: true,
          takeoverLevel: true,
          lifecycleStatus: true,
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
      }),
      loadTakeoverRootDraftDataByContractIds(tx, contractIds),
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
      const legacyProxyClient = (tx as unknown as {
        projectProxyPayment?: {
          findMany?: (args: {
            where: { settlementId: { in: string[] }; voidedAt: null };
            select: { settlementId: true; amountCents: true };
          }) => Promise<Array<{ settlementId: string | null; amountCents: bigint }>>;
        };
      }).projectProxyPayment;
      const contractProxyClient = (tx as unknown as {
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
      const allocationClient = (tx as unknown as {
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
    for (const v of effectiveVersions) {
      if (!versionByContractId.has(v.contractId)) {
        versionByContractId.set(v.contractId, v);
      }
    }

    const termsByVersionId = new Map<string, (typeof paymentTermsVersions)[number]>();
    for (const t of paymentTermsVersions) {
      if (!termsByVersionId.has(t.contractVersionId)) {
        termsByVersionId.set(t.contractVersionId, t);
      }
    }

    const signedSettlementsByContract = new Map<string, typeof signedSettlements>();
    for (const ss of signedSettlements) {
      const list = signedSettlementsByContract.get(ss.contractId) ?? [];
      list.push(ss);
      signedSettlementsByContract.set(ss.contractId, list);
    }

    const settlementsByContract = new Map<string, typeof effectiveSettlements>();
    for (const s of effectiveSettlements) {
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
      if (pr.settlementId) {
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

    const ourCompanyCandidates: PaymentPlanOurCompanyCandidate[] = [];
    const affiliateCandidates: PaymentPlanAffiliateCandidate[] = [];

    const isTakeoverOpeningSettlement = (row: (typeof effectiveSettlements)[number]) =>
      row.sourceType === "historical_takeover" ||
      row.sourceTakeoverId !== null ||
      (typeof row.code === "string" && row.code.startsWith("HT-OPEN-"));

    for (const contract of contracts) {
      const version = versionByContractId.get(contract.id);
      if (!version) continue;
      const subjectInput = {
        contract,
        version,
        takeoverRootDraftData: takeoverRootDraftByContractId.get(contract.id)
      };
      const isOurCompany = isEffectiveInsideDownstreamContract(subjectInput);
      const isAffiliate = isEffectiveAffiliateDownstreamContract(subjectInput);
      if (!isOurCompany && !isAffiliate) continue;
      if (isAffiliate && hideAffiliateSection) continue;

      const terms = termsByVersionId.get(version.id);
      const changes = signedChangesByContract.get(contract.id) ?? [];
      const takeover = takeoverByContractId.get(contract.id);
      const contractSignedSettlements = orderConfirmedSignedSettlements(
        signedSettlementsByContract.get(contract.id) ?? []
      );
      const contractAllSettlements = settlementsByContract.get(contract.id) ?? [];
      const contractRequests = (requestsByContract.get(contract.id) ?? []).filter(
        (pr) => (pr.paymentSubjectType ?? version.signingSubjectType) === version.signingSubjectType
      );

      // Effective contract amount (including approved signed changes applied sequentially by sequenceNo)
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
      const advance30PercentLimitCents =
        !isUncapped && baseAmountCents > 0n
          ? ((baseAmountCents * 30n) / 100n).toString()
          : null;

      // Payment agreement text
      const latestAgreementChange = changes.find(
        (c) => typeof c.paymentAgreementText === "string" && c.paymentAgreementText.trim().length > 0
      );
      const paymentAgreementText =
        latestAgreementChange?.paymentAgreementText?.trim() ||
        terms?.originalText?.trim() ||
        null;

      // Readiness checks (confirmed historical takeover contracts are treated identically to newly signed formal contracts)
      let ineligibleReason: string | null = null;
      if (
        isOurCompany &&
        version.companyEntityIdSnapshot &&
        !activeCompanyIds.has(version.companyEntityIdSnapshot)
      ) {
        ineligibleReason = "该合同签约我方公司已停用，不能发起资金计划";
      } else if (takeover && takeover.takeoverStatus !== "confirmed") {
        ineligibleReason = "合同尚未完成确认生效，暂不可纳入资金计划";
      }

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
        (legacyProxyPaidByContractId.get(contract.id) ?? 0n) +
        (unlinkedContractProxyByContractId.get(contract.id) ?? 0n);
      const convertedTempAdvanceCents =
        convertedTempAdvanceByContractId.get(contract.id) ?? 0n;

      const ordinarySettlements = contractAllSettlements.filter(
        (s) => !isTakeoverOpeningSettlement(s)
      );
      const openingTakeoverSettlements = contractAllSettlements.filter(isTakeoverOpeningSettlement);
      const hasOpeningTakeoverSettlement = openingTakeoverSettlements.length > 0;

      const seenSettlementCodes = new Set<string>();
      let ordinaryGrossSettledCents = 0n;
      let ordinaryPayableCents = 0n;
      for (const ls of ordinarySettlements) {
        const code = ls.code?.trim();
        if (code) seenSettlementCodes.add(code);
        const payable = ls.payableAmountCents;
        const gross = ls.amountCents ?? payable;
        ordinaryGrossSettledCents += gross;
        ordinaryPayableCents += payable;
      }

      let signedSettledYuan = new Prisma.Decimal(0);
      let signedPayableYuan = new Prisma.Decimal(0);
      for (const ss of contractSignedSettlements) {
        const code =
          ss.number?.trim() || `YSJS-${ss.confirmationNo?.toString() ?? ss.id.slice(0, 6)}`;
        if (seenSettlementCodes.has(code)) continue;
        seenSettlementCodes.add(code);
        if (ss.amountYuan !== null && ss.amountYuan !== undefined) {
          const amount = new Prisma.Decimal(ss.amountYuan.toString());
          signedSettledYuan = signedSettledYuan.plus(amount);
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
      const signedSettledCents = settlementAmountYuanToCents(signedSettledYuan);
      const signedPayableCents = settlementAmountYuanToCents(signedPayableYuan);

      const openingGrossCents = hasOpeningTakeoverSettlement
        ? openingTakeoverSettlements.reduce(
            (sum, s) => sum + (s.amountCents ?? s.payableAmountCents),
            0n
          )
        : historicalSettledCents;
      const openingPayableCents = hasOpeningTakeoverSettlement
        ? openingTakeoverSettlements.reduce((sum, s) => sum + s.payableAmountCents, 0n)
        : historicalSettledCents;

      const settledAmountCents = openingGrossCents + ordinaryGrossSettledCents + signedSettledCents;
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

      const inTransitAmountCents = contractRequests.reduce(
        (sum, pr) => sum + requestOccupiedCents(pr),
        0n
      );

      // Select primary formal settlement (including confirmed opening settlement) when using `settlement` source
      const payableSettlementCandidates = contractAllSettlements.filter((s) =>
        ["effective", "partially_paid"].includes(s.status)
      );
      const openingSettlementExtraDeductionCents =
        historicalOutstandingCents + historicalProxyPaidCents;
      const settlementRemaining = (s: (typeof contractAllSettlements)[number]) => {
        const rem =
          s.payableAmountCents -
          s.paidAmountCents -
          (occupiedBySettlementId.get(s.id) ?? 0n) -
          (proxyPaidBySettlementId.get(s.id) ?? 0n) -
          (dueAllocatedBySettlementId.get(s.id) ?? 0n) -
          (isTakeoverOpeningSettlement(s) ? openingSettlementExtraDeductionCents : 0n);
        return rem > 0n ? rem : 0n;
      };
      const primarySettlement =
        payableSettlementCandidates.find((s) => settlementRemaining(s) > 0n) ??
        payableSettlementCandidates[0] ??
        contractAllSettlements[0] ??
        null;

      const isDirectPaymentMode =
        isDirectPaymentContract(contract.contractTypeKey, version.settlementMode) ||
        (contract.contractTypeKey === "generic_contract" &&
          version.settlementMode !== "settlement_required");

      if (isOurCompany) {
        const allowedSourceTypes: PaymentPlanOurCompanySourceType[] = [];
        let defaultSourceType: PaymentPlanOurCompanySourceType;
        let latestSettlementSummary: PaymentPlanOurCompanyCandidate["latestSettlementSummary"] = null;

        if (isDirectPaymentMode) {
          allowedSourceTypes.push("contract_due");
          defaultSourceType = "contract_due";
          if (
            version.settlementMode === "direct_payment" &&
            !version.settlementModeConfirmedAt &&
            !ineligibleReason
          ) {
            ineligibleReason = "合同结算方式尚未由合同部主管确认，暂不可直接付款";
          }
        } else if (
          isSettlementRequiredContract(contract.contractTypeKey, version.settlementMode) ||
          SETTLEMENT_PAYMENT_CONTRACT_TYPES.has(contract.contractTypeKey ?? "") ||
          version.settlementMode === "settlement_required"
        ) {
          if (contractSignedSettlements.length > 0) {
            allowedSourceTypes.push("signed_settlement", "contract_advance");
            defaultSourceType = "signed_settlement";
            const latest = contractSignedSettlements[0];
            latestSettlementSummary = {
              id: latest.id,
              code: latest.number ?? null,
              confirmedAt: latest.reviewedAt ? latest.reviewedAt.toISOString() : null
            };
          } else if (primarySettlement) {
            allowedSourceTypes.push("settlement", "contract_advance");
            defaultSourceType = "settlement";
            latestSettlementSummary = {
              id: primarySettlement.id,
              code: isTakeoverOpeningSettlement(primarySettlement)
                ? "正式已确认结算"
                : (primarySettlement.code ?? null),
              confirmedAt: primarySettlement.updatedAt
                ? primarySettlement.updatedAt.toISOString()
                : null
            };
          } else {
            allowedSourceTypes.push("contract_advance");
            defaultSourceType = "contract_advance";
          }
        } else {
          allowedSourceTypes.push("contract_due");
          defaultSourceType = "contract_due";
        }

        const computeOurCompanyMaxPayableForSource = (
          sourceType: PaymentPlanOurCompanySourceType
        ): bigint => {
          if (sourceType === "signed_settlement") {
            return clampNonNegative(
              payableAmountCents -
                paidAmountCents -
                inTransitAmountCents -
                historicalOutstandingCents
            );
          }
          if (sourceType === "settlement") {
            return primarySettlement ? settlementRemaining(primarySettlement) : 0n;
          }
          if (sourceType === "contract_advance") {
            if (isUncapped) {
              const uncappedAdvanceCap = readUncappedContractAdvanceLimitCents(version) ?? 0n;
              if (uncappedAdvanceCap > 0n) {
                const existingAdvanceOccupied =
                  contractRequests
                    .filter((pr) => pr.sourceType === "contract_advance")
                    .reduce((sum, pr) => sum + pr.paidAmountCents + requestOccupiedCents(pr), 0n) +
                  convertedTempAdvanceCents +
                  historicalAdvanceBasis.netAdvanceCents;
                return clampNonNegative(uncappedAdvanceCap - existingAdvanceOccupied);
              }
              return 0n;
            }
            return clampNonNegative(
              baseAmountCents -
                paidAmountCents -
                inTransitAmountCents -
                historicalInTransitOccupancyCents
            );
          }
          if (!isUncapped) {
            return clampNonNegative(
              baseAmountCents -
                paidAmountCents -
                inTransitAmountCents -
                historicalInTransitOccupancyCents
            );
          }
          return 0n;
        };

        const maxPayableBySourceType: Partial<
          Record<PaymentPlanOurCompanySourceType, string | null>
        > = {};
        for (const sourceType of allowedSourceTypes) {
          maxPayableBySourceType[sourceType] =
            computeOurCompanyMaxPayableForSource(sourceType).toString();
        }
        const maxPayableCents = computeOurCompanyMaxPayableForSource(defaultSourceType);

        const defaultPayerAccountScopeKey =
          version.companyEntityIdSnapshot && activeCompanyIds.has(version.companyEntityIdSnapshot)
            ? `company:${version.companyEntityIdSnapshot}`
            : null;

        ourCompanyCandidates.push({
          contractId: contract.id,
          contractVersionId: version.id,
          code: contract.code ?? contract.id,
          name: contract.name,
          contractTypeKey: contract.contractTypeKey ?? "other",
          settlementMode: isContractSettlementMode(version.settlementMode)
            ? version.settlementMode
            : null,
          payeeName: contract.counterparty,
          defaultSourceType,
          allowedSourceTypes,
          defaultPayerAccountScopeKey,
          contractAmountCents: baseAmountCents.toString(),
          settledAmountCents: settledAmountCents.toString(),
          payableAmountCents: payableAmountCents.toString(),
          paidAmountCents: paidAmountCents.toString(),
          inTransitAmountCents: inTransitAmountCents.toString(),
          maxPayableCents: maxPayableCents.toString(),
          maxPayableBySourceType,
          isUncapped,
          advance30PercentLimitCents,
          latestSettlementSummary,
          paymentAgreementText,
          requiresMatterAndExplanation:
            defaultSourceType === "contract_due" || defaultSourceType === "contract_advance",
          ineligibleReason
        });
      } else {
        // Formal construction-enterprise (affiliate) contract stored in public."Contract"
        let lockedSourceType: PaymentPlanAffiliateSourceType;
        let signedSettlementId: string | null = null;
        let settlementId: string | null = null;
        let latestSettlementSummary: PaymentPlanAffiliateCandidate["latestSettlementSummary"] = null;

        if (isDirectPaymentMode) {
          lockedSourceType = "contract_due";
          if (
            version.settlementMode === "direct_payment" &&
            !version.settlementModeConfirmedAt &&
            !ineligibleReason
          ) {
            ineligibleReason = "合同结算方式尚未由合同部主管确认，暂不可直接付款";
          }
        } else if (contractSignedSettlements.length > 0) {
          lockedSourceType = "signed_settlement";
          const latest = contractSignedSettlements[0];
          signedSettlementId = latest.id;
          latestSettlementSummary = {
            id: latest.id,
            code: latest.number ?? null,
            confirmedAt: latest.reviewedAt ? latest.reviewedAt.toISOString() : null
          };
        } else if (primarySettlement) {
          lockedSourceType = "settlement";
          settlementId = primarySettlement.id;
          latestSettlementSummary = {
            id: primarySettlement.id,
            code: isTakeoverOpeningSettlement(primarySettlement)
              ? "正式已确认结算"
              : (primarySettlement.code ?? null),
            confirmedAt: primarySettlement.updatedAt
              ? primarySettlement.updatedAt.toISOString()
              : null
          };
        } else {
          lockedSourceType = "signed_settlement";
          if (!ineligibleReason) {
            ineligibleReason = "施工企业合同尚无已确认结算（表外严禁预付款）";
          }
        }

        let maxPayableCents = 0n;
        if (lockedSourceType === "signed_settlement" && signedSettlementId) {
          maxPayableCents =
            payableAmountCents -
            paidAmountCents -
            inTransitAmountCents -
            historicalOutstandingCents;
        } else if (lockedSourceType === "settlement" && primarySettlement) {
          maxPayableCents = settlementRemaining(primarySettlement);
        } else if (lockedSourceType === "contract_due") {
          maxPayableCents = isUncapped
            ? 0n
            : baseAmountCents -
              paidAmountCents -
              inTransitAmountCents -
              historicalInTransitOccupancyCents;
        }
        if (maxPayableCents < 0n) maxPayableCents = 0n;

        affiliateCandidates.push({
          contractSourceKind: "system_contract",
          candidateKey: `contract:${contract.id}`,
          contractId: contract.id,
          contractVersionId: version.id,
          settlementId,
          affiliateContractLedgerId: null,
          affiliateContractFactId: null,
          code: contract.code ?? contract.id,
          name: contract.name,
          contractTypeKey: contract.contractTypeKey ?? "other",
          settlementMode: isContractSettlementMode(version.settlementMode)
            ? version.settlementMode
            : null,
          payeeName: contract.counterparty,
          lockedSourceType,
          signedSettlementId,
          affiliateSettlementFactId: null,
          contractAmountCents: baseAmountCents.toString(),
          settledAmountCents: settledAmountCents.toString(),
          payableAmountCents: payableAmountCents.toString(),
          paidAmountCents: paidAmountCents.toString(),
          inTransitAmountCents: inTransitAmountCents.toString(),
          maxPayableCents: maxPayableCents.toString(),
          isUncapped,
          latestSettlementSummary,
          paymentAgreementText,
          requiresMatterAndExplanation: lockedSourceType === "contract_due",
          ineligibleReason
        });
      }
    }

    return { ourCompanyCandidates, affiliateCandidates };
  }

  private async loadAffiliateFactCandidatesBatch(
    tx: Prisma.TransactionClient,
    projectId: string,
    excludePlanId?: string
  ): Promise<PaymentPlanAffiliateCandidate[]> {
    const [contractFacts, settlementFacts, signedSettlements, paymentFacts, activeRequests] =
      await Promise.all([
        tx.projectAffiliateContractFact.findMany({
          where: {
            projectId,
            status: "confirmed",
            voidedAt: null
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        }),
        tx.projectAffiliateSettlementFact.findMany({
          where: {
            projectId,
            status: "confirmed",
            affiliateCompanyContractId: null
          },
          orderBy: [{ settledAt: "desc" }, { id: "desc" }]
        }),
        tx.signedContractSettlement.findMany({
          where: {
            projectId,
            contractKind: "outside_fact",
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
        }),
        tx.projectAffiliatePaymentFact.findMany({
          where: {
            projectId,
            status: "confirmed"
          },
          select: {
            contractLedgerId: true,
            amountCents: true,
            effectDirection: true
          }
        }),
        tx.paymentRequest.findMany({
          where: {
            projectId,
            paymentSubjectType: "affiliate",
            status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES] },
            ...(excludePlanId ? { NOT: { paymentPlanId: excludePlanId, status: "approval_pending" } } : {})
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
      ]);

    if (contractFacts.length === 0) return [];

    // Group contract facts by ledgerId
    const factsByLedger = new Map<string, typeof contractFacts>();
    for (const f of contractFacts) {
      const list = factsByLedger.get(f.ledgerId) ?? [];
      list.push(f);
      factsByLedger.set(f.ledgerId, list);
    }

    const settlementsByLedger = new Map<string, typeof settlementFacts>();
    for (const sf of settlementFacts) {
      const list = settlementsByLedger.get(sf.contractLedgerId) ?? [];
      list.push(sf);
      settlementsByLedger.set(sf.contractLedgerId, list);
    }

    const signedSettlementsByLedger = new Map<string, typeof signedSettlements>();
    for (const ss of signedSettlements) {
      const list = signedSettlementsByLedger.get(ss.contractId) ?? [];
      list.push(ss);
      signedSettlementsByLedger.set(ss.contractId, list);
    }

    const paidByLedger = new Map<string, bigint>();
    for (const pf of paymentFacts) {
      const delta = pf.effectDirection === "decrease" ? -pf.amountCents : pf.amountCents;
      paidByLedger.set(pf.contractLedgerId, (paidByLedger.get(pf.contractLedgerId) ?? 0n) + delta);
    }

    const inTransitByLedger = new Map<string, bigint>();
    for (const pr of activeRequests) {
      if (!pr.affiliateContractLedgerId) continue;
      inTransitByLedger.set(
        pr.affiliateContractLedgerId,
        (inTransitByLedger.get(pr.affiliateContractLedgerId) ?? 0n) + requestOccupiedCents(pr)
      );
    }

    const candidates: PaymentPlanAffiliateCandidate[] = [];

    for (const [ledgerId, facts] of factsByLedger.entries()) {
      const activeFacts = facts.filter((f) => !f.voidedAt);
      const original = activeFacts.find((f) => f.entryKind === "original");
      if (!original) continue;
      const isReversed = activeFacts.some(
        (f) => f.entryKind === "reversal" && (!f.adjustsFactId || f.adjustsFactId === original.id)
      );
      if (isReversed) continue;

      let contractAmountCents = 0n;
      const isUncapped =
        original.amountNature === "unlimited" || original.amountNature === "uncapped";
      if (!isUncapped) {
        for (const f of activeFacts) {
          if (f.amountCents === null) continue;
          contractAmountCents += f.effectDirection === "decrease" ? -f.amountCents : f.amountCents;
        }
        if (contractAmountCents < 0n) contractAmountCents = 0n;
      }

      const ledgerSignedSettlements = orderConfirmedSignedSettlements(
        signedSettlementsByLedger.get(ledgerId) ?? []
      );
      const ledgerSettlementFacts = settlementsByLedger.get(ledgerId) ?? [];

      let signedSettledYuan = new Prisma.Decimal(0);
      let signedPayableYuan = new Prisma.Decimal(0);
      for (const ss of ledgerSignedSettlements) {
        if (ss.amountYuan !== null && ss.amountYuan !== undefined) {
          const amount = new Prisma.Decimal(ss.amountYuan.toString());
          signedSettledYuan = signedSettledYuan.plus(amount);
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
      const signedSettledCents = settlementAmountYuanToCents(signedSettledYuan);
      const signedPayableCents = settlementAmountYuanToCents(signedPayableYuan);
      const factSettledCents = ledgerSettlementFacts.reduce(
        (sum, sf) => sum + (sf.effectDirection === "decrease" ? -sf.amountCents : sf.amountCents),
        0n
      );
      const positiveFactSettledCents = factSettledCents > 0n ? factSettledCents : 0n;
      const settledAmountCents = signedSettledCents + positiveFactSettledCents;
      const payableAmountCents = signedPayableCents + positiveFactSettledCents;

      const paidAmountCents = paidByLedger.get(ledgerId) ?? 0n;
      const inTransitAmountCents = inTransitByLedger.get(ledgerId) ?? 0n;

      const isDirectAffiliateContract =
        isDirectPaymentContract(original.contractType) ||
        original.contractType === "generic_contract";

      let lockedSourceType: PaymentPlanAffiliateSourceType;
      let signedSettlementId: string | null = null;
      let affiliateSettlementFactId: string | null = null;
      let ineligibleReason: string | null = null;

      if (ledgerSignedSettlements.length > 0) {
        lockedSourceType = "signed_settlement";
        signedSettlementId = ledgerSignedSettlements[0].id;
      } else if (ledgerSettlementFacts.length > 0) {
        lockedSourceType = "affiliate_settlement_fact";
        affiliateSettlementFactId = ledgerSettlementFacts[0].id;
      } else if (isDirectAffiliateContract) {
        lockedSourceType = "affiliate_direct_payment";
      } else {
        // 表外严禁预付款：非直接付款类表外合同无已确认结算时标记不可选
        lockedSourceType = "affiliate_settlement_fact";
        ineligibleReason = "施工企业合同尚无已确认结算（表外严禁预付款）";
      }

      let maxPayableCents = 0n;
      if (lockedSourceType === "affiliate_direct_payment") {
        maxPayableCents = isUncapped
          ? 0n
          : contractAmountCents - paidAmountCents - inTransitAmountCents;
      } else {
        maxPayableCents = payableAmountCents - paidAmountCents - inTransitAmountCents;
      }
      if (maxPayableCents < 0n) maxPayableCents = 0n;

      candidates.push({
        contractSourceKind: "affiliate_fact",
        candidateKey: ledgerId,
        contractId: null,
        contractVersionId: null,
        settlementId: null,
        affiliateContractLedgerId: ledgerId,
        affiliateContractFactId: original.id,
        code: original.externalContractReference,
        name: original.externalContractReference,
        contractTypeKey: original.contractType,
        settlementMode: isDirectAffiliateContract
          ? ("direct_payment" as const)
          : ("settlement_required" as const),
        payeeName: original.counterpartyName,
        lockedSourceType,
        signedSettlementId,
        affiliateSettlementFactId,
        contractAmountCents: contractAmountCents.toString(),
        settledAmountCents: settledAmountCents.toString(),
        payableAmountCents: payableAmountCents.toString(),
        paidAmountCents: paidAmountCents.toString(),
        inTransitAmountCents: inTransitAmountCents.toString(),
        maxPayableCents: maxPayableCents.toString(),
        isUncapped,
        requiresMatterAndExplanation: lockedSourceType === "affiliate_direct_payment",
        ineligibleReason
      });
    }

    return candidates;
  }
}
