import {CompanyTransferModule} from "./company-transfer/company-transfer.module";
import { ContractRelationshipLedgerModule } from "./contract-ledger/contract-relationship-ledger.module";
import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { RequestAuthContextMiddleware } from "./auth/request-auth-context";
import { RequestIdMiddleware } from "./common/request-id.middleware";
import { ArchiveModule } from "./archive/archive.module";
import { ApprovalModule } from "./approval/approval.module";
import { ApprovalInsightsModule } from "./approval-insights/approval-insights.module";
import { AuditModule } from "./audit/audit.module";
import { AuthModule } from "./auth/auth.module";
import { BusinessPartyModule } from "./business-party/business-party.module";
import { BusinessEntryDefinitionModule } from "./business-entry-definition/business-entry-definition.module";
import { ClearingModule } from "./clearing/clearing.module";
import { CompanyEntityModule } from "./company-entity/company-entity.module";
import { ContractBillModule } from "./contract-bill/contract-bill.module";
import { ContractDocumentModule } from "./contract-document/contract-document.module";
import { ContractDocumentWorkerModule } from "./contract-document/contract-document-worker.module";
import { ContractModule } from "./contract/contract.module";
import { ContractTemplateModule } from "./contract-template/contract-template.module";
import { ContractTakeoverModule } from "./contract-takeover/contract-takeover.module";
import { ExternalContractApplicationModule } from "./external-contract-application/external-contract-application.module";
import { ContractHtmlDocumentModule } from "./contract-html-document/contract-html-document.module";
import { ContractInvoiceReceiptModule } from "./contract-invoice-receipt/contract-invoice-receipt.module";
import { ContractWorkbenchModule } from "./contract-workbench/contract-workbench.module";
import { DatabaseModule } from "./database/database.module";
import { FileModule } from "./file/file.module";
import { FinanceReportsModule } from "./finance-reports/finance-reports.module";
import { DraftRetentionModule } from "./draft-retention/draft-retention.module";
import { ContractEndedApplicationRetentionModule } from "./contract-ended-retention/contract-ended-retention.module";
import { ContractEndedApplicationPurgeModule } from "./contract-ended-purge/contract-ended-application-purge.module";
import { ActualPurchaseBatchModule } from "./actual-purchase/actual-purchase-batch.module";
import { GeneralProcurementModule } from "./general-procurement/general-procurement.module";
import { ExpenseClaimModule } from "./expense-claim/expense-claim.module";
import { FundAccountModule } from "./fund-account/fund-account.module";
import { OutboundLoanModule } from "./outbound-loan/outbound-loan.module";
import { LoanLedgerModule } from "./loan-ledger/loan-ledger.module";
import { FundsWorkbenchModule } from "./funds-workbench/funds-workbench.module";
import { FundMovementModule } from "./fund-movement/fund-movement.module";
import { FundExecutionModule } from "./fund-execution/fund-execution.module";
import { HistoryExpenseModule } from "./history-expense/history-expense.module";
import { ApiShutdownStateService } from "./api-shutdown";
import { HealthController } from "./health.controller";
import { JxcSsoModule } from "./integrations/jxc/jxc-sso.module";
import { InvoiceLedgerModule } from "./invoice-ledger/invoice-ledger.module";
import { MeModule } from "./me/me.module";
import { OrganizationModule } from "./organization/organization.module";
import { FundFlowModule } from "./fund-flow/fund-flow.module";
import { OperatingLedgerModule } from "./operating-ledger/operating-ledger.module";
import { OperatingProjectionModule } from "./operating-projection/operating-projection.module";
import { OperatingTakeoverModule } from "./operating-takeover/operating-takeover.module";
import { PaymentModule } from "./payment/payment.module";
import { PaymentPlanModule } from "./payment-plan/payment-plan.module";
import { PdfModule } from "./pdf/pdf.module";
import { SecurityModule } from "./security/security.module";
import { StatementsModule } from "./statements/statements.module";
import { SystemHealthModule } from "./system-health/system-health.module";
import { ProjectExpenseModule } from "./project-expense/project-expense.module";
import { ProjectCloseProfitModule } from "./project-close-profit/project-close-profit.module";
import { ProjectModule } from "./project/project.module";
import { ProjectOperatingConstraintFilter } from "./project/project-operating-constraint.filter";
import { SettlementModule } from "./settlement/settlement.module";
import { SpotProcurementModule } from "./spot-procurement/spot-procurement.module";
import { NecessaryExpenseReserveModule } from "./necessary-expense-reserve/necessary-expense-reserve.module";
import { ProjectFundDisputeModule } from "./project-fund-dispute/project-fund-dispute.module";
import { TemporaryContractAdvanceModule } from "./temporary-contract-advance/temporary-contract-advance.module";
import { UserFormDraftModule } from "./user-form-draft/user-form-draft.module";

@Module({
  imports: [
    ContractRelationshipLedgerModule,
    DatabaseModule,
    OrganizationModule,
    ProjectModule,
    StatementsModule,
    ContractModule,
    ContractBillModule,
    ContractDocumentModule,
    ContractDocumentWorkerModule,
    ContractWorkbenchModule,
    ContractHtmlDocumentModule,
    ContractInvoiceReceiptModule,
    ContractTemplateModule,
    ContractTakeoverModule,
    ExternalContractApplicationModule,
    BusinessPartyModule,
    BusinessEntryDefinitionModule,
    ClearingModule,
    CompanyEntityModule,
    OperatingLedgerModule,
    FundFlowModule,
    OperatingProjectionModule,
    OperatingTakeoverModule,
    SettlementModule,
    PaymentModule,
    PaymentPlanModule,
    TemporaryContractAdvanceModule,
    ProjectExpenseModule,
    ProjectCloseProfitModule,
    ExpenseClaimModule,
    ActualPurchaseBatchModule,
    GeneralProcurementModule,
    FundsWorkbenchModule,
    FundAccountModule,
    OutboundLoanModule,
    LoanLedgerModule,
    FundMovementModule,
    CompanyTransferModule,
    FundExecutionModule,
    HistoryExpenseModule,
    SpotProcurementModule,
    NecessaryExpenseReserveModule,
    ProjectFundDisputeModule,
    InvoiceLedgerModule,
    ApprovalModule,
    ApprovalInsightsModule,
    FileModule,
    FinanceReportsModule,
    DraftRetentionModule,
    ContractEndedApplicationRetentionModule,
    ContractEndedApplicationPurgeModule,
    MeModule,
    ArchiveModule,
    AuditModule,
    AuthModule,
    JxcSsoModule,
    PdfModule,
    SecurityModule,
    SystemHealthModule,
    UserFormDraftModule
  ],
  controllers: [HealthController],
  providers: [
    ApiShutdownStateService,
    { provide: APP_FILTER, useClass: ProjectOperatingConstraintFilter }
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware, RequestAuthContextMiddleware).forRoutes("*");
  }
}
