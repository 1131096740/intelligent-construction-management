import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  canPerform,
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
import {
  orderConfirmedSignedSettlements,
  settlementAmountYuanToCents
} from "../payment/signed-settlement-payment-capacity";
import { SETTLEMENT_CAPACITY_PAYMENT_STATUSES } from "../payment/settlement-payment-capacity";
import { SETTLEMENT_PAYMENT_CONTRACT_TYPES } from "../payment/payment-request-common";
import { PaymentPlanBalanceService } from "./payment-plan-balance.service";
import { previewPaymentPlanApprovalRoles } from "./payment-plan-approval-nodes";

const Decimal = Prisma.Decimal.clone({ precision: 50 });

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
}): bigint {
  if (
    !SETTLEMENT_CAPACITY_PAYMENT_STATUSES.includes(
      row.status as (typeof SETTLEMENT_CAPACITY_PAYMENT_STATUSES)[number]
    )
  ) {
    return 0n;
  }
  const target = row.approvedAmountCents ?? row.requestedAmountCents;
  const withdrawn = row.remainingWithdrawnCents ?? 0n;
  const rem = target - row.paidAmountCents - withdrawn;
  return rem > 0n ? rem : 0n;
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
        ourCompanyCandidates,
        affiliateCandidates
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
        this.loadOurCompanyCandidatesBatch(tx, project.id, input.excludePlanId),
        hideAffiliateSection
          ? Promise.resolve<PaymentPlanAffiliateCandidate[]>([])
          : this.loadAffiliateCandidatesBatch(tx, project.id, input.excludePlanId)
      ]);

      return {
        project: {
          id: project.id,
          name: project.name,
          contractingMode: project.contractingMode,
          hideAffiliateSection
        },
        payerAccounts,
        ourCompanyCandidates,
        affiliateCandidates,
        balancePreview,
        approvalRolePreview
      };
    });
  }

  private async loadOurCompanyCandidatesBatch(
    tx: Prisma.TransactionClient,
    projectId: string,
    excludePlanId?: string
  ): Promise<PaymentPlanOurCompanyCandidate[]> {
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
    if (contracts.length === 0) return [];

    const contractIds = contracts.map((c) => c.id);

    const [
      effectiveVersions,
      paymentTermsVersions,
      signedSettlements,
      legacySettlements,
      paymentRequests,
      signedChanges,
      takeovers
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
          signingSubjectType: true,
          companyEntityIdSnapshot: true,
          amountCents: true,
          amountYuan: true,
          amountLimitType: true,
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
          contractKind: "inside",
          contractId: { in: contractIds },
          state: "confirmed"
        },
        select: {
          id: true,
          contractId: true,
          number: true,
          amountYuan: true,
          confirmationNo: true,
          reviewedAt: true
        }
      }),
      tx.settlement.findMany({
        where: {
          projectId,
          contractId: { in: contractIds },
          status: { in: ["effective", "partially_paid", "paid"] },
          sourceTakeoverId: null,
          NOT: { sourceType: "historical_takeover" }
        },
        orderBy: [{ updatedAt: "desc" }],
        select: {
          id: true,
          code: true,
          contractId: true,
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
          paymentSubjectType: "our_company",
          status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] },
          ...(excludePlanId ? { NOT: { paymentPlanId: excludePlanId, status: "approval_pending" } } : {})
        },
        select: {
          contractId: true,
          status: true,
          sourceType: true,
          requestedAmountCents: true,
          approvedAmountCents: true,
          paidAmountCents: true,
          remainingWithdrawnCents: true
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
          lifecycleStatus: true,
          historicalSettledCents: true,
          historicalPaidCents: true,
          historicalProxyPaidCents: true
        }
      })
    ]);

    // Index latest effective version per contract (filter signingSubjectType === "our_company")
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

    const legacySettlementsByContract = new Map<string, typeof legacySettlements>();
    for (const ls of legacySettlements) {
      const list = legacySettlementsByContract.get(ls.contractId) ?? [];
      list.push(ls);
      legacySettlementsByContract.set(ls.contractId, list);
    }

    const requestsByContract = new Map<string, typeof paymentRequests>();
    for (const pr of paymentRequests) {
      if (!pr.contractId) continue;
      const list = requestsByContract.get(pr.contractId) ?? [];
      list.push(pr);
      requestsByContract.set(pr.contractId, list);
    }

    const signedChangesByContract = new Map<string, typeof signedChanges>();
    for (const sc of signedChanges) {
      const list = signedChangesByContract.get(sc.contractId) ?? [];
      list.push(sc);
      signedChangesByContract.set(sc.contractId, list);
    }

    const takeoverByVersionId = new Map<string, (typeof takeovers)[number]>();
    for (const t of takeovers) {
      takeoverByVersionId.set(t.contractVersionId, t);
    }

    const candidates: PaymentPlanOurCompanyCandidate[] = [];

    for (const contract of contracts) {
      const version = versionByContractId.get(contract.id);
      if (!version || version.signingSubjectType !== "our_company") continue;

      const terms = termsByVersionId.get(version.id);
      const changes = signedChangesByContract.get(contract.id) ?? [];
      const takeover = takeoverByVersionId.get(version.id);
      const contractSignedSettlements = orderConfirmedSignedSettlements(
        signedSettlementsByContract.get(contract.id) ?? []
      );
      const contractLegacySettlements = legacySettlementsByContract.get(contract.id) ?? [];
      const contractRequests = requestsByContract.get(contract.id) ?? [];

      // Effective contract amount (including approved signed changes)
      let baseAmountCents =
        version.amountYuan !== null && version.amountYuan !== undefined
          ? decimalYuanToCents(version.amountYuan)
          : (version.amountCents ?? 0n);

      const latestChangeWithEffective = changes.find((c) => c.effectiveAmountYuan !== null);
      if (latestChangeWithEffective?.effectiveAmountYuan) {
        baseAmountCents = decimalYuanToCents(latestChangeWithEffective.effectiveAmountYuan);
      } else if (changes.length > 0) {
        const deltaYuan = changes.reduce(
          (sum, c) => sum.plus(c.amountDeltaYuan),
          new Decimal(0)
        );
        baseAmountCents += decimalYuanToCents(deltaYuan);
      }
      if (baseAmountCents < 0n) baseAmountCents = 0n;

      const isUncapped = version.amountLimitType === "uncapped";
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

      // Historical takeover readiness & balances
      let ineligibleReason: string | null = null;
      if (
        version.companyEntityIdSnapshot &&
        !activeCompanyIds.has(version.companyEntityIdSnapshot)
      ) {
        ineligibleReason = "该合同签约我方公司已停用，不能发起资金计划";
      } else if (takeover && takeover.takeoverStatus !== "confirmed") {
        ineligibleReason = "历史接管合同尚未完成接管确认，暂不可纳入资金计划";
      }

      const historicalSettledCents =
        takeover?.takeoverStatus === "confirmed" ? takeover.historicalSettledCents : 0n;
      const historicalPaidCents =
        takeover?.takeoverStatus === "confirmed"
          ? takeover.historicalPaidCents + takeover.historicalProxyPaidCents
          : 0n;

      const systemLegacySettlements = contractLegacySettlements.filter(
        (ls) =>
          ls.sourceType !== "historical_takeover" &&
          !ls.sourceTakeoverId &&
          !(typeof ls.code === "string" && ls.code.startsWith("HT-OPEN-"))
      );
      const seenSettlementCodes = new Set<string>();
      let legacyGrossSettledCents = 0n;
      let legacyPayableCents = 0n;
      for (const ls of systemLegacySettlements) {
        const code = ls.code?.trim();
        if (code) seenSettlementCodes.add(code);
        const payable = ls.payableAmountCents;
        const gross = ls.amountCents ?? payable;
        legacyGrossSettledCents += gross;
        legacyPayableCents += payable;
      }
      let signedSettledCents = 0n;
      for (const ss of contractSignedSettlements) {
        const code =
          ss.number?.trim() || `YSJS-${ss.confirmationNo?.toString() ?? ss.id.slice(0, 6)}`;
        if (seenSettlementCodes.has(code)) continue;
        seenSettlementCodes.add(code);
        signedSettledCents += ss.amountYuan ? settlementAmountYuanToCents(ss.amountYuan) : 0n;
      }
      const settledAmountCents =
        historicalSettledCents + legacyGrossSettledCents + signedSettledCents;
      const payableAmountCents =
        historicalSettledCents + legacyPayableCents + signedSettledCents;

      const paidFromRequestsCents = contractRequests.reduce(
        (sum, pr) => sum + pr.paidAmountCents,
        0n
      );
      const paidAmountCents = paidFromRequestsCents + historicalPaidCents;

      const inTransitAmountCents = contractRequests.reduce(
        (sum, pr) => sum + requestOccupiedCents(pr),
        0n
      );

      // Determine allowed source types & default source type
      const isDirectPaymentMode =
        version.settlementMode === "direct_payment" ||
        (contract.contractTypeKey === "generic_contract" &&
          version.settlementMode !== "settlement_required");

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
      } else if (SETTLEMENT_PAYMENT_CONTRACT_TYPES.has(contract.contractTypeKey ?? "") || version.settlementMode === "settlement_required") {
        if (contractSignedSettlements.length > 0) {
          allowedSourceTypes.push("signed_settlement", "contract_advance");
          defaultSourceType = "signed_settlement";
          const latest = contractSignedSettlements[0];
          latestSettlementSummary = {
            id: latest.id,
            code: latest.number ?? null,
            confirmedAt: latest.reviewedAt ? latest.reviewedAt.toISOString() : null
          };
        } else if (systemLegacySettlements.length > 0) {
          allowedSourceTypes.push("settlement", "contract_advance");
          defaultSourceType = "settlement";
          const latest = systemLegacySettlements[0];
          latestSettlementSummary = {
            id: latest.id,
            code: latest.code ?? null,
            confirmedAt: latest.updatedAt ? latest.updatedAt.toISOString() : null
          };
        } else {
          allowedSourceTypes.push("contract_advance");
          defaultSourceType = "contract_advance";
        }
      } else {
        allowedSourceTypes.push("contract_due");
        defaultSourceType = "contract_due";
      }

      // Compute maxPayableCents based on defaultSourceType
      let maxPayableCents = 0n;
      if (defaultSourceType === "signed_settlement" || defaultSourceType === "settlement") {
        maxPayableCents = payableAmountCents - paidAmountCents - inTransitAmountCents;
      } else if (!isUncapped) {
        maxPayableCents = baseAmountCents - paidAmountCents - inTransitAmountCents;
      } else {
        // Uncapped direct payment / advance has no fixed contract cap
        maxPayableCents = 0n;
      }
      if (maxPayableCents < 0n) maxPayableCents = 0n;

      const defaultPayerAccountScopeKey =
        version.companyEntityIdSnapshot && activeCompanyIds.has(version.companyEntityIdSnapshot)
          ? `company:${version.companyEntityIdSnapshot}`
          : null;

      candidates.push({
        contractId: contract.id,
        contractVersionId: version.id,
        code: contract.code ?? contract.id,
        name: contract.name,
        contractTypeKey: contract.contractTypeKey ?? "other",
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
        advance30PercentLimitCents,
        latestSettlementSummary,
        paymentAgreementText,
        requiresMatterAndExplanation:
          defaultSourceType === "contract_due" || defaultSourceType === "contract_advance",
        ineligibleReason
      });
    }

    return candidates;
  }

  private async loadAffiliateCandidatesBatch(
    tx: Prisma.TransactionClient,
    projectId: string,
    excludePlanId?: string
  ): Promise<PaymentPlanAffiliateCandidate[]> {
    const [contractFacts, settlementFacts, signedSettlements, paymentFacts, activeRequests] =
      await Promise.all([
        tx.projectAffiliateContractFact.findMany({
          where: {
            projectId,
            status: "confirmed"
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
            remainingWithdrawnCents: true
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
      const original = facts.find((f) => f.entryKind === "original") ?? facts[0];
      if (!original) continue;

      let contractAmountCents = 0n;
      const isUncapped = original.amountNature === "uncapped";
      if (!isUncapped) {
        for (const f of facts) {
          if (f.amountCents === null) continue;
          contractAmountCents += f.effectDirection === "decrease" ? -f.amountCents : f.amountCents;
        }
        if (contractAmountCents < 0n) contractAmountCents = 0n;
      }

      const ledgerSignedSettlements = orderConfirmedSignedSettlements(
        signedSettlementsByLedger.get(ledgerId) ?? []
      );
      const ledgerSettlementFacts = settlementsByLedger.get(ledgerId) ?? [];

      const signedSettledCents = ledgerSignedSettlements.reduce(
        (sum, ss) => sum + (ss.amountYuan ? settlementAmountYuanToCents(ss.amountYuan) : 0n),
        0n
      );
      const factSettledCents = ledgerSettlementFacts.reduce(
        (sum, sf) => sum + (sf.effectDirection === "decrease" ? -sf.amountCents : sf.amountCents),
        0n
      );
      const settledAmountCents = signedSettledCents + (factSettledCents > 0n ? factSettledCents : 0n);

      const paidAmountCents = paidByLedger.get(ledgerId) ?? 0n;
      const inTransitAmountCents = inTransitByLedger.get(ledgerId) ?? 0n;

      const isDirectPaymentContract =
        original.contractType === "general_direct_payment" ||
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
      } else if (isDirectPaymentContract) {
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
        maxPayableCents = settledAmountCents - paidAmountCents - inTransitAmountCents;
      }
      if (maxPayableCents < 0n) maxPayableCents = 0n;

      candidates.push({
        affiliateContractLedgerId: ledgerId,
        affiliateContractFactId: original.id,
        code: original.externalContractReference,
        name: original.externalContractReference,
        contractTypeKey: original.contractType,
        payeeName: original.counterpartyName,
        lockedSourceType,
        signedSettlementId,
        affiliateSettlementFactId,
        contractAmountCents: contractAmountCents.toString(),
        settledAmountCents: settledAmountCents.toString(),
        paidAmountCents: paidAmountCents.toString(),
        inTransitAmountCents: inTransitAmountCents.toString(),
        maxPayableCents: maxPayableCents.toString(),
        requiresMatterAndExplanation: lockedSourceType === "affiliate_direct_payment",
        ineligibleReason
      });
    }

    return candidates;
  }
}
