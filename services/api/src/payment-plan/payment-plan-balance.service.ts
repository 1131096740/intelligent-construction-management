import { Injectable, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  resolvePaymentPlanBalanceVisibility,
  type PaymentPlanAccountBalanceItem,
  type PaymentPlanAffiliateFundsPreview,
  type PaymentPlanBalancePreview,
  type PaymentPlanBalanceVisibility,
  type PaymentPlanPayerAccountOption,
  type RoleKey
} from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { readHistoricalAffiliateOpeningPaid } from "../project/project-construction-enterprise-paid";

function decimalYuanToCents(value: Prisma.Decimal | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value
    .mul(100)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(0);
}

function decimalYuanToCentsBigInt(value: Prisma.Decimal | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  return BigInt(
    value
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toFixed(0)
  );
}

@Injectable()
export class PaymentPlanBalanceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly operatingProjection?: OperatingProjectionService
  ) {}

  async listActivePayerAccounts(
    tx: Prisma.TransactionClient
  ): Promise<PaymentPlanPayerAccountOption[]> {
    const companies = await tx.companyEntity.findMany({
      where: { isActive: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true, isActive: true }
    });

    const options: PaymentPlanPayerAccountOption[] = companies.map((company) => ({
      scopeKey: `company:${company.id}`,
      name: company.name,
      kind: "company",
      companyEntityId: company.id,
      active: true
    }));

    options.push({
      scopeKey: "public_cash",
      name: "公共现金账户",
      kind: "public_cash",
      companyEntityId: null,
      active: true
    });

    return options;
  }

  async getBalancePreview(input: {
    projectId: string;
    actorUserId: string;
    effectiveRoleKeys: readonly RoleKey[];
    excludePlanId?: string;
    contractingMode?: string;
  }): Promise<PaymentPlanBalancePreview> {
    const visibility = resolvePaymentPlanBalanceVisibility(input.effectiveRoleKeys);
    if (visibility === "hidden") {
      return {
        balanceVisibility: "hidden",
        accountBalances: null,
        affiliateFunds: null
      };
    }

    return runReadOnlyTransaction(this.prisma, (tx) =>
      this.computeBalancePreviewInTx(tx, {
        projectId: input.projectId,
        actorUserId: input.actorUserId,
        visibility,
        excludePlanId: input.excludePlanId,
        contractingMode: input.contractingMode
      })
    );
  }

  async computeBalancePreviewInTx(
    tx: Prisma.TransactionClient,
    input: {
      projectId: string;
      actorUserId: string;
      visibility: PaymentPlanBalanceVisibility;
      excludePlanId?: string;
      contractingMode?: string;
    }
  ): Promise<PaymentPlanBalancePreview> {
    if (input.visibility === "hidden") {
      return {
        balanceVisibility: "hidden",
        accountBalances: null,
        affiliateFunds: null
      };
    }

    let contractingMode = input.contractingMode;
    if (!contractingMode) {
      const project = await tx.project.findUnique({
        where: { id: input.projectId },
        select: { contractingMode: true }
      });
      contractingMode = project?.contractingMode ?? "unconfigured";
    }
    const hideAffiliateSection = contractingMode === "self_operated";

    const [accountBalances, affiliateFunds] = await Promise.all([
      input.visibility === "full"
        ? this.loadOurCompanyAccountBalances(tx, input.excludePlanId)
        : Promise.resolve(null),
      hideAffiliateSection
        ? Promise.resolve(null)
        : this.loadAffiliateFundsPreview(tx, input.projectId, input.actorUserId, input.excludePlanId)
    ]);

    return {
      balanceVisibility: input.visibility,
      accountBalances,
      affiliateFunds
    };
  }

  /**
   * 仅用于终审通过瞬间记录内部审计快照（严禁直接返回给无权角色）。
   */
  async captureInternalAuditBalanceSnapshot(
    tx: Prisma.TransactionClient,
    input: {
      projectId: string;
      actorUserId: string;
      contractingMode: string;
      excludePlanId?: string;
    }
  ): Promise<PaymentPlanBalancePreview> {
    return this.computeBalancePreviewInTx(tx, {
      projectId: input.projectId,
      actorUserId: input.actorUserId,
      visibility: "full",
      contractingMode: input.contractingMode,
      excludePlanId: input.excludePlanId
    });
  }

  private async loadOurCompanyAccountBalances(
    tx: Prisma.TransactionClient,
    excludePlanId?: string
  ): Promise<PaymentPlanAccountBalanceItem[]> {
    const payerAccounts = await this.listActivePayerAccounts(tx);
    const scopeKeys = payerAccounts.map((a) => a.scopeKey);

    const [
      registeredAccounts,
      pendingPayments,
      otherInApprovalItems,
      pendingSpotPayments,
      pendingExpenseClaims,
      pendingPrincipalReturns,
      pendingOutboundLoans,
      pendingCompanyTransfers,
      pendingRegisteredTransfers,
      pendingTemporaryAdvances
    ] = await Promise.all([
      tx.registeredFundAccount.findMany({
        where: { scopeKey: { in: scopeKeys } },
        include: {
          registrations: {
            where: { status: { in: ["confirmed", "pending_review"] } },
            orderBy: [{ version: "desc" }],
            include: { sources: true }
          }
        }
      }),
      tx.paymentRequest.findMany({
        where: {
          status: { in: ["approved_pending_payment", "partially_paid"] },
          paymentSubjectType: "our_company",
          remainingWithdrawnCents: null,
          ...(excludePlanId
            ? {
                OR: [
                  { paymentPlanId: null },
                  { paymentPlanId: { not: excludePlanId } }
                ]
              }
            : {})
        },
        select: {
          id: true,
          paymentPlanId: true,
          approvedAmountCents: true,
          requestedAmountCents: true,
          paidAmountCents: true,
          contractVersionId: true,
          paymentPlanItem: {
            select: { plannedPayerAccountScopeKey: true }
          }
        }
      }),
      tx.paymentPlanItem.findMany({
        where: {
          paymentSubjectType: "our_company",
          paymentPlan: {
            status: "in_approval",
            ...(excludePlanId ? { id: { not: excludePlanId } } : {})
          }
        },
        select: {
          plannedPayerAccountScopeKey: true,
          requestedAmountCents: true
        }
      }),
      typeof tx.spotProcurementPayment?.findMany === "function"
        ? tx.spotProcurementPayment.findMany({
            where: {
              invalidatedAt: null,
              status: { in: ["approved_pending_payment", "partially_paid"] }
            },
            select: {
              payerAccountKind: true,
              payerCompanyEntityId: true,
              companyPaymentAmountCents: true,
              canceledCompanyPaymentAmountCents: true,
              paidAmountCents: true
            }
          })
        : Promise.resolve([]),
      typeof tx.expenseClaim?.findMany === "function"
        ? tx.expenseClaim.findMany({
            where: {
              voidedAt: null,
              closedShortAt: null,
              OR: [
                {
                  claimType: { in: ["reimbursement", "incidental_expense"] },
                  status: { in: ["approved_pending_payment", "partially_paid"] }
                },
                {
                  claimType: "loan",
                  status: { in: ["approved_pending_disbursement", "partially_disbursed"] }
                }
              ]
            },
            select: {
              claimType: true,
              paymentSubject: true,
              loanFundingChannel: true,
              paymentSubjectCompanyEntityId: true,
              companyEntityId: true,
              requestedAmountCents: true,
              companyPayableAmountCents: true,
              fundedAmountCents: true,
              voidedRemainingAmountCents: true
            }
          })
        : Promise.resolve([]),
      typeof tx.registeredPrincipalReturnApplication?.findMany === "function"
        ? tx.registeredPrincipalReturnApplication.findMany({
            where: {
              status: { in: ["approved", "partially_paid"] }
            },
            select: {
              requestedYuan: true,
              approvedYuan: true,
              paidYuan: true,
              payments: {
                where: { status: "confirmed", reversedAt: null },
                orderBy: { createdAt: "desc" },
                take: 1,
                select: { scopeKey: true }
              }
            }
          })
        : Promise.resolve([]),
      typeof tx.outboundLoan?.findMany === "function"
        ? tx.outboundLoan.findMany({
            where: {
              status: { in: ["approved_pending_disbursement", "partially_disbursed"] },
              closedShortAt: null
            },
            select: {
              scopeKey: true,
              fundingChannel: true,
              preferredFundingChannel: true,
              companyEntityId: true,
              amountYuan: true,
              disbursedYuan: true,
              voidedRemainingYuan: true
            }
          })
        : Promise.resolve([]),
      typeof tx.companyTransfer?.findMany === "function"
        ? tx.companyTransfer.findMany({
            where: {
              status: "approved"
            },
            select: {
              sourceCompanyId: true,
              amountCents: true,
              voidedRemainingAmountCents: true,
              registeredExecutions: {
                where: { status: "confirmed", reversedAt: null },
                select: { amountCents: true }
              }
            }
          })
        : Promise.resolve([]),
      typeof tx.registeredFundTransfer?.findMany === "function"
        ? tx.registeredFundTransfer.findMany({
            where: {
              status: "pending"
            },
            select: {
              amountYuan: true,
              sourceAccount: {
                select: { scopeKey: true }
              }
            }
          })
        : Promise.resolve([]),
      typeof tx.temporaryContractAdvance?.findMany === "function"
        ? tx.temporaryContractAdvance.findMany({
            where: {
              status: { in: ["approved_pending_payment", "partially_paid"] },
              closedShortAt: null
            },
            select: {
              payerCompanyEntityId: true,
              requestedAmountCents: true,
              approvedAmountCents: true,
              paidAmountCents: true,
              voidedRemainingAmountCents: true
            }
          })
        : Promise.resolve([])
    ]);

    const standaloneVersionIds = [
      ...new Set(
        pendingPayments
          .filter((p) => !p.paymentPlanItem?.plannedPayerAccountScopeKey && p.contractVersionId)
          .map((p) => p.contractVersionId!)
      )
    ];

    const standaloneVersions =
      standaloneVersionIds.length > 0
        ? await tx.contractVersion.findMany({
            where: { id: { in: standaloneVersionIds } },
            select: { id: true, companyEntityIdSnapshot: true }
          })
        : [];
    const companyIdByVersionId = new Map(
      standaloneVersions.map((v) => [v.id, v.companyEntityIdSnapshot])
    );

    const existingApprovedPendingByScope = new Map<string, bigint>();
    const standaloneAttributedScopes = new Set<string>();
    const nonContractAttributedScopes = new Set<string>();
    let unattributedNonContractPendingCents = 0n;

    const addNonContractPending = (scopeKey: string | null, remaining: bigint) => {
      if (remaining <= 0n) return;
      if (!scopeKey) {
        unattributedNonContractPendingCents += remaining;
        return;
      }
      nonContractAttributedScopes.add(scopeKey);
      existingApprovedPendingByScope.set(
        scopeKey,
        (existingApprovedPendingByScope.get(scopeKey) ?? 0n) + remaining
      );
    };

    for (const payment of pendingPayments) {
      if (excludePlanId && payment.paymentPlanId === excludePlanId) continue;
      const target = payment.approvedAmountCents ?? payment.requestedAmountCents;
      const remaining = target - payment.paidAmountCents;
      if (remaining <= 0n) continue;

      let scopeKey = payment.paymentPlanItem?.plannedPayerAccountScopeKey ?? null;
      if (!scopeKey && payment.contractVersionId) {
        const companyId = companyIdByVersionId.get(payment.contractVersionId);
        if (companyId) {
          scopeKey = `company:${companyId}`;
          standaloneAttributedScopes.add(scopeKey);
        }
      }
      if (!scopeKey) continue;
      existingApprovedPendingByScope.set(
        scopeKey,
        (existingApprovedPendingByScope.get(scopeKey) ?? 0n) + remaining
      );
    }

    for (const spot of pendingSpotPayments) {
      const remaining =
        spot.companyPaymentAmountCents -
        spot.canceledCompanyPaymentAmountCents -
        spot.paidAmountCents;
      const scopeKey =
        spot.payerAccountKind === "public_cash"
          ? "public_cash"
          : spot.payerCompanyEntityId
            ? `company:${spot.payerCompanyEntityId}`
            : null;
      addNonContractPending(scopeKey, remaining);
    }

    for (const claim of pendingExpenseClaims) {
      const target =
        claim.claimType === "loan" ? claim.requestedAmountCents : claim.companyPayableAmountCents;
      const voided = claim.voidedRemainingAmountCents ?? 0n;
      const remaining = target - voided - claim.fundedAmountCents;
      const isPublicCash =
        claim.claimType === "loan"
          ? claim.loanFundingChannel === "public_cash"
          : claim.paymentSubject === "public_cash";
      const companyId = claim.paymentSubjectCompanyEntityId ?? claim.companyEntityId;
      const scopeKey = isPublicCash
        ? "public_cash"
        : companyId
          ? `company:${companyId}`
          : null;
      addNonContractPending(scopeKey, remaining);
    }

    for (const app of pendingPrincipalReturns) {
      const target = decimalYuanToCentsBigInt(app.approvedYuan ?? app.requestedYuan);
      const paid = decimalYuanToCentsBigInt(app.paidYuan);
      const remaining = target - paid;
      const scopeKey = app.payments?.[0]?.scopeKey ?? null;
      addNonContractPending(scopeKey, remaining);
    }

    for (const loan of pendingOutboundLoans) {
      const remaining =
        decimalYuanToCentsBigInt(loan.amountYuan) -
        decimalYuanToCentsBigInt(loan.voidedRemainingYuan) -
        decimalYuanToCentsBigInt(loan.disbursedYuan);
      const channel = loan.fundingChannel ?? loan.preferredFundingChannel;
      const scopeKey =
        loan.scopeKey ||
        (channel === "public_cash"
          ? "public_cash"
          : loan.companyEntityId
            ? `company:${loan.companyEntityId}`
            : null);
      addNonContractPending(scopeKey, remaining);
    }

    for (const transfer of pendingCompanyTransfers) {
      const executed = (transfer.registeredExecutions ?? []).reduce(
        (sum, ex) => sum + ex.amountCents,
        0n
      );
      const voided = transfer.voidedRemainingAmountCents ?? 0n;
      const remaining = transfer.amountCents - voided - executed;
      const scopeKey = transfer.sourceCompanyId ? `company:${transfer.sourceCompanyId}` : null;
      addNonContractPending(scopeKey, remaining);
    }

    for (const transfer of pendingRegisteredTransfers) {
      const remaining = decimalYuanToCentsBigInt(transfer.amountYuan);
      const scopeKey = transfer.sourceAccount?.scopeKey ?? null;
      addNonContractPending(scopeKey, remaining);
    }

    for (const advance of pendingTemporaryAdvances) {
      const target = advance.approvedAmountCents ?? advance.requestedAmountCents;
      const voided = advance.voidedRemainingAmountCents ?? 0n;
      const remaining = target - voided - advance.paidAmountCents;
      const scopeKey = advance.payerCompanyEntityId
        ? `company:${advance.payerCompanyEntityId}`
        : null;
      addNonContractPending(scopeKey, remaining);
    }

    const otherInApprovalByScope = new Map<string, bigint>();
    for (const item of otherInApprovalItems) {
      if (!item.plannedPayerAccountScopeKey) continue;
      otherInApprovalByScope.set(
        item.plannedPayerAccountScopeKey,
        (otherInApprovalByScope.get(item.plannedPayerAccountScopeKey) ?? 0n) +
          item.requestedAmountCents
      );
    }

    const accountByScope = new Map(registeredAccounts.map((acc) => [acc.scopeKey, acc]));
    const items: PaymentPlanAccountBalanceItem[] = [];

    for (const option of payerAccounts) {
      const account = accountByScope.get(option.scopeKey);
      const registrations = account?.registrations ?? [];
      const hasPendingReview = registrations.some((r) => r.status === "pending_review");
      const currentConfirmed = registrations.find((r) => r.status === "confirmed") ?? null;

      let currentBalanceCents: string | null = null;
      let asOfDate: string | null = currentConfirmed?.asOfDate ?? null;

      if (currentConfirmed) {
        const available = await availableRegisteredBalance(tx, currentConfirmed);
        if (available.balanceYuan !== null) {
          currentBalanceCents = decimalYuanToCents(available.balanceYuan);
        }
        asOfDate = available.asOfDate ?? currentConfirmed.asOfDate ?? null;
      }

      const balanceStatus = currentBalanceCents === null ? "unknown" : "known";
      const existingApprovedPendingCents = (
        existingApprovedPendingByScope.get(option.scopeKey) ?? 0n
      ).toString();
      const otherInApprovalPlansCents = (
        otherInApprovalByScope.get(option.scopeKey) ?? 0n
      ).toString();

      const caliberNotes: string[] = [];
      if (standaloneAttributedScopes.has(option.scopeKey)) {
        caliberNotes.push("含单笔已批待付按签约我方公司归集口径");
      }
      if (nonContractAttributedScopes.has(option.scopeKey)) {
        caliberNotes.push("含零采/报销/员工借款/还本/出借/互转/暂付款已批待付");
      }
      if (unattributedNonContractPendingCents > 0n) {
        caliberNotes.push(
          `另有未指定出款账户的非合同已批待付 ¥${formatMoneyCentsAsYuan(unattributedNonContractPendingCents)}`
        );
      }
      if (hasPendingReview) {
        caliberNotes.push("存在待财务主管复核的余额更正记录");
      }

      items.push({
        scopeKey: option.scopeKey,
        accountName: option.name,
        kind: option.kind,
        balanceStatus,
        hasPendingReview,
        asOfDate,
        currentBalanceCents,
        existingApprovedPendingCents,
        otherInApprovalPlansCents,
        caliberNote: caliberNotes.length > 0 ? caliberNotes.join("；") : null
      });
    }

    return items;
  }

  private async loadAffiliateFundsPreview(
    tx: Prisma.TransactionClient,
    projectId: string,
    actorUserId: string,
    excludePlanId?: string
  ): Promise<PaymentPlanAffiliateFundsPreview> {
    const [
      pendingAffiliatePayments,
      otherInApprovalAffiliateItems,
      affiliateContractSample,
      historicalAffiliateOpeningPaid
    ] = await Promise.all([
        tx.paymentRequest.findMany({
          where: {
            projectId,
            paymentSubjectType: "affiliate",
            status: { in: ["approved_pending_payment", "partially_paid"] },
            remainingWithdrawnCents: null,
            ...(excludePlanId
              ? {
                  OR: [
                    { paymentPlanId: null },
                    { paymentPlanId: { not: excludePlanId } }
                  ]
                }
              : {})
          },
          select: {
            paymentPlanId: true,
            approvedAmountCents: true,
            requestedAmountCents: true,
            paidAmountCents: true
          }
        }),
        tx.paymentPlanItem.findMany({
          where: {
            paymentSubjectType: "affiliate",
            paymentPlan: {
              projectId,
              status: "in_approval",
              ...(excludePlanId ? { id: { not: excludePlanId } } : {})
            }
          },
          select: { requestedAmountCents: true }
        }),
        tx.projectAffiliateContractFact.findFirst({
          where: { projectId, status: "confirmed" },
          orderBy: { createdAt: "desc" },
          select: { affiliateNameSnapshot: true }
        }),
        readHistoricalAffiliateOpeningPaid(tx, projectId, { simpleTakeoverOnly: true })
      ]);

    let constructionEnterpriseName: string | null =
      affiliateContractSample?.affiliateNameSnapshot ?? null;
    if (
      !constructionEnterpriseName &&
      typeof tx.contract?.findMany === "function" &&
      typeof tx.contractVersion?.findFirst === "function"
    ) {
      const projectContracts = await tx.contract.findMany({
        where: { projectId, voidedAt: null },
        select: { id: true }
      });
      if (projectContracts.length > 0) {
        const versionSample = await tx.contractVersion.findFirst({
          where: {
            contractId: { in: projectContracts.map((c) => c.id) },
            status: "effective",
            signingSubjectType: "affiliate",
            affiliateNameSnapshot: { not: null }
          },
          orderBy: { createdAt: "desc" },
          select: { affiliateNameSnapshot: true }
        });
        constructionEnterpriseName = versionSample?.affiliateNameSnapshot ?? null;
      }
    }

    const existingApprovedPendingCents = pendingAffiliatePayments.reduce((sum, p) => {
      if (excludePlanId && p.paymentPlanId === excludePlanId) return sum;
      const rem = (p.approvedAmountCents ?? p.requestedAmountCents) - p.paidAmountCents;
      return rem > 0n ? sum + rem : sum;
    }, 0n);

    const otherInApprovalPlansCents = otherInApprovalAffiliateItems.reduce(
      (sum, item) => sum + item.requestedAmountCents,
      0n
    );

    let retainedFundsCents: string | null = null;
    let frozenFundsCents = "0";
    let necessaryExpenseReserveCents = "0";
    let disputedFundsCents = "0";
    let isDataIncomplete = false;
    let projectionFailed = false;

    if (this.operatingProjection) {
      try {
        const view = await this.operatingProjection.readProjectInTransaction(tx, actorUserId, {
          projectId
        });
        const agg = view.aggregate;
        retainedFundsCents = (
          BigInt(agg.actualFunds.constructionEnterpriseFundsCents) -
          historicalAffiliateOpeningPaid.totalCents
        ).toString();
        frozenFundsCents = agg.restrictions.constructionEnterpriseFrozenFundsCents;
        necessaryExpenseReserveCents = agg.restrictions.necessaryExpenseReserveCents;
        disputedFundsCents = agg.restrictions.projectDisputedFundsCents;
        isDataIncomplete =
          (agg.evidence?.gapFactCount ?? 0) > 0 || (agg.integrity?.notices?.length ?? 0) > 0;
      } catch {
        isDataIncomplete = true;
        projectionFailed = true;
      }
    } else {
      isDataIncomplete = true;
    }

    return {
      constructionEnterpriseName,
      retainedFundsCents,
      frozenFundsCents,
      necessaryExpenseReserveCents,
      disputedFundsCents,
      existingApprovedPendingCents: existingApprovedPendingCents.toString(),
      otherInApprovalPlansCents: otherInApprovalPlansCents.toString(),
      isDataIncomplete,
      incompleteNotice: projectionFailed
        ? "留存及锁死资金暂未读取，待核实"
        : isDataIncomplete
          ? "资料待补充，仅含已确认口径"
          : null
    };
  }
}
