import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { ModulesContainer } from "@nestjs/core";
import type { ApprovalInstance } from "@prisma/client";
import { randomUUID } from "node:crypto";
import type { ActualPurchaseBatchService } from "../actual-purchase/actual-purchase-batch.service";
import type { CompanyTransferService } from "../company-transfer/company-transfer.service";
import type { ContractService } from "../contract/contract.service";
import type { ContractWorkCompletionApprovalService } from "../contract/contract-work-completion-approval.service";
import { PrismaService } from "../database/prisma.service";
import type { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import type { ExternalContractApplicationService } from "../external-contract-application/external-contract-application.service";
import type { FundAccountService } from "../fund-account/fund-account.service";
import type { FundPrincipalReturnService } from "../fund-account/fund-principal-return.service";
import type { FundExecutionService } from "../fund-execution/fund-execution.service";
import type { GeneralProcurementService } from "../general-procurement/general-procurement.service";
import type { OutboundLoanWriteOffService } from "../outbound-loan/outbound-loan-write-off.service";
import type { OutboundLoanService } from "../outbound-loan/outbound-loan.service";
import type { PaymentRequestService } from "../payment/payment-request.service";
import type { PaymentPlanService } from "../payment-plan/payment-plan.service";
import type { ProjectService } from "../project/project.service";
import type { ProjectExpenseService } from "../project-expense/project-expense.service";
import type { SpotProcurementApplicationService } from "../spot-procurement/spot-procurement-application.service";
import type { SpotProcurementPaymentService } from "../spot-procurement/spot-procurement-payment.service";
import type { TemporaryContractAdvanceService } from "../temporary-contract-advance/temporary-contract-advance.service";

export const SUPPORTED_WITHDRAW_BUSINESS_TYPES: ReadonlySet<string> = new Set([
  "expense_claim",
  "contract_version",
  "external_contract_application",
  "payment_request",
  "project_fund_plan",
  "spot_procurement_version",
  "spot_procurement_payment",
  "general_procurement",
  "temporary_contract_advance",
  "project_expense_request",
  "company_transfer",
  "registered_principal_return",
  "outbound_loan",
  "outbound_loan_write_off",
  "fund_account_balance_registration",
  "fund_execution_case",
  "contract_work_completion",
  "temporary_contract_advance_expense_conversion",
  "project_financing_quota",
  "project_settlement_exception_quota",
  "actual_purchase_batch_correction"
]);

/** 全部 21 类审批已接通统一撤回分发；保留空集合以兼容外部引用。 */
export const RESERVED_WITHDRAW_BUSINESS_TYPES: ReadonlySet<string> = new Set();

export function resolveApprovalWithdrawHint(
  businessType: string,
  business?: Record<string, unknown> | null
): string | null {
  switch (businessType) {
    case "expense_claim":
      return "撤回后原关联的采购单和暂支冲账预留将立即释放（如需关联请在草稿中重新勾选）。";
    case "payment_request":
      return "撤回后本次付款申请占用的可付额度将立即释放。";
    case "project_expense_request":
      return "撤回后本次项目支出占用的融资/资金额度将立即释放。";
    case "spot_procurement_payment": {
      const rawBalance = business?.supplierBalanceAmountCents;
      const usesSupplierBalance =
        typeof rawBalance === "bigint"
          ? rawBalance > 0n
          : typeof rawBalance === "number"
            ? rawBalance > 0
            : typeof rawBalance === "string"
              ? (() => {
                  try {
                    return BigInt(rawBalance.trim() || "0") > 0n;
                  } catch {
                    return false;
                  }
                })()
              : false;
      return usesSupplierBalance
        ? "撤回后本次零采付款占用的供应商余额预留将立即释放。"
        : "撤回后本次零采付款申请将回到草稿，可修改后重新提交。";
    }
    default:
      return null;
  }
}

export function isEligibleWithdrawalActor(
  instance: Pick<ApprovalInstance, "businessType" | "applicantUserId">,
  business: Record<string, unknown> | null | undefined,
  actorId: string
): boolean {
  if (!actorId) return false;
  if (instance.businessType === "expense_claim") {
    const applicantId =
      typeof business?.applicantUserId === "string" ? business.applicantUserId : null;
    const handlerId =
      typeof business?.handledByUserId === "string" ? business.handledByUserId : null;
    return (
      instance.applicantUserId === actorId ||
      applicantId === actorId ||
      handlerId === actorId
    );
  }
  if (instance.businessType === "project_fund_plan") {
    const submitterId =
      (typeof business?.submittedByUserId === "string" && business.submittedByUserId) ||
      instance.applicantUserId ||
      (typeof business?.createdByUserId === "string" && business.createdByUserId) ||
      null;
    return submitterId === actorId;
  }
  if (instance.businessType === "fund_execution_case") {
    const submitterId =
      typeof business?.submittedByUserId === "string"
        ? business.submittedByUserId
        : instance.applicantUserId;
    return instance.applicantUserId === actorId && submitterId === actorId;
  }
  if (instance.businessType === "spot_procurement_payment") {
    const handlerId =
      typeof business?.handlerUserId === "string"
        ? business.handlerUserId
        : instance.applicantUserId;
    return instance.applicantUserId === actorId && handlerId === actorId;
  }
  if (
    instance.businessType === "temporary_contract_advance_expense_conversion" ||
    instance.businessType === "project_financing_quota" ||
    instance.businessType === "project_settlement_exception_quota" ||
    instance.businessType === "actual_purchase_batch_correction"
  ) {
    const requestedByUserId =
      typeof business?.requestedByUserId === "string"
        ? business.requestedByUserId
        : instance.applicantUserId;
    return instance.applicantUserId === actorId && requestedByUserId === actorId;
  }
  return instance.applicantUserId === actorId;
}

export function isBusinessStatusWithdrawable(
  businessType: string,
  instanceId: string,
  business: Record<string, unknown> | null | undefined
): boolean {
  if (!business) return false;
  const status = typeof business.status === "string" ? business.status : undefined;
  const approvalInstanceId =
    typeof business.approvalInstanceId === "string" ? business.approvalInstanceId : undefined;

  switch (businessType) {
    case "contract_version": {
      const versionStatus =
        typeof business.contractVersionStatus === "string"
          ? business.contractVersionStatus
          : undefined;
      if (business.voidedAt) return false;
      return versionStatus === undefined || versionStatus === "in_approval";
    }
    case "expense_claim":
      return (
        (status === undefined || status === "approval_pending") &&
        (approvalInstanceId === undefined || approvalInstanceId === instanceId)
      );
    case "external_contract_application":
      return (
        (status === undefined || status === "in_approval") &&
        (approvalInstanceId === undefined || approvalInstanceId === instanceId)
      );
    case "payment_request":
    case "temporary_contract_advance":
    case "project_expense_request":
    case "spot_procurement_payment":
      return status === undefined || status === "approval_pending";
    case "project_fund_plan": {
      const currentApprovalInstanceId =
        typeof business.currentApprovalInstanceId === "string"
          ? business.currentApprovalInstanceId
          : undefined;
      return (
        (status === undefined || status === "in_approval") &&
        (currentApprovalInstanceId === undefined || currentApprovalInstanceId === instanceId)
      );
    }
    case "spot_procurement_version": {
      const versionStatus =
        typeof business.versionStatus === "string" ? business.versionStatus : undefined;
      const procurementStatus =
        typeof business.procurementStatus === "string"
          ? business.procurementStatus
          : status;
      return (
        (versionStatus === undefined || versionStatus === "approval_pending") &&
        (procurementStatus === undefined || procurementStatus === "approval_pending")
      );
    }
    case "general_procurement":
    case "outbound_loan":
    case "outbound_loan_write_off":
      return (
        (status === undefined || status === "approval_pending") &&
        (approvalInstanceId === undefined || approvalInstanceId === instanceId)
      );
    case "company_transfer":
    case "fund_execution_case":
      return (
        (status === undefined || status === "submitted") &&
        (approvalInstanceId === undefined || approvalInstanceId === instanceId)
      );
    case "registered_principal_return":
      return (
        (status === undefined || status === "pending") &&
        (approvalInstanceId === undefined || approvalInstanceId === instanceId)
      );
    case "fund_account_balance_registration": {
      const kind = typeof business.kind === "string" ? business.kind : undefined;
      return (
        (kind === undefined || kind === "correction") &&
        (status === undefined || status === "pending_review") &&
        (approvalInstanceId === undefined || approvalInstanceId === instanceId)
      );
    }
    case "contract_work_completion":
      return status === undefined || status === "in_approval";
    case "temporary_contract_advance_expense_conversion":
    case "project_financing_quota":
    case "project_settlement_exception_quota":
      return status === undefined || status === "approval_pending";
    case "actual_purchase_batch_correction": {
      const batchStatus =
        typeof business.batchStatus === "string" ? business.batchStatus : undefined;
      return (
        (status === undefined || status === "pending_confirm") &&
        batchStatus !== "voided"
      );
    }
    default:
      return false;
  }
}

@Injectable()
export class ApprovalWithdrawalDispatcherService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly modulesContainer?: ModulesContainer
  ) {}

  private resolveService<T>(providerName: string, label: string): T {
    if (!this.modulesContainer) {
      throw new ServiceUnavailableException(`${label}撤回服务暂不可用，请稍后重试`);
    }
    for (const moduleRef of this.modulesContainer.values()) {
      for (const wrapper of moduleRef.providers.values()) {
        const metatypeName =
          typeof wrapper.metatype === "function" ? wrapper.metatype.name : undefined;
        if ((wrapper.name === providerName || metatypeName === providerName) && wrapper.instance) {
          return wrapper.instance as T;
        }
      }
    }
    throw new ServiceUnavailableException(`${label}撤回服务暂不可用，请稍后重试`);
  }

  async dispatch(
    instance: ApprovalInstance,
    actorId: string,
    reason?: string
  ): Promise<unknown> {
    const trimmedReason = typeof reason === "string" && reason.trim() ? reason.trim() : undefined;

    switch (instance.businessType) {
      case "expense_claim": {
        const service = this.resolveService<ExpenseClaimService>("ExpenseClaimService", "费用报销");
        return service.withdrawApproval(instance.businessId, actorId, instance.id, trimmedReason);
      }
      case "contract_version": {
        const version = await this.prisma.contractVersion.findUnique({
          where: { id: instance.businessId },
          select: { id: true, updatedAt: true }
        });
        if (!version) throw new NotFoundException("合同版本不存在");
        const service = this.resolveService<ContractService>("ContractService", "合同审批");
        return service.withdrawApproval(instance.businessId, actorId, {
          expectedContractUpdatedAt: version.updatedAt.toISOString(),
          expectedApprovalInstanceId: instance.id,
          expectedNodeIndex: instance.currentNodeIndex,
          expectedApprovalUpdatedAt: instance.updatedAt.toISOString(),
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "external_contract_application": {
        const service = this.resolveService<ExternalContractApplicationService>(
          "ExternalContractApplicationService",
          "表外/对上合同"
        );
        return service.withdraw(instance.businessId, actorId, trimmedReason);
      }
      case "payment_request": {
        const service = this.resolveService<PaymentRequestService>(
          "PaymentRequestService",
          "付款申请"
        );
        return service.withdrawApproval(instance.businessId, actorId, instance.id, trimmedReason);
      }
      case "project_fund_plan": {
        const service = this.resolveService<PaymentPlanService>(
          "PaymentPlanService",
          "项目资金计划"
        );
        return service.withdraw(instance.businessId, { reason: trimmedReason }, actorId);
      }
      case "spot_procurement_version": {
        const version = await this.prisma.spotProcurementVersion.findUnique({
          where: { id: instance.businessId },
          select: { id: true, procurementId: true }
        });
        if (!version) throw new NotFoundException("零星采购版本不存在");
        const service = this.resolveService<SpotProcurementApplicationService>(
          "SpotProcurementApplicationService",
          "零星采购申请"
        );
        return service.withdrawApproval(version.procurementId, actorId, {
          expectedVersionId: version.id,
          expectedApprovalInstanceId: instance.id,
          expectedNodeIndex: instance.currentNodeIndex,
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "spot_procurement_payment": {
        const service = this.resolveService<SpotProcurementPaymentService>(
          "SpotProcurementPaymentService",
          "零星采购付款"
        );
        return service.withdrawApproval(instance.businessId, actorId, trimmedReason);
      }
      case "general_procurement": {
        const row = await this.prisma.generalProcurement.findUnique({
          where: { id: instance.businessId },
          select: { id: true, revision: true }
        });
        if (!row) throw new NotFoundException("综合采购申请不存在");
        const service = this.resolveService<GeneralProcurementService>(
          "GeneralProcurementService",
          "综合采购申请"
        );
        return service.withdraw(instance.businessId, actorId, {
          revision: row.revision,
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "temporary_contract_advance": {
        const service = this.resolveService<TemporaryContractAdvanceService>(
          "TemporaryContractAdvanceService",
          "待补合同暂付款"
        );
        return service.withdrawApproval(instance.businessId, actorId, instance.id, trimmedReason);
      }
      case "project_expense_request": {
        const row = await this.prisma.projectExpenseRequest.findUnique({
          where: { id: instance.businessId },
          select: { id: true, projectId: true, updatedAt: true }
        });
        if (!row) throw new NotFoundException("项目支出申请不存在");
        const service = this.resolveService<ProjectExpenseService>(
          "ProjectExpenseService",
          "项目支出申请"
        );
        return service.withdrawApproval(row.projectId, row.id, actorId, {
          expectedExpenseUpdatedAt: row.updatedAt.toISOString(),
          expectedApprovalInstanceId: instance.id,
          expectedNodeIndex: instance.currentNodeIndex,
          expectedApprovalUpdatedAt: instance.updatedAt.toISOString(),
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "company_transfer": {
        const service = this.resolveService<CompanyTransferService>(
          "CompanyTransferService",
          "公司互转"
        );
        return service.decide(actorId, instance.businessId, {
          action: "withdraw",
          comment: trimmedReason
        });
      }
      case "registered_principal_return": {
        const row = await this.prisma.registeredPrincipalReturnApplication.findUnique({
          where: { id: instance.businessId },
          select: { id: true, revision: true }
        });
        if (!row) throw new NotFoundException("垫资本金归还申请不存在");
        const service = this.resolveService<FundPrincipalReturnService>(
          "FundPrincipalReturnService",
          "垫资本金归还"
        );
        return service.act(actorId, row.id, {
          action: "withdraw",
          expectedRevision: row.revision,
          idempotencyKey: randomUUID(),
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "outbound_loan": {
        const row = await this.prisma.outboundLoan.findUnique({
          where: { id: instance.businessId },
          select: { id: true, revision: true }
        });
        if (!row) throw new NotFoundException("对外出借单据不存在");
        const service = this.resolveService<OutboundLoanService>("OutboundLoanService", "对外出借");
        return service.actApproval(actorId, row.id, {
          action: "withdraw",
          expectedRevision: row.revision,
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "outbound_loan_write_off": {
        const service = this.resolveService<OutboundLoanWriteOffService>(
          "OutboundLoanWriteOffService",
          "坏账核销"
        );
        return service.actApproval(actorId, instance.businessId, {
          action: "withdraw",
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "fund_account_balance_registration": {
        const service = this.resolveService<FundAccountService>(
          "FundAccountService",
          "资金余额更正"
        );
        return service.withdrawCorrection(actorId, instance.businessId, {
          expectedApprovalInstanceId: instance.id,
          idempotencyKey: randomUUID(),
          ...(trimmedReason ? { reviewNote: trimmedReason } : {})
        });
      }
      case "fund_execution_case": {
        const latest = await this.prisma.fundExecutionCase.findFirst({
          where: { caseKey: instance.businessId },
          orderBy: { revision: "desc" },
          select: { caseKey: true, revision: true }
        });
        if (!latest) throw new NotFoundException("资金执行案件不存在");
        const service = this.resolveService<FundExecutionService>(
          "FundExecutionService",
          "资金执行案件"
        );
        return service.withdrawCase(actorId, {
          caseId: latest.caseKey,
          expectedRevision: latest.revision,
          idempotencyKey: randomUUID(),
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "contract_work_completion": {
        const service = this.resolveService<ContractWorkCompletionApprovalService>(
          "ContractWorkCompletionApprovalService",
          "合同履约确认"
        );
        return service.withdrawByCompletionId(instance.businessId, actorId, {
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "temporary_contract_advance_expense_conversion": {
        const service = this.resolveService<TemporaryContractAdvanceService>(
          "TemporaryContractAdvanceService",
          "暂付款转无合同费用"
        );
        return service.withdrawExpenseConversionById(instance.businessId, actorId, {
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "project_financing_quota": {
        const service = this.resolveService<ProjectService>("ProjectService", "项目垫资额度");
        return service.withdrawProjectFinancingQuotaById(instance.businessId, actorId, {
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "project_settlement_exception_quota": {
        const service = this.resolveService<ProjectService>("ProjectService", "结算例外额度");
        return service.withdrawSettlementExceptionQuotaById(instance.businessId, actorId, {
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      case "actual_purchase_batch_correction": {
        const service = this.resolveService<ActualPurchaseBatchService>(
          "ActualPurchaseBatchService",
          "实际采购批次成本更正"
        );
        return service.withdrawCorrectionById(actorId, instance.businessId, {
          ...(trimmedReason ? { reason: trimmedReason } : {})
        });
      }
      default:
        throw new ConflictException("当前审批类型不支持直接撤回");
    }
  }
}
