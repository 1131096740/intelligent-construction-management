import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import {
  chinaDateOnly,
  MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
  MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
  validateBatchPayeeCompatibility
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import { PrismaService } from "../database/prisma.service";
import { translateProjectOperatingSerializationConflict } from "../project/project-operating-constraint";
import { acquireFileBusinessBindingTransactionLock } from "../file/file-business-binding";
import { FileService } from "../file/file.service";
import {
  appendRegisteredOperationalPaymentBatch,
  type OperationalOpeningTreatment,
  type OperationalPaymentBatchSettledMeta,
  type OperationalPaymentResult
} from "../fund-account/registered-operational-payment";
import { BankFeeService } from "../fund-account/bank-fee.service";
import {
  assertAttachedBankFeeAccountEligible,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "../fund-account/bank-fee-validation";
import { moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import {
  assertPaymentExecutionAuthority,
  paymentExecutionAuditMetadata,
  resolveCompanyExecutionCapability,
  type PaymentExecutionAuthorityResult
} from "../payment/payment-execution-authority";
import {
  EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
  EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
  resolveExpenseClaimDebtorCompanyId
} from "./expense-claim-operating-source.adapter";
import { ExpenseClaimService } from "./expense-claim.service";
import { expenseCashCostBudgetCents } from "./expense-public-cash-cost-link";
import { recordExpensePublicCashBatchVoucher } from "./expense-public-cash-voucher";
import { projectClaimPaymentCapacity } from "./other-project-payment";
import type {
  PreviewExpenseClaimPaymentBatchDto,
  RecordExpenseClaimPaymentBatchDto
} from "./dto/record-expense-claim-payment-batch.dto";

type LockedClaimRow = {
  id: string;
  code: string;
  claimType: string;
  status: string;
  projectId: string | null;
  companyEntityId: string | null;
  companyEntityNameSnapshot: string | null;
  costBearingCompanySpecified?: boolean;
  costBearingCompanyEntityId?: string | null;
  applicantUserId: string | null;
  applicantNameSnapshot: string;
  applicantPhoneSnapshot: string | null;
  payeeNameSnapshot: string | null;
  payeeAccountNameSnapshot: string | null;
  payeeBankNameSnapshot: string | null;
  payeeBankAccountSnapshot: string | null;
  companyPayableAmountCents: bigint;
  fundedAmountCents: bigint;
  approvedAt: Date | null;
  voidedAt: Date | null;
};

function parseChinaPaidDate(value: string): Date {
  const trimmed = value?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    throw new BadRequestException("付款日期格式须为 YYYY-MM-DD");
  }
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new BadRequestException("付款日期无效");
  }
  return parsed;
}

@Injectable()
export class ExpenseClaimPaymentBatchService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly businessNumbers: BusinessNumberingService,
    private readonly operatingSources: OperatingSourceReplayService,
    private readonly claims: ExpenseClaimService,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly bankFees?: BankFeeService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  async preview(actorUserId: string, input: PreviewExpenseClaimPaymentBatchDto) {
    const claimIds = [...new Set(input.claimIds.map((id) => id.trim()).filter(Boolean))];
    if (
      claimIds.length < MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE ||
      claimIds.length > MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE
    ) {
      throw new BadRequestException(
        `合并实付须选择 ${MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 至 ${MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 张报销单`
      );
    }

    const globalRoles = await this.roles.resolveActiveRoleScopes(actorUserId);
    const cashAccount = globalRoles.includes("comprehensive_director")
      ? await this.prisma.registeredFundAccount.findUnique({
          where: { scopeKey: "public_cash" },
          select: { id: true, publicCashCustody: { select: { currentCustodianId: true } } }
        })
      : null;
    const isCustodian = cashAccount?.publicCashCustody?.currentCustodianId === actorUserId;
    const companyCapability = resolveCompanyExecutionCapability(globalRoles);

    if (input.scopeKey === "public_cash") {
      if (!isCustodian) {
        throw new ForbiddenException("只有当前具名公共现金保管人可以办理公共现金合并实付");
      }
    } else if (input.scopeKey) {
      if (!companyCapability.canExecute) {
        throw new ForbiddenException("只有当前出纳或财务主管（填写代办原因）可以办理公司账户合并实付");
      }
    } else if (!companyCapability.canExecute && !isCustodian) {
      throw new ForbiddenException("当前账号缺少执行合并实付的权限");
    }

    const previewIdempotencyKey = input.idempotencyKey?.trim();
    if (previewIdempotencyKey) {
      const existing = await this.prisma.expenseClaimPaymentBatch?.findUnique({
        where: { idempotencyKey: previewIdempotencyKey },
        select: {
          id: true,
          code: true,
          paidAt: true,
          totalAmountCents: true,
          claimCount: true,
          scopeKey: true,
          accountId: true,
          recordedByUserId: true,
          payeeIdentityKey: true,
          payeeDisplayName: true,
          executions: {
            select: {
              id: true,
              expenseClaimId: true,
              amountCents: true
            },
            orderBy: { expenseClaimId: "asc" }
          }
        }
      });
      if (existing) {
        const canRecover =
          existing.recordedByUserId === actorUserId ||
          globalRoles.includes("finance_staff") ||
          globalRoles.includes("finance_director") ||
          globalRoles.includes("finance_accountant") ||
          (isCustodian && existing.scopeKey === "public_cash");
        if (!canRecover) {
          throw new ForbiddenException("当前账号无权查看该合并实付批次结果");
        }
        return {
          alreadyRecorded: true,
          recordedBatch: {
            id: existing.id,
            code: existing.code,
            paidAt: existing.paidAt.toISOString(),
            totalAmountCents: moneyCentsToApi(existing.totalAmountCents),
            claimCount: existing.claimCount,
            scopeKey: existing.scopeKey,
            accountId: existing.accountId,
            executions: existing.executions.map((exec) => ({
              id: exec.id,
              expenseClaimId: exec.expenseClaimId,
              amountCents: moneyCentsToApi(exec.amountCents)
            }))
          },
          claimCount: existing.claimCount,
          totalAmountCents: moneyCentsToApi(existing.totalAmountCents),
          payeeCompatibility: {
            payeeIdentityKey: existing.payeeIdentityKey,
            effectivePayeeName: existing.payeeDisplayName,
            matchedAccountName: null,
            matchedBankName: null,
            matchedBankAccount: null,
            missingBankAccountCount: 0
          },
          claims: []
        };
      }
    }

    const claims = await this.prisma.expenseClaim.findMany({
      where: { id: { in: claimIds } },
      select: {
        id: true,
        code: true,
        claimType: true,
        status: true,
        projectId: true,
        reason: true,
        companyEntityId: true,
        companyEntityNameSnapshot: true,
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: true,
        applicantUserId: true,
        applicantNameSnapshot: true,
        applicantPhoneSnapshot: true,
        payeeNameSnapshot: true,
        payeeAccountNameSnapshot: true,
        payeeBankNameSnapshot: true,
        payeeBankAccountSnapshot: true,
        requestedAmountCents: true,
        loanOffsetAmountCents: true,
        companyPayableAmountCents: true,
        fundedAmountCents: true,
        approvedAt: true,
        voidedAt: true
      }
    });
    if (claims.length !== claimIds.length) {
      throw new NotFoundException("部分所选报销单不存在，请刷新工作台后重试");
    }

    const claimById = new Map(claims.map((claim) => [claim.id, claim]));
    const orderedClaims = claimIds.map((id) => claimById.get(id)!);

    for (const claim of orderedClaims) {
      if (claim.claimType !== "reimbursement") {
        throw new BadRequestException(`单据 ${claim.code} 不是员工报销单，不能纳入合并实付`);
      }
      if (!["approved_pending_payment", "partially_paid"].includes(claim.status) || !claim.approvedAt || claim.voidedAt) {
        throw new BadRequestException(`报销单 ${claim.code} 当前状态不可登记实付，请刷新后重试`);
      }
      if (!claim.costBearingCompanySpecified && claim.companyEntityId && !claim.companyEntityNameSnapshot?.trim()) {
        throw new ConflictException(`报销单 ${claim.code} 归属待核对，不能使用登记资金账户付款`);
      }
    }

    const compat = validateBatchPayeeCompatibility(orderedClaims);
    if (!compat.ok) {
      throw new BadRequestException(compat.reason);
    }

    const executions = await this.prisma.expenseClaimPaymentExecution.findMany({
      where: { expenseClaimId: { in: claimIds }, status: "confirmed" },
      select: { id: true, expenseClaimId: true }
    });
    const executionIds = executions.map((exec) => exec.id);
    const refunds = executionIds.length
      ? await this.prisma.paymentExecutionRefund.findMany({
          where: {
            executionType: "expense_claim_payment_execution",
            expenseClaimPaymentExecutionId: { in: executionIds }
          },
          select: { expenseClaimPaymentExecutionId: true, amountCents: true }
        })
      : [];
    const execToClaimId = new Map(executions.map((exec) => [exec.id, exec.expenseClaimId]));
    const refundedByClaimId = new Map<string, bigint>();
    for (const refund of refunds) {
      if (!refund.expenseClaimPaymentExecutionId) continue;
      const cid = execToClaimId.get(refund.expenseClaimPaymentExecutionId);
      if (!cid) continue;
      refundedByClaimId.set(cid, (refundedByClaimId.get(cid) ?? 0n) + refund.amountCents);
    }

    const projectIds = [
      ...new Set(orderedClaims.map((claim) => claim.projectId).filter((id): id is string => Boolean(id)))
    ];
    const [projects, cashCostImpacts] = await Promise.all([
      projectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: projectIds } },
            select: { id: true, code: true, name: true }
          })
        : Promise.resolve([]),
      isCustodian && projectIds.length
        ? this.prisma.operatingImpactEntry.findMany({
            where: {
              projectId: { in: projectIds },
              impactKind: "confirmed_cost",
              direction: "increase",
              numericProtocolVersion: { in: [1, 2] },
              fact: {
                sourceType: EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
                sourceBusinessId: { in: claimIds },
                projectId: { in: projectIds },
                entryKind: "original",
                status: "confirmed",
                evidenceLevel: "A",
                isBeforeOperatingLedgerEffectiveDate: false,
                adjustments: { none: { status: "confirmed" } }
              }
            },
            select: {
              id: true,
              description: true,
              amountCents: true,
              amountYuan: true,
              sourceImpactKey: true,
              impactSnapshot: true,
              fact: { select: { sourceBusinessId: true } },
              expensePublicCashCostLinks: { select: { amountCents: true } }
            },
            orderBy: [{ sourceImpactKey: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([])
    ]);

    const projectById = new Map(projects.map((p) => [p.id, p]));
    const costOptionsByClaimId = new Map<
      string,
      Array<{ costImpactId: string; lineNumber?: string; description: string; availableAmountCents: string }>
    >();
    for (const impact of cashCostImpacts) {
      const available =
        expenseCashCostBudgetCents(impact) -
        impact.expensePublicCashCostLinks.reduce((sum, link) => sum + link.amountCents, 0n);
      if (available <= 0n) continue;
      const cid = impact.fact.sourceBusinessId;
      const lineNumber = /^confirmed_cost:(\d+)$/u.exec(impact.sourceImpactKey)?.[1];
      const purpose =
        impact.impactSnapshot &&
        typeof impact.impactSnapshot === "object" &&
        !Array.isArray(impact.impactSnapshot) &&
        typeof impact.impactSnapshot.purpose === "string"
          ? impact.impactSnapshot.purpose
          : null;
      const list = costOptionsByClaimId.get(cid) ?? [];
      list.push({
        costImpactId: impact.id,
        lineNumber,
        description: purpose ?? impact.description ?? "",
        availableAmountCents: available.toString()
      });
      costOptionsByClaimId.set(cid, list);
    }

    let totalAmountCents = 0n;
    const previewClaims = orderedClaims.map((claim) => {
      const refundedCents = refundedByClaimId.get(claim.id) ?? 0n;
      const capacity = projectClaimPaymentCapacity({
        payableCents: claim.companyPayableAmountCents,
        fundedCents: claim.fundedAmountCents,
        refundedCents
      });
      if (capacity.remainingPayableCents <= 0n) {
        throw new BadRequestException(`报销单 ${claim.code} 当前已无待付余额`);
      }
      totalAmountCents += capacity.remainingPayableCents;
      const project = claim.projectId ? (projectById.get(claim.projectId) ?? null) : null;
      return {
        id: claim.id,
        code: claim.code,
        projectId: claim.projectId,
        project,
        reason: claim.reason,
        companyEntityId: claim.companyEntityId,
        companyEntityNameSnapshot: claim.companyEntityNameSnapshot,
        originalDebtorCompanyId: claim.costBearingCompanySpecified
          ? resolveExpenseClaimDebtorCompanyId(claim)
          : claim.companyEntityNameSnapshot?.trim()
            ? claim.companyEntityId
            : null,
        applicantUserId: claim.applicantUserId,
        applicantNameSnapshot: claim.applicantNameSnapshot,
        applicantPhoneSnapshot: claim.applicantPhoneSnapshot,
        payeeNameSnapshot: claim.payeeNameSnapshot,
        payeeAccountNameSnapshot: claim.payeeAccountNameSnapshot,
        payeeBankNameSnapshot: claim.payeeBankNameSnapshot,
        payeeBankAccountSnapshot: claim.payeeBankAccountSnapshot,
        requestedAmountCents: moneyCentsToApi(claim.requestedAmountCents),
        loanOffsetAmountCents: moneyCentsToApi(claim.loanOffsetAmountCents),
        companyPayableAmountCents: moneyCentsToApi(claim.companyPayableAmountCents),
        fundedAmountCents: moneyCentsToApi(claim.fundedAmountCents),
        refundedCents: moneyCentsToApi(refundedCents),
        remainingPayableCents: moneyCentsToApi(capacity.remainingPayableCents),
        status: claim.status,
        cashCostAllocationOptions: costOptionsByClaimId.get(claim.id) ?? []
      };
    });

    return {
      claimCount: previewClaims.length,
      totalAmountCents: moneyCentsToApi(totalAmountCents),
      executionMode:
        input.scopeKey === "public_cash"
          ? ("public_cash_custodian" as const)
          : (companyCapability.executionMode ?? (isCustodian ? ("public_cash_custodian" as const) : null)),
      requiresDirectorProxyReason:
        input.scopeKey === "public_cash" ? false : companyCapability.requiresDirectorProxyReason,
      payeeCompatibility: {
        payeeIdentityKey: compat.payeeIdentityKey,
        effectivePayeeName: compat.effectivePayeeName,
        matchedAccountName: compat.matchedAccountName,
        matchedBankName: compat.matchedBankName,
        matchedBankAccount: compat.matchedBankAccount,
        missingBankAccountCount: compat.missingBankAccountCount
      },
      claims: previewClaims
    };
  }

  async assertCanUploadBatchVoucher(actorUserId: string, scopeKey?: string) {
    const roles = await this.roles.resolveActiveRoleScopes(actorUserId);
    if (scopeKey === "public_cash") {
      if (!roles.includes("comprehensive_director")) {
        throw new ForbiddenException("只有当前具名公共现金保管人可以上传公共现金合并实付凭证");
      }
      const account = await this.prisma.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        select: { publicCashCustody: { select: { currentCustodianId: true } } }
      });
      if (account?.publicCashCustody?.currentCustodianId !== actorUserId) {
        throw new ForbiddenException("只有当前具名公共现金保管人可以上传公共现金合并实付凭证");
      }
      return;
    }
    if (!resolveCompanyExecutionCapability(roles).canExecute) {
      throw new ForbiddenException("只有当前出纳或财务主管可以上传公司账户合并实付凭证");
    }
  }

  async recordBatchPayment(actorUserId: string, input: RecordExpenseClaimPaymentBatchDto) {
    const idempotencyKey = input.idempotencyKey?.trim() ?? "";
    if (!idempotencyKey) {
      throw new BadRequestException("缺少提交防重编号，请刷新页面后重试");
    }
    const voucherFileId = input.voucherFileId?.trim() ?? "";
    if (!voucherFileId) {
      throw new BadRequestException("共同付款凭证必填");
    }
    const paymentMethod = input.paymentMethod?.trim() ?? "";
    if (!paymentMethod) {
      throw new BadRequestException("付款方式必填");
    }
    const paidAt = parseChinaPaidDate(input.paidAt);
    if (paidAt.toISOString().slice(0, 10) > chinaDateOnly(new Date())) {
      throw new BadRequestException("付款日期不能晚于当前时间");
    }
    const note = input.note?.trim() || null;

    const funding = input.registeredFunding;
    const scopeKey = funding?.scopeKey?.trim() ?? "";
    if (!scopeKey || !funding?.expectedRegistrationId) {
      throw new BadRequestException("请选择有效的登记资金账户与余额核对版本");
    }
    const isPublicCash = scopeKey === "public_cash";
    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    assertAttachedBankFeeAccountEligible(scopeKey, bankFeeCents, input.feeSourceAllocations);
    const actorGlobalRoles = await this.roles.resolveActiveRoleScopes(actorUserId);
    const precheckAuthority = await assertPaymentExecutionAuthority(
      this.prisma as unknown as Prisma.TransactionClient,
      {
        actorUserId,
        accountKind: isPublicCash ? "public_cash" : "company",
        directorProxyReason: input.directorProxyReason,
        globalRoles: actorGlobalRoles
      }
    );

    if (!this.auth || !input.confirmationPassword?.trim()) {
      throw new BadRequestException("合并实付登记需要当前登录密码确认");
    }
    const openingTreatment: OperationalOpeningTreatment =
      funding.openingTreatment === "included_in_opening" ? "included_in_opening" : "not_included";
    const openingReason = funding.openingReason?.trim() ?? "";
    const openingEvidence = funding.openingEvidence?.trim() || null;

    if (openingTreatment === "included_in_opening") {
      if (!openingReason) {
        throw new BadRequestException("请填写已含在当前核对余额内的核对说明");
      }
    } else if (openingReason) {
      throw new BadRequestException("非已含期初付款无需填写期初核对说明");
    }

    if (
      input.items.length < MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE ||
      input.items.length > MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE
    ) {
      throw new BadRequestException(
        `合并实付笔数须在 ${MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 至 ${MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 笔之间`
      );
    }

    const seenClaims = new Set<string>();
    const parsedItems = input.items
      .map((item) => {
        const claimId = item.expenseClaimId.trim();
        if (seenClaims.has(claimId)) {
          throw new BadRequestException("合并实付明细中不能包含重复的报销单");
        }
        seenClaims.add(claimId);
        const amountCents = parseMoneyCentsInput(
          item.amountCents,
          "实付金额",
          "实付金额必须按分填写为大于 0 的整数"
        );
        if (amountCents <= 0n) {
          throw new BadRequestException("实付金额必须大于零");
        }
        if (item.expectedRemainingCents !== undefined) {
          const expected = parseMoneyCentsInput(
            item.expectedRemainingCents,
            "预期剩余待付金额",
            "预期剩余待付金额必须按分填写为大于 0 的整数"
          );
          if (expected !== amountCents) {
            throw new BadRequestException("实付金额与待付余额不一致，合并实付须全额结清");
          }
        }
        const itemAutoAllocate =
          item.autoAllocateSources === true ||
          funding.autoAllocateSources === true ||
          item.sourceAllocations === undefined;
        if (openingTreatment === "included_in_opening") {
          if ((item.sourceAllocations?.length ?? 0) > 0) {
            throw new BadRequestException("已含在当前核对余额内的历史付款不能填写资金来源扣减分摊");
          }
          if (item.costAllocations?.length) {
            throw new BadRequestException("已含在当前核对余额内的历史付款不能填写公共现金费用分摊");
          }
        } else {
          if (
            (item.autoAllocateSources === true || funding.autoAllocateSources === true) &&
            (item.sourceAllocations?.length ?? 0) > 0
          ) {
            throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
          }
          if (!itemAutoAllocate && !(item.sourceAllocations?.length ?? 0)) {
            throw new BadRequestException("请为每张报销单选择资金来源");
          }
          if (item.costAllocations?.length && scopeKey !== "public_cash") {
            throw new BadRequestException("只有费用公共现金实付可记录原确认费用分摊");
          }
        }
        return {
          expenseClaimId: claimId,
          amountCents,
          autoAllocateSources: openingTreatment === "included_in_opening" ? false : itemAutoAllocate,
          sourceAllocations: item.sourceAllocations
            ? [...item.sourceAllocations].sort((a, b) =>
                a.sourceBatchId.localeCompare(b.sourceBatchId)
              )
            : undefined,
          costAllocations: item.costAllocations
            ? [...item.costAllocations].sort((a, b) => a.costImpactId.localeCompare(b.costImpactId))
            : undefined
        };
      })
      .sort((a, b) => a.expenseClaimId.localeCompare(b.expenseClaimId));

    const payloadFingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          actorUserId,
          paidAt: input.paidAt.trim(),
          paymentMethod,
          voucherFileId,
          note,
          ...(precheckAuthority.mode === "director_proxy"
            ? { directorProxyReason: precheckAuthority.directorProxyReason }
            : {}),
          ...(bankFeeCents > 0n
            ? {
                bankFeeCents: bankFeeCents.toString(),
                ...(input.feeSourceAllocations?.length
                  ? {
                      feeSourceAllocations: [...input.feeSourceAllocations]
                        .map((line) => ({
                          sourceBatchId: line.sourceBatchId.trim(),
                          ...(line.amountYuan !== undefined ? { amountYuan: line.amountYuan.trim() } : {}),
                          ...(line.amountCents !== undefined ? { amountCents: line.amountCents.trim() } : {})
                        }))
                        .sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId))
                    }
                  : {})
              }
            : {}),
          registeredFunding: {
            scopeKey,
            expectedRegistrationId: funding.expectedRegistrationId,
            openingTreatment,
            openingReason: openingTreatment === "included_in_opening" ? openingReason : null,
            openingEvidence: openingTreatment === "included_in_opening" ? openingEvidence : null
          },
          items: parsedItems.map((item) => ({
            expenseClaimId: item.expenseClaimId,
            amountCents: item.amountCents.toString(),
            sourceAllocations: item.autoAllocateSources
              ? "auto_allocate_sources"
              : (item.sourceAllocations ?? []).map((s) => [s.sourceBatchId, s.amountCents]),
            ...(item.costAllocations
              ? { costAllocations: item.costAllocations.map((c) => [c.costImpactId, c.amountCents]) }
              : {})
          }))
        }),
        "utf8"
      )
      .digest("hex");

    if (typeof (this.prisma as unknown as { expenseClaimPaymentBatch?: { findUnique?: unknown } })?.expenseClaimPaymentBatch?.findUnique === "function") {
      const existingBatch = await this.prisma.expenseClaimPaymentBatch.findUnique({
        where: { idempotencyKey },
        include: {
          executions: {
            select: { id: true, expenseClaimId: true, amountCents: true },
            orderBy: { expenseClaimId: "asc" }
          }
        }
      });
      if (existingBatch) {
        if (existingBatch.payloadFingerprint !== payloadFingerprint) {
          throw new ConflictException("该操作编号已用于其他合并实付请求，请查询原批次结果或刷新后重试");
        }
        return {
          batchId: existingBatch.id,
          code: existingBatch.code,
          totalAmountCents: existingBatch.totalAmountCents.toString(),
          claimCount: existingBatch.claimCount,
          voucherFileId: existingBatch.voucherFileId,
          scopeKey: existingBatch.scopeKey,
          actualPayerCompanyId: existingBatch.actualPayerCompanyId,
          actualPayerName: existingBatch.actualPayerName,
          payeeIdentityKey: existingBatch.payeeIdentityKey,
          payeeDisplayName: existingBatch.payeeDisplayName,
          paidAt: existingBatch.paidAt.toISOString(),
          executions: existingBatch.executions.map((exec) => ({
            id: exec.id,
            expenseClaimId: exec.expenseClaimId,
            amountCents: moneyCentsToApi(exec.amountCents)
          })),
          replayed: true
        };
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, pwd: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword =
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
        ? await authLike.preparePasswordConfirmation(actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), null);

    const executeTransaction = () =>
      this.prisma.$transaction(async (tx) => {
        if (preparedPassword) {
          await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
        }
        let txAuthority: PaymentExecutionAuthorityResult = precheckAuthority;
        if (typeof (tx as { userPosition?: { findMany?: unknown } }).userPosition?.findMany === "function") {
          const txRoles = await new CompanyRoleResolverService(tx as unknown as PrismaService).resolveActiveRoleScopes(actorUserId);
          txAuthority = await assertPaymentExecutionAuthority(tx, {
            actorUserId,
            accountKind: isPublicCash ? "public_cash" : "company",
            directorProxyReason: input.directorProxyReason,
            globalRoles: txRoles
          });
        }
        const sortedClaimIds = parsedItems.map((item) => item.expenseClaimId);

        // 1a. Canonical repo-wide top-down lock order: Project ORDER BY id ASC FOR UPDATE
        //     BEFORE ExpenseClaim ORDER BY id ASC FOR UPDATE, matching single-payment
        //     ExpenseClaimService.recordPayment (Project -> ExpenseClaim -> RegisteredFundAccount)
        //     so concurrent single + batch payments on overlapping claims cannot deadlock (40P01).
        const hasTxClaimFindMany =
          typeof (tx as { expenseClaim?: { findMany?: unknown } }).expenseClaim?.findMany === "function";
        const preReadClaims = hasTxClaimFindMany
          ? await tx.expenseClaim.findMany({
              where: { id: { in: sortedClaimIds } },
              select: { id: true, projectId: true }
            })
          : [];
        const preReadProjectIds = [
          ...new Set(
            preReadClaims
              .map((claim) => claim.projectId)
              .filter((projectId): projectId is string => Boolean(projectId))
          )
        ].sort((a, b) => a.localeCompare(b));
        if (preReadProjectIds.length > 0) {
          const lockedProjects = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>(Prisma.sql`
            SELECT "id", "isActive"
            FROM public."Project"
            WHERE "id"::text = ANY(${preReadProjectIds}::text[])
            ORDER BY "id" ASC
            FOR UPDATE
          `);
          if (
            lockedProjects.length !== preReadProjectIds.length ||
            lockedProjects.some((project) => !project.isActive)
          ) {
            throw new BadRequestException("项目不存在或已停用，不能登记实际付款");
          }
        }

        // 1b. Canonical deadlock-free lock order: ExpenseClaim ORDER BY id ASC FOR UPDATE
        const lockedClaims = await tx.$queryRaw<LockedClaimRow[]>(Prisma.sql`
          SELECT
            "id", "code", "claimType", "status", "projectId",
            "companyEntityId", "companyEntityNameSnapshot",
            "costBearingCompanySpecified", "costBearingCompanyEntityId",
            "applicantUserId", "applicantNameSnapshot", "applicantPhoneSnapshot",
            "payeeNameSnapshot", "payeeAccountNameSnapshot",
            "payeeBankNameSnapshot", "payeeBankAccountSnapshot",
            "companyPayableAmountCents", "fundedAmountCents",
            "approvedAt", "voidedAt"
          FROM public."ExpenseClaim"
          WHERE "id"::text = ANY(${sortedClaimIds}::text[])
          ORDER BY "id" ASC
          FOR UPDATE
        `);

        // 1c. Verify the locked claims' projectId set did not drift after pre-locking Projects
        if (hasTxClaimFindMany) {
          const lockedProjectIds = [
            ...new Set(
              lockedClaims
                .map((claim) => claim.projectId)
                .filter((projectId): projectId is string => Boolean(projectId))
            )
          ].sort((a, b) => a.localeCompare(b));
          if (
            lockedProjectIds.length !== preReadProjectIds.length ||
            lockedProjectIds.some((projectId, idx) => projectId !== preReadProjectIds[idx])
          ) {
            throw new ConflictException("报销单所属项目范围已变化，请刷新后重试");
          }
        }

        // 2. Idempotency replay check immediately after locking ExpenseClaim (before file exclusivity!)
        const existingBatch = await tx.expenseClaimPaymentBatch.findUnique({
          where: { idempotencyKey },
          include: {
            executions: {
              select: { id: true, expenseClaimId: true, amountCents: true },
              orderBy: { expenseClaimId: "asc" }
            }
          }
        });
        if (existingBatch) {
          if (existingBatch.payloadFingerprint !== payloadFingerprint) {
            throw new ConflictException("该操作编号已用于其他合并实付请求，请查询原批次结果或刷新后重试");
          }
          return {
            batchId: existingBatch.id,
            code: existingBatch.code,
            totalAmountCents: existingBatch.totalAmountCents,
            claimCount: existingBatch.claimCount,
            voucherFileId: existingBatch.voucherFileId,
            scopeKey: existingBatch.scopeKey,
            actualPayerCompanyId: existingBatch.actualPayerCompanyId,
            actualPayerName: existingBatch.actualPayerName,
            payeeIdentityKey: existingBatch.payeeIdentityKey,
            payeeDisplayName: existingBatch.payeeDisplayName,
            paidAt: existingBatch.paidAt.toISOString(),
            executions: existingBatch.executions.map((exec) => ({
              id: exec.id,
              expenseClaimId: exec.expenseClaimId,
              amountCents: moneyCentsToApi(exec.amountCents)
            })),
            claimIdsForPdf: [] as string[],
            replayed: true
          };
        }

        if (lockedClaims.length !== sortedClaimIds.length) {
          throw new NotFoundException("部分所选报销单不存在，请刷新后重试");
        }

        // 3. Validate claims, payee compatibility, and exact full remaining settlement
        const claimById = new Map(lockedClaims.map((claim) => [claim.id, claim]));
        for (const claim of lockedClaims) {
          if (claim.claimType !== "reimbursement") {
            throw new BadRequestException(`单据 ${claim.code} 不是员工报销单，不能合并实付`);
          }
          if (
            !["approved_pending_payment", "partially_paid"].includes(claim.status) ||
            !claim.approvedAt ||
            claim.voidedAt
          ) {
            throw new BadRequestException(`报销单 ${claim.code} 当前状态不可登记实付，请刷新后重试`);
          }
          if (!claim.costBearingCompanySpecified && claim.companyEntityId && !claim.companyEntityNameSnapshot?.trim()) {
            throw new ConflictException(`报销单 ${claim.code} 归属待核对，不能使用登记公司资金付款`);
          }
        }

        const compat = validateBatchPayeeCompatibility(lockedClaims);
        if (!compat.ok) {
          throw new BadRequestException(compat.reason);
        }

        const existingExecutions = await tx.expenseClaimPaymentExecution.findMany({
          where: { expenseClaimId: { in: sortedClaimIds }, status: "confirmed" },
          select: { id: true, expenseClaimId: true }
        });
        const existingExecIds = existingExecutions.map((exec) => exec.id);
        const refunds = existingExecIds.length
          ? await tx.paymentExecutionRefund.findMany({
              where: {
                executionType: "expense_claim_payment_execution",
                expenseClaimPaymentExecutionId: { in: existingExecIds }
              },
              select: { expenseClaimPaymentExecutionId: true, amountCents: true }
            })
          : [];
        const execToClaim = new Map(existingExecutions.map((exec) => [exec.id, exec.expenseClaimId]));
        const refundedByClaim = new Map<string, bigint>();
        for (const refund of refunds) {
          if (!refund.expenseClaimPaymentExecutionId) continue;
          const cid = execToClaim.get(refund.expenseClaimPaymentExecutionId);
          if (!cid) continue;
          refundedByClaim.set(cid, (refundedByClaim.get(cid) ?? 0n) + refund.amountCents);
        }

        let totalAmountCents = 0n;
        for (const item of parsedItems) {
          const claim = claimById.get(item.expenseClaimId)!;
          if (openingTreatment === "not_included" && item.costAllocations?.length && claim.projectId === null) {
            throw new BadRequestException("公司日常报销单不能填写项目原确认费用分摊");
          }
          const refundedCents = refundedByClaim.get(claim.id) ?? 0n;
          const capacityBefore = projectClaimPaymentCapacity({
            payableCents: claim.companyPayableAmountCents,
            fundedCents: claim.fundedAmountCents,
            refundedCents
          });
          if (
            capacityBefore.remainingPayableCents <= 0n ||
            item.amountCents !== capacityBefore.remainingPayableCents
          ) {
            const absRemaining = capacityBefore.remainingPayableCents < 0n
              ? -capacityBefore.remainingPayableCents
              : capacityBefore.remainingPayableCents;
            const sign = capacityBefore.remainingPayableCents < 0n ? "-" : "";
            const yuanText = `${sign}${absRemaining / 100n}.${(absRemaining % 100n).toString().padStart(2, "0")}`;
            throw new BadRequestException(
              `报销单 ${claim.code} 必须一次性全额结清剩余待付金额（￥${yuanText}）`
            );
          }
          totalAmountCents += item.amountCents;
        }

        // 4. File binding lock & exclusive FileObject check
        await acquireFileBusinessBindingTransactionLock(tx);
        const fileRows = await tx.$queryRaw<
          Array<{
            id: string;
            uploadedByUserId: string;
            storageStatus: string;
            purgeReceiptId: string | null;
            supersedesFileObjectId: string | null;
          }>
        >(Prisma.sql`
          SELECT "id", "uploadedByUserId", "storageStatus", "purgeReceiptId", "supersedesFileObjectId"
          FROM public."FileObject"
          WHERE "id" = ${voucherFileId}
          FOR UPDATE
        `);
        const voucher = fileRows[0];
        if (!voucher) {
          throw new NotFoundException("共同付款凭证不存在");
        }
        if (voucher.uploadedByUserId !== actorUserId) {
          throw new BadRequestException("共同付款凭证必须由登记人本人上传");
        }
        if (
          voucher.storageStatus !== "active" ||
          voucher.purgeReceiptId !== null ||
          voucher.supersedesFileObjectId !== null
        ) {
          throw new BadRequestException("共同付款凭证文件状态异常，请重新上传");
        }
        if (!isPublicCash && this.files) {
          await this.files.assertFileHasNoBusinessBinding(tx, voucherFileId);
        }

        // 5. Account lock, batch + execution persistence, and chained operational payment
        const batchId = randomUUID();
        const code = await this.businessNumbers.allocateDaily(tx, "HBFK");
        let actualPayerCompanyId: string | null = null;
        let actualPayerName = "公共现金";
        let createdExecutions: Array<{ id: string; expenseClaimId: string; amountCents: bigint }> = [];

        if (isPublicCash) {
          const cashBatch = await recordExpensePublicCashBatchVoucher(tx, {
            batchId,
            code,
            idempotencyKey,
            payloadFingerprint,
            actorUserId,
            payeeIdentityKey: compat.payeeIdentityKey,
            payeeDisplayName: compat.effectivePayeeName,
            paidAt,
            paymentMethod,
            voucherFileId,
            note,
            previousRegistrationId: funding.expectedRegistrationId,
            openingTreatment,
            items: parsedItems.map((item) => ({
              expenseClaimId: item.expenseClaimId,
              amountCents: item.amountCents.toString()
            }))
          });
          createdExecutions = cashBatch.executions.map((exec) => ({
            id: exec.id,
            expenseClaimId: exec.expenseClaimId,
            amountCents: BigInt(exec.amountCents)
          }));
        } else {
          const account = await tx.registeredFundAccount.findUnique({
            where: { scopeKey },
            include: { company: true }
          });
          if (
            !account ||
            account.kind !== "company" ||
            !account.company?.isActive ||
            !account.company.unifiedSocialCreditCode
          ) {
            throw new ConflictException("请选择具有有效法人资料的登记公司账户");
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`
          );
          actualPayerCompanyId = account.company.id;
          actualPayerName = account.company.name;

          await tx.expenseClaimPaymentBatch.create({
            data: {
              id: batchId,
              code,
              idempotencyKey,
              payloadFingerprint,
              voucherFileId,
              accountId: account.id,
              scopeKey,
              actualPayerCompanyId,
              actualPayerName,
              payeeIdentityKey: compat.payeeIdentityKey,
              payeeDisplayName: compat.effectivePayeeName,
              paymentMethod,
              paidAt,
              totalAmountCents,
              claimCount: parsedItems.length,
              note,
              recordedByUserId: actorUserId
            }
          });

          for (const item of parsedItems) {
            const exec = await tx.expenseClaimPaymentExecution.create({
              data: {
                expenseClaimId: item.expenseClaimId,
                amountCents: item.amountCents,
                paidAt,
                paymentMethod,
                voucherFileId: null,
                paymentBatchId: batchId,
                recordedByUserId: actorUserId,
                note
              },
              select: { id: true, expenseClaimId: true, amountCents: true }
            });
            createdExecutions.push(exec);
          }
          await tx.$executeRaw`SET CONSTRAINTS public."ExpenseClaimPaymentBatch_require_executions_trg" IMMEDIATE`;
        }

        const execByClaimId = new Map(createdExecutions.map((exec) => [exec.expenseClaimId, exec]));
        let batchSettledMeta: OperationalPaymentBatchSettledMeta | null = null;
        const fundingMap: Map<string, OperationalPaymentResult> =
          await appendRegisteredOperationalPaymentBatch(tx, {
            actorUserId,
            paidAt,
            scopeKey,
            expectedRegistrationId: funding.expectedRegistrationId,
            openingTreatment,
            openingReason: openingTreatment === "included_in_opening" ? openingReason : undefined,
            openingEvidence: openingTreatment === "included_in_opening" ? (openingEvidence ?? undefined) : undefined,
            ...(funding.autoAllocateSources ? { autoAllocateSources: true } : {}),
            directorProxyReason: input.directorProxyReason,
            ...(bankFeeCents > 0n ? { onSettled: (meta: OperationalPaymentBatchSettledMeta) => { batchSettledMeta = meta; } } : {}),
            items: parsedItems.map((item) => {
              const claim = claimById.get(item.expenseClaimId)!;
              const exec = execByClaimId.get(item.expenseClaimId)!;
              return {
                executionId: exec.id,
                projectId: claim.projectId,
                originalDebtorCompanyId: resolveExpenseClaimDebtorCompanyId(claim),
                amountCents: item.amountCents,
                sourceAllocations: item.sourceAllocations,
                autoAllocateSources: item.autoAllocateSources,
                ...(item.costAllocations ? { costAllocations: item.costAllocations } : {})
              };
            })
          });

        let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
        if (bankFeeCents > 0n && batchSettledMeta) {
          if (!this.bankFees) {
            throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
          }
          const settledMeta: OperationalPaymentBatchSettledMeta = batchSettledMeta;
          const batchPreferredBatchIds = [
            ...new Set(
              settledMeta.allocatedSourceBatchIds.map(
                (sourceBatchId) => settledMeta.sourceBatchIdMap.get(sourceBatchId) ?? sourceBatchId
              )
            )
          ];
          const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
            actorId: actorUserId,
            accountId: settledMeta.accountId,
            expectedRegistrationId: settledMeta.finalRegistrationId,
            sourceBusinessType: "expense_claim_payment_batch",
            sourceBusinessId: batchId,
            sourceBusinessCodeSnapshot: code,
            bankFeeCents,
            openingTreatment:
              openingTreatment === "included_in_opening"
                ? "included_in_opening"
                : "post_opening_deduct",
            occurredOn: chinaDateOnly(paidAt),
            feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
              input.feeSourceAllocations,
              settledMeta.sourceBatchIdMap
            ),
            preferredSourceBatchIds: batchPreferredBatchIds,
            idempotencyKey: `expense-claim-batch-bank-fee:${idempotencyKey}`
          });
          if (feeRecord) {
            attachedBankFee = {
              id: feeRecord.id,
              code: feeRecord.code,
              amountCents: feeRecord.amountCents,
              registrationId: feeRecord.registrationId
            };
          }
        }

        // Update each ExpenseClaim fundedAmountCents & status = 'paid' in canonical (projectId ASC NULLS LAST, claimId ASC) order
        const itemsForStatusUpdate = [...parsedItems].sort((a, b) => {
          const pa = claimById.get(a.expenseClaimId)?.projectId ?? null;
          const pb = claimById.get(b.expenseClaimId)?.projectId ?? null;
          if (pa !== pb) {
            if (pa === null) return 1;
            if (pb === null) return -1;
            return pa.localeCompare(pb);
          }
          return a.expenseClaimId.localeCompare(b.expenseClaimId);
        });
        for (const item of itemsForStatusUpdate) {
          const claim = claimById.get(item.expenseClaimId)!;
          const nextFunded = claim.fundedAmountCents + item.amountCents;
          const refundedCents = refundedByClaim.get(claim.id) ?? 0n;
          const nextCapacity = projectClaimPaymentCapacity({
            payableCents: claim.companyPayableAmountCents,
            fundedCents: nextFunded,
            refundedCents
          });
          await tx.expenseClaim.update({
            where: { id: claim.id },
            data: {
              fundedAmountCents: nextFunded,
              status: nextCapacity.status
            }
          });
        }

        // 6. Operating ledger projection for project claims sorted strictly by (projectId ASC, claimId ASC)
        const projectItems = parsedItems
          .map((item) => ({
            claim: claimById.get(item.expenseClaimId)!,
            exec: execByClaimId.get(item.expenseClaimId)!
          }))
          .filter((entry): entry is { claim: LockedClaimRow & { projectId: string }; exec: (typeof createdExecutions)[number] } =>
            entry.claim.projectId !== null
          )
          .sort(
            (a, b) =>
              a.claim.projectId.localeCompare(b.claim.projectId) ||
              a.claim.id.localeCompare(b.claim.id)
          );

        for (const entry of projectItems) {
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: entry.claim.projectId,
              sourceType: EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
              sourceBusinessId: entry.exec.id
            },
            actorUserId
          );
        }

        // 7. Batch audit + N per-claim payment audits
        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.reimbursement.payment_batch.record",
          businessType: "expense_claim_payment_batch",
          businessId: batchId,
          metadata: {
            code,
            claimIds: sortedClaimIds,
            claimCount: parsedItems.length,
            totalAmountCents: totalAmountCents.toString(),
            scopeKey,
            actualPayerCompanyId,
            actualPayerName,
            payeeIdentityKey: compat.payeeIdentityKey,
            payeeDisplayName: compat.effectivePayeeName,
            voucherFileId,
            paymentMethod,
            openingTreatment,
            ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {}),
            ...paymentExecutionAuditMetadata(txAuthority)
          }
        });

        for (const item of parsedItems) {
          const exec = execByClaimId.get(item.expenseClaimId)!;
          const registeredFunding = fundingMap.get(exec.id);
          await this.audit.record(tx, {
            actorUserId,
            action: "expense_claim.reimbursement.payment.record",
            businessType: "expense_claim",
            businessId: item.expenseClaimId,
            metadata: {
              paymentExecutionId: exec.id,
              paymentBatchId: batchId,
              paymentBatchCode: code,
              amountCents: item.amountCents.toString(),
              voucherFileId,
              paymentMethod,
              ...paymentExecutionAuditMetadata(txAuthority),
              ...(registeredFunding ? { registeredFunding } : {})
            }
          });
        }

        return {
          batchId,
          code,
          totalAmountCents,
          claimCount: parsedItems.length,
          voucherFileId,
          scopeKey,
          actualPayerCompanyId,
          actualPayerName,
          payeeIdentityKey: compat.payeeIdentityKey,
          payeeDisplayName: compat.effectivePayeeName,
          paidAt: paidAt.toISOString(),
          executions: createdExecutions.map((exec) => ({
            id: exec.id,
            expenseClaimId: exec.expenseClaimId,
            amountCents: moneyCentsToApi(exec.amountCents),
            ...(fundingMap.get(exec.id) ? { registeredFunding: fundingMap.get(exec.id) } : {})
          })),
          claimIdsForPdf: sortedClaimIds,
          replayed: false
        };
      }, { timeout: 30_000, maxWait: 10_000 });

    let txResult: Awaited<ReturnType<typeof executeTransaction>>;
    try {
      txResult = await translateProjectOperatingSerializationConflict(
        executeTransaction(),
        "合并实付遇到参与公司并发变化，请刷新后重试"
      );
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const metaTarget = JSON.stringify((error as { meta?: { target?: unknown } } | null)?.meta?.target ?? "");
      const message = error instanceof Error ? error.message : String(error ?? "");
      const isIdempotencyUniqueViolation =
        (code === "P2002" && (metaTarget.includes("idempotencyKey") || message.includes("ExpenseClaimPaymentBatch_idempotencyKey_key"))) ||
        message.includes("ExpenseClaimPaymentBatch_idempotencyKey_key");
      if (!isIdempotencyUniqueViolation) {
        throw error;
      }
      const existingBatch = await this.prisma.expenseClaimPaymentBatch.findUnique({
        where: { idempotencyKey },
        include: {
          executions: {
            select: { id: true, expenseClaimId: true, amountCents: true },
            orderBy: { expenseClaimId: "asc" }
          }
        }
      });
      if (!existingBatch || existingBatch.payloadFingerprint !== payloadFingerprint) {
        throw new ConflictException("该操作编号已用于其他合并实付请求，请查询原批次结果或刷新后重试");
      }
      txResult = {
        batchId: existingBatch.id,
        code: existingBatch.code,
        totalAmountCents: existingBatch.totalAmountCents,
        claimCount: existingBatch.claimCount,
        voucherFileId: existingBatch.voucherFileId,
        scopeKey: existingBatch.scopeKey,
        actualPayerCompanyId: existingBatch.actualPayerCompanyId,
        actualPayerName: existingBatch.actualPayerName,
        payeeIdentityKey: existingBatch.payeeIdentityKey,
        payeeDisplayName: existingBatch.payeeDisplayName,
        paidAt: existingBatch.paidAt.toISOString(),
        executions: existingBatch.executions.map((exec) => ({
          id: exec.id,
          expenseClaimId: exec.expenseClaimId,
          amountCents: moneyCentsToApi(exec.amountCents)
        })),
        claimIdsForPdf: [],
        replayed: true
      };
    }

    // 8. Post-commit fault-tolerant final payment PDF generation per claim
    if (!txResult.replayed) {
      for (const claimId of txResult.claimIdsForPdf) {
        await this.claims.generateReimbursementFinalPaymentPdf(claimId, actorUserId).catch(async () => {
          await this.audit.record(this.prisma, {
            actorUserId,
            action: "expense_claim.reimbursement.final_pdf.generation_failed",
            businessType: "expense_claim",
            businessId: claimId,
            metadata: { paymentBatchId: txResult.batchId, paymentBatchCode: txResult.code }
          });
        });
      }
    }

    return {
      id: txResult.batchId,
      code: txResult.code,
      totalAmountCents: moneyCentsToApi(txResult.totalAmountCents),
      claimCount: txResult.claimCount,
      voucherFileId: txResult.voucherFileId,
      scopeKey: txResult.scopeKey,
      actualPayerCompanyId: txResult.actualPayerCompanyId,
      actualPayerName: txResult.actualPayerName,
      payeeIdentityKey: txResult.payeeIdentityKey,
      payeeDisplayName: txResult.payeeDisplayName,
      paidAt: txResult.paidAt,
      replayed: txResult.replayed,
      executions: txResult.executions
    };
  }
}
