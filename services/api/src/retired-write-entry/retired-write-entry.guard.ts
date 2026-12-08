import {
  type CanActivate,
  type ExecutionContext,
  GoneException,
  Injectable
} from "@nestjs/common";

export type RetiredWriteEntry = Readonly<{
  controller: string;
  handler: string;
}>;

export const RETIRED_WRITE_ENTRIES: readonly RetiredWriteEntry[] = [
  { controller: "BusinessPartyController", handler: "addContractParty" },
  { controller: "BusinessPartyController", handler: "removeContractParty" },
  { controller: "BusinessPartyController", handler: "updateContractPartyRole" },
  { controller: "ExpenseClaimController", handler: "confirmRepayment" },
  { controller: "ExpenseClaimController", handler: "generateLoanFinalDisbursementPdf" },
  { controller: "ExpenseClaimController", handler: "recordLoanDisbursement" },
  { controller: "ExpenseClaimController", handler: "recordRepayment" },
  { controller: "ExpenseClaimController", handler: "reverseRepayment" },
  { controller: "ExpenseClaimController", handler: "uploadDisbursementVoucherFile" },
  { controller: "ExpenseClaimController", handler: "uploadRepaymentVoucherFile" },
  { controller: "MeController", handler: "uploadSignature" },
  {
    controller: "OrganizationController",
    handler: "previewRoleRemovalBatch"
  },
  { controller: "PaymentController", handler: "remindApproval" },
  { controller: "ProjectController", handler: "recordProxyPayment" },
  { controller: "ProjectController", handler: "recordReceipt" },
  { controller: "ProjectController", handler: "requestProjectFinancingQuota" },
  { controller: "ProjectController", handler: "requestSettlementExceptionQuota" },
  { controller: "ProjectController", handler: "reviewSettlementExceptionQuota" },
  { controller: "ProjectController", handler: "uploadProjectFinancingQuotaPrivateFile" },
  { controller: "ProjectExpenseController", handler: "confirmPurchaseReceipt" },
  { controller: "VatRateOptionController", handler: "create" },
  { controller: "VatRateOptionController", handler: "update" }
] as const;

const RETIRED_WRITE_ENTRY_KEYS = new Set(
  RETIRED_WRITE_ENTRIES.map(
    (entry) => `${entry.controller}.${entry.handler}`
  )
);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

@Injectable()
export class RetiredWriteEntryGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const method = context.switchToHttp().getRequest<{ method?: string }>().method;
    if (!method || SAFE_METHODS.has(method.toUpperCase())) return true;

    const key = `${context.getClass().name}.${context.getHandler().name}`;
    if (!RETIRED_WRITE_ENTRY_KEYS.has(key)) return true;

    throw new GoneException({
      statusCode: 410,
      code: "OLD_WRITE_ENTRY_RETIRED",
      message: "该旧办理入口已停止使用，请返回当前业务页面办理"
    });
  }
}
