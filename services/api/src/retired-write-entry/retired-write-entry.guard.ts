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
  { controller: "ContractBillController", handler: "addRow" },
  { controller: "ContractBillController", handler: "deleteRow" },
  { controller: "ContractBillController", handler: "reorderRows" },
  { controller: "ContractBillController", handler: "replaceRows" },
  { controller: "ContractBillController", handler: "updateRow" },
  { controller: "ContractBillExcelController", handler: "applyImport" },
  { controller: "ContractBillExcelController", handler: "previewImport" },
  { controller: "ContractBillTransitionController", handler: "confirm" },
  { controller: "ContractBillTransitionController", handler: "discard" },
  { controller: "ContractBillTransitionController", handler: "save" },
  { controller: "ContractController", handler: "approveGovernedSeal" },
  { controller: "ContractController", handler: "approveSeal" },
  { controller: "ContractController", handler: "completeGovernedSeal" },
  { controller: "ContractController", handler: "copyAbandonedDraft" },
  { controller: "ContractController", handler: "createChangeDraft" },
  { controller: "ContractController", handler: "remindApproval" },
  { controller: "ContractController", handler: "submitApproval" },
  { controller: "ContractController", handler: "uploadFormalApprovalFile" },
  { controller: "ContractDocumentController", handler: "closeNegotiationRound" },
  {
    controller: "ContractDocumentController",
    handler: "createOfflineRevisionPreviewDownloadTicket"
  },
  { controller: "ContractDocumentController", handler: "disposeDifference" },
  { controller: "ContractDocumentController", handler: "openNegotiationRound" },
  { controller: "ContractDocumentController", handler: "retryOfflineRevision" },
  { controller: "ContractDocumentController", handler: "uploadOfflineRevision" },
  { controller: "ContractNumberRuleController", handler: "create" },
  { controller: "ContractNumberRuleController", handler: "stop" },
  { controller: "ContractNumberRuleController", handler: "update" },
  { controller: "ContractTakeoverController", handler: "confirm" },
  { controller: "ContractTemplateController", handler: "cloneVersion" },
  { controller: "ContractTemplateController", handler: "createBusinessScenario" },
  { controller: "ContractTemplateController", handler: "createClause" },
  {
    controller: "ContractTemplateController",
    handler: "createScenarioTemplateMapping"
  },
  { controller: "ContractTemplateController", handler: "createTemplate" },
  { controller: "ContractTemplateController", handler: "discardClauseVersion" },
  { controller: "ContractTemplateController", handler: "discardLayout" },
  { controller: "ContractTemplateController", handler: "discardVersion" },
  { controller: "ContractTemplateController", handler: "publishClauseVersion" },
  { controller: "ContractTemplateController", handler: "publishVersion" },
  { controller: "ContractTemplateController", handler: "revokeLayout" },
  { controller: "ContractTemplateController", handler: "revokeVersion" },
  { controller: "ContractTemplateController", handler: "stopVersion" },
  { controller: "ContractTemplateController", handler: "submitClauseVersion" },
  { controller: "ContractTemplateController", handler: "submitVersion" },
  { controller: "ContractTemplateController", handler: "updateBusinessScenario" },
  { controller: "ContractTemplateController", handler: "updateDraftVersion" },
  {
    controller: "ContractTemplateController",
    handler: "updateScenarioTemplateMapping"
  },
  { controller: "ContractWorkbenchController", handler: "createCheckpoint" },
  { controller: "ContractWorkbenchController", handler: "restore" },
  { controller: "ContractWorkbenchController", handler: "restoreCheckpoint" },
  { controller: "ContractWorkbenchController", handler: "save" },
  { controller: "ContractWorkbenchController", handler: "void" },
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
