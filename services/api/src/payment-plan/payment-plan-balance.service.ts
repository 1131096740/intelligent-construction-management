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
import { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";

function decimalYuanToCents(value: Prisma.Decimal | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value
    .mul(100)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(0);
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

    const [registeredAccounts, pendingPayments, otherInApprovalItems] = await Promise.all([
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
          remainingWithdrawnCents: null
        },
        select: {
          id: true,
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
      })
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

    for (const payment of pendingPayments) {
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
      affiliateContractSample
    ] = await Promise.all([
        tx.paymentRequest.findMany({
          where: {
            projectId,
            paymentSubjectType: "affiliate",
            status: { in: ["approved_pending_payment", "partially_paid"] },
            remainingWithdrawnCents: null
          },
          select: {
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
        })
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

    if (this.operatingProjection) {
      try {
        const view = await this.operatingProjection.readProjectInTransaction(tx, actorUserId, {
          projectId
        });
        const agg = view.aggregate;
        retainedFundsCents = agg.actualFunds.constructionEnterpriseFundsCents;
        frozenFundsCents = agg.restrictions.constructionEnterpriseFrozenFundsCents;
        necessaryExpenseReserveCents = agg.restrictions.necessaryExpenseReserveCents;
        disputedFundsCents = agg.restrictions.projectDisputedFundsCents;
        isDataIncomplete =
          (agg.evidence?.gapFactCount ?? 0) > 0 || (agg.integrity?.notices?.length ?? 0) > 0;
      } catch {
        isDataIncomplete = true;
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
      incompleteNotice: isDataIncomplete ? "资料待补充，仅含已确认口径" : null
    };
  }
}
