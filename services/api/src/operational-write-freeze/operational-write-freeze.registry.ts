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
  ContractBillExcelController: "contract",
  ContractBillTransitionController: "contract",
  ContractEconomicReviewController: "contract",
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
  ContractNumberRuleController: "contract",
  ContractTakeoverController: "contract",
  ContractSimpleTakeoverController: "contract",
  ContractTemplateController: "contract",
  ContractWorkbenchController: "contract",
  DraftRetentionController: "operations",
  ExpenseClaimController: "expense",
  GeneralProcurementController: "procurement",
  FileController: "files",
  FundAccountAdvanceController: "finance",
  FundAccountController: "finance",
  FundAccountTransferController: "finance",
  FundPrincipalReturnController: "finance",
  PublicCashHandoverController: "finance",
  FundExecutionController: "finance",
  FundMovementController: "finance",
  CompanyTransferController: "finance",
  HistoryExpenseController: "expense",
  CompanyHistoryExpenseController: "expense",
  HistoricalFinancialTakeoverController: "finance",
  HistoricalWageTakeoverController: "finance",
  InvoiceLedgerController: "finance",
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
  PayableRegistryController: "payment",
  PaymentController: "payment",
  PaymentFinancialController: "payment",
  RegisteredPaymentExecutionController: "payment",
  ProjectController: "project",
  ProjectExpenseController: "expense",
  SettlementController: "settlement",
  SignedContractSettlementController: "settlement",
  SettlementDraftController: "settlement",
  SettlementImportController: "settlement",
  SettlementTemplateGovernanceController: "settlement",
  SettlementTemplateWorkbenchController: "settlement",
  SettlementWorkbenchController: "settlement",
  SpotProcurementController: "procurement",
  SpotProcurementInvoiceController: "procurement",
  SpotProcurementPaymentController: "procurement",
  SpotProcurementReceiptController: "procurement",
  VatRateOptionController: "finance",
  WageStatementController: "finance"
});

/**
 * POST/PATCH actions that must remain available while business writes are
 * frozen so an operator and read-only users can authenticate safely.
 */
export const OPERATIONAL_WRITE_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  "AuthController.changePassword",
  "AuthController.login",
  "AuthController.logout",
  "AuthController.refresh",
  "AuthController.wxLogin"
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
