import { OPERATIONAL_WRITE_MODULES as sharedModules } from "../../scripts/operational-write-freeze-policy.cjs";

export const OPERATIONAL_WRITE_MODULES = sharedModules;

export type OperationalWriteModule = (typeof OPERATIONAL_WRITE_MODULES)[number];

/**
 * Central, fail-closed classification for every Nest controller that currently
 * exposes POST, PUT, PATCH, or DELETE handlers. Class names are intentionally
 * used instead of URL prefixes: a controller rename or a new mutation fails the
 * static classification test and is rejected whenever it reaches the guard.
 */
export const OPERATIONAL_WRITE_CONTROLLER_MODULES: Readonly<
  Record<string, OperationalWriteModule>
> = Object.freeze({
  ActualPurchaseBatchController: "procurement",
  ApprovalDelegationController: "approval",
  ApprovalFormController: "approval",
  ArchiveController: "files",
  AffiliateClearingAuthorityController: "finance",
  ApprovalProgressController: "approval",
  AuthController: "account",
  BusinessEntryDefinitionController: "project",
  BusinessPartyController: "master_data",
  CompanyEntityController: "master_data",
  ContractBillController: "contract",
  ContractEconomicReviewController: "contract",
  ContractInvoiceReceiptController: "finance",
  ContractProxyExecutionController: "finance",
  ContractBankVerificationController: "finance",
  UpwardContractAmountController: "contract",
  UpwardReceiptMatchController: "finance",
  ContractController: "contract",
  ContractDocumentController: "contract",
  ContractDraftBillExcelController: "contract",
  ContractDraftController: "contract",
  ContractHtmlDocumentController: "contract",
  ContractSimpleWorkbenchController: "contract",
  ContractRichTemplateController: "contract",
  ContractEndedApplicationRetentionController: "contract",
  ContractTakeoverController: "contract",
  ContractSimpleTakeoverController: "contract",
  ContractTemplateController: "contract",
  ContractWorkbenchController: "contract",
  DraftRetentionController: "operations",
  ExpenseClaimController: "expense",
  ExternalContractApplicationController: "contract",
  GeneralProcurementController: "procurement",
  FileController: "files",
  FundAccountAdvanceController: "finance",
  FundAccountCashReturnController: "finance",
  FundAccountController: "finance",
  NonOperatingIncomeController: "finance",
  CompanyPoolReceiptController: "finance",
  ContractLegacyDebtOffsetController: "finance",
  FundAccountTransferController: "finance",
  FundPrincipalReturnController: "finance",
  BankFeeController: "finance",
  OfflinePaidBackfillController: "finance",
  OutboundLoanController: "finance",
  OutboundLoanRepaymentController: "finance",
  OutboundLoanWriteOffController: "finance",
  LoanBilateralOffsetController: "finance",
  PrincipalRepaymentBackfillController: "finance",
  PublicCashHandoverController: "finance",
  FundExecutionController: "finance",
  FundMovementController: "finance",
  CompanyTransferController: "finance",
  HistoryExpenseController: "expense",
  CompanyHistoryExpenseController: "expense",
  HistoricalFinancialTakeoverController: "finance",
  JxcSsoController: "account",
  ClearingController: "finance",
  MeController: "account",
  NecessaryExpenseReserveController: "finance",
  ProjectFundDisputeController: "finance",
  ProjectCloseProfitController: "finance",
  OrganizationController: "organization",
  ProjectRosterManagementController: "organization",
  EmployeeOnboardingController: "organization",
  AccountSecurityController: "account",
  OperatingCostAttributionController: "finance",
  OperatingProjectionController: "finance",
  OperatingTakeoverController: "project",
  OtherProjectPaymentController: "expense",
  PaymentController: "payment",
  PaymentFinancialController: "payment",
  PaymentPlanController: "payment",
  RegisteredPaymentExecutionController: "payment",
  ProjectController: "project",
  ProjectExpenseController: "expense",
  SettlementController: "settlement",
  SignedContractSettlementController: "settlement",
  SettlementTemplateWorkbenchController: "settlement",
  SettlementWorkbenchController: "settlement",
  SpotProcurementController: "procurement",
  SpotProcurementInvoiceController: "procurement",
  SpotProcurementPaymentController: "procurement",
  SpotProcurementReceiptController: "procurement",
  TemporaryContractAdvanceController: "payment",
  UserFormDraftController: "account"
});

export const OPERATIONAL_WRITE_CONTROLLER_EXTRA_MODULES: Readonly<
  Record<string, readonly OperationalWriteModule[]>
> = Object.freeze({
  OperatingTakeoverController: ["finance"]
});

/**
 * ProjectController financial/operating-ledger/fund/credit write handlers that
 * must be blocked during BOTH a `project` freeze and a `finance` freeze.
 */
export const PROJECT_FINANCE_WRITE_ACTIONS: ReadonlySet<string> = new Set([
  "ProjectController.recordOwnerSettlement",
  "ProjectController.uploadOwnerSettlementFile",
  "ProjectController.recordOwnerPayment",
  "ProjectController.uploadOwnerPaymentFile",
  "ProjectController.recordUpstreamFundFact",
  "ProjectController.uploadUpstreamFundPrivateFile",
  "ProjectController.confirmUpstreamFundFact",
  "ProjectController.recordConstructionEnterpriseDeduction",
  "ProjectController.requestConstructionPaymentCorrection",
  "ProjectController.confirmConstructionPaymentCorrection",
  "ProjectController.recordAffiliateCompanyContract",
  "ProjectController.uploadAffiliateCompanyContractPrivateFile",
  "ProjectController.confirmAffiliateCompanyContract",
  "ProjectController.recordAffiliateContractFact",
  "ProjectController.uploadAffiliateContractPrivateFile",
  "ProjectController.confirmAffiliateContractFact",
  "ProjectController.voidAffiliateContractFact",
  "ProjectController.recordAffiliateSettlementFact",
  "ProjectController.uploadAffiliateSettlementPrivateFile",
  "ProjectController.confirmAffiliateSettlementFact",
  "ProjectController.recordAffiliatePaymentFact",
  "ProjectController.uploadAffiliatePaymentPrivateFile",
  "ProjectController.confirmAffiliatePaymentFact",
  "ProjectController.supplementAffiliateBusinessEvidence",
  "ProjectController.uploadAffiliateBusinessEvidencePrivateFile",
  "ProjectController.recordUpstreamSettlement",
  "ProjectController.confirmUpstreamSettlement",
  "ProjectController.reviewProjectFinancingQuota",
  "ProjectController.terminateProjectFinancingQuota",
  "ProjectController.withdrawProjectFinancingQuota",
  "ProjectController.updateProjectFinancingQuotaDraft",
  "ProjectController.resubmitProjectFinancingQuota",
  "ProjectController.abandonProjectFinancingQuota",
  "ProjectController.withdrawSettlementExceptionQuota",
  "ProjectController.updateSettlementExceptionQuotaDraft",
  "ProjectController.resubmitSettlementExceptionQuota",
  "ProjectController.abandonSettlementExceptionQuota"
]);

/**
 * Pure project basic-profile / master-data / owner-contract handlers on
 * ProjectController that remain governed solely by the `project` write freeze.
 */
export const PROJECT_NON_FINANCE_WRITE_ACTIONS: ReadonlySet<string> = new Set([
  "ProjectController.create",
  "ProjectController.validateCreation",
  "ProjectController.update",
  "ProjectController.updateStatus",
  "ProjectController.updateOperatingProfile",
  "ProjectController.assignConstructionEnterprise",
  "ProjectController.adjustConstructionEnterpriseEffectiveDate",
  "ProjectController.assignSelfOperatedGeneralContractor",
  "ProjectController.addParticipatingCompany",
  "ProjectController.deactivateParticipatingCompany",
  "ProjectController.validateParticipatingCompanyDeactivation",
  "ProjectController.removeParticipatingCompany",
  "ProjectController.assignAffiliate",
  "ProjectController.uploadOwnerContractFile",
  "ProjectController.recordOwnerContract",
  "ProjectController.confirmOwnerContract",
  "ProjectController.returnOwnerContract",
  "ProjectController.withdrawOwnerContract",
  "ProjectController.updateOwnerContractDraft",
  "ProjectController.resubmitOwnerContract",
  "ProjectController.abandonOwnerContract",
  "ProjectController.voidOwnerContract",
  "ProjectController.recordOwnerContractSupplement",
  "ProjectController.confirmOwnerContractSupplement",
  "ProjectController.returnOwnerContractSupplement",
  "ProjectController.withdrawOwnerContractSupplement",
  "ProjectController.updateOwnerContractSupplementDraft",
  "ProjectController.resubmitOwnerContractSupplement",
  "ProjectController.abandonOwnerContractSupplement",
  "ProjectController.voidOwnerContractSupplement"
]);

/**
 * POST/PATCH actions that must remain available while business writes are
 * frozen so an operator and read-only users can authenticate safely.
 */
export const OPERATIONAL_WRITE_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  "AuthController.changePassword",
  "AuthController.login",
  "AuthController.logout",
  "AuthController.refresh",
  "AuthController.resendTwoFactor",
  "AuthController.revokeOtherSessions",
  "AuthController.revokeSession",
  "AuthController.verifyPassword",
  "AuthController.verifyTwoFactor"
]);

export function operationalWriteActionKey(
  controller: object,
  handler: object
): string {
  const controllerName =
    typeof controller === "function" ? controller.name : controller.constructor.name;
  const handlerName = typeof handler === "function" ? handler.name : "";
  return `${controllerName}.${handlerName}`;
}

export function operationalWriteModuleFor(
  controller: object,
  request?: { params?: Record<string, string | undefined> }
) {
  const controllerName =
    typeof controller === "function" ? controller.name : controller.constructor.name;
  if (
    controllerName === "BusinessEntryDefinitionController" &&
    request?.params?.sceneKey === "business_party"
  ) {
    return "master_data" as const;
  }
  return OPERATIONAL_WRITE_CONTROLLER_MODULES[controllerName];
}

export function operationalWriteModulesFor(
  controller: object,
  handler?: object,
  request?: { params?: Record<string, string | undefined> }
): readonly OperationalWriteModule[] {
  const primary = operationalWriteModuleFor(controller, request);
  if (!primary) return [];

  const controllerName =
    typeof controller === "function" ? controller.name : controller.constructor.name;
  const extra = OPERATIONAL_WRITE_CONTROLLER_EXTRA_MODULES[controllerName] ?? [];
  const actionKey = handler ? operationalWriteActionKey(controller, handler) : "";

  if (controllerName === "ProjectController") {
    const includesFinance =
      PROJECT_FINANCE_WRITE_ACTIONS.has(actionKey) ||
      (actionKey !== "" && !PROJECT_NON_FINANCE_WRITE_ACTIONS.has(actionKey));
    return includesFinance ? [primary, "finance"] : [primary];
  }

  return extra.length > 0 ? [...new Set([primary, ...extra])] : [primary];
}
