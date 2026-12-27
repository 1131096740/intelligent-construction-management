import { CONTRACT_WORK_COMPLETION_SOURCE, ContractWorkCompletionOperatingSourceAdapter } from "../contract/contract-work-completion-operating-source.adapter";
import { CompanyTransferCanonicalCorrectionSource, COMPANY_TRANSFER_DEBT_CORRECTION_SOURCE } from "../company-transfer/company-transfer-canonical-correction";
import {CompanyTransferOperatingSourceAdapter} from "../company-transfer/company-transfer-operating-source.adapter";
import {FundCounterpartyCashAdapter} from "../contract-ledger/fund-counterparty-cash.adapter";
import { UpwardReceiptMatchOperatingSourceAdapter } from "../contract-ledger/upward-receipt-match-operating-source.adapter";
import { ContractProxyOperatingSourceAdapter } from "../contract-ledger/contract-proxy-operating-source.adapter";
import { ContractEconomicReviewOperatingSourceAdapter } from "../contract-ledger/contract-economic-review-operating-source.adapter";
import { ContractOperatingSourceAdapter } from "../contract/contract-operating-source.adapter";
import { Module } from "@nestjs/common";

import {
  EmployeeProjectLoanEntryOperatingSourceAdapter,
  EMPLOYEE_PROJECT_LOAN_ENTRY_SOURCE_TYPE,
  ExpenseClaimApprovalOperatingSourceAdapter,
  EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
  ExpenseClaimPaymentExecutionOperatingSourceAdapter,
  EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE
} from "../expense-claim/expense-claim-operating-source.adapter";
import {
  PaymentExecutionOperatingSourceAdapter,
  PAYMENT_EXECUTION_SOURCE_TYPE
} from "../payment/payment-operating-source.adapter";
import {
  ProjectAffiliatePaymentFactOperatingSourceAdapter,
  PROJECT_AFFILIATE_PAYMENT_FACT_SOURCE_TYPE,
  ProjectAffiliateContractFactOperatingSourceAdapter,
  PROJECT_AFFILIATE_CONTRACT_FACT_SOURCE_TYPE,
  ProjectAffiliateSettlementFactOperatingSourceAdapter,
  PROJECT_AFFILIATE_SETTLEMENT_FACT_SOURCE_TYPE,
  ProjectProxyPaymentOperatingSourceAdapter,
  PROJECT_PROXY_PAYMENT_SOURCE_TYPE,
  ProjectUpstreamFundFactOperatingSourceAdapter,
  PROJECT_UPSTREAM_FUND_SOURCE_TYPE,
  ProjectOwnerSettlementEntryOperatingSourceAdapter,
  PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
  ProjectUpstreamSettlementOperatingSourceAdapter,
  PROJECT_UPSTREAM_SETTLEMENT_SOURCE_TYPE
} from "../project/project-operating-source.adapter";
import {
  CONSTRUCTION_ENTERPRISE_FEE_SOURCE_TYPE,
  ConstructionEnterpriseFeeOperatingSourceAdapter
} from "../project/project-construction-enterprise-fee-operating-source.adapter";
import {
  SPOT_PROCUREMENT_INVOICE_RECORD_SOURCE_TYPE,
  SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
  SPOT_PROCUREMENT_PAYMENT_EXECUTION_SOURCE_TYPE,
  SPOT_PROCUREMENT_RECEIPT_REVIEW_SOURCE_TYPE,
  SPOT_PROCUREMENT_REFUND_SOURCE_TYPE,
  SpotProcurementInvoiceOperatingSourceAdapter,
  SpotProcurementPaymentApprovalOperatingSourceAdapter,
  SpotProcurementPaymentExecutionOperatingSourceAdapter,
  SpotProcurementReceiptOperatingSourceAdapter,
  SpotProcurementRefundOperatingSourceAdapter
} from "../spot-procurement/spot-procurement-operating-source.adapter";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  ContractTakeoverHistoricalPaymentOperatingSourceAdapter
} from "../contract-takeover/contract-takeover-operating-source.adapter";
import {
  OPERATING_TAKEOVER_SOURCE_TYPE,
  OperatingTakeoverSourceAdapter
} from "../operating-takeover/operating-takeover-source.adapter";
import { SettlementOperatingSourceAdapter } from "../settlement/settlement-operating-source.adapter";
import {
  SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE,
  SignedSettlementOperatingSourceAdapter
} from "../settlement/signed-settlement-operating-source.adapter";
import { AuthModule } from "../auth/auth.module";
import { AuditModule } from "../audit/audit.module";
import {
  CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
  ContractSignedChangeOperatingSourceAdapter
} from "./contract-signed-change-operating-source.adapter";
import { OperatingCostAttributionController } from "./operating-cost-attribution.controller";
import { OperatingCostAttributionService } from "./operating-cost-attribution.service";
import { OperatingLedgerService } from "./operating-ledger.service";
import { OperatingSourceAdapterRegistry } from "./operating-source-adapter";
import { OperatingSourceReplayService } from "./operating-source-replay.service";
import {
  NecessaryExpenseReserveOperatingSourceAdapter
} from "../necessary-expense-reserve/necessary-expense-reserve-operating-source.adapter";
import {
  NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE,
  PROJECT_FUND_DISPUTE_SOURCE_TYPE,
  type OperatingSourceType
} from "@jiangkong/shared-domain";
import {
  ProjectFundDisputeOperatingSourceAdapter
} from "../project-fund-dispute/project-fund-dispute-operating-source.adapter";
import { TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE } from "../temporary-contract-advance/temporary-contract-advance.domain";
import { TemporaryContractAdvanceOperatingSourceAdapter } from "../temporary-contract-advance/temporary-contract-advance-operating-source.adapter";
import {
  HISTORY_EXPENSE_CORRECTION_SOURCE_TYPE,
  HISTORY_EXPENSE_SOURCE_TYPE
} from "../history-expense/history-expense.domain";
import { HistoryExpenseOperatingSourceAdapter } from "../history-expense/history-expense.service";

export const OPERATING_SOURCE_TYPES = Object.freeze([
  "contract_version",
  CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
  "contract_economic_review",
  CONTRACT_WORK_COMPLETION_SOURCE,
  "contract_proxy_execution",
  "company_transfer_event",
  COMPANY_TRANSFER_DEBT_CORRECTION_SOURCE,
  "upward_receipt_match",
  "fund_execution_counterparty",
  PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
  PROJECT_UPSTREAM_SETTLEMENT_SOURCE_TYPE,
  PROJECT_UPSTREAM_FUND_SOURCE_TYPE,
  CONSTRUCTION_ENTERPRISE_FEE_SOURCE_TYPE,
  PROJECT_AFFILIATE_CONTRACT_FACT_SOURCE_TYPE,
  PROJECT_AFFILIATE_SETTLEMENT_FACT_SOURCE_TYPE,
  PROJECT_AFFILIATE_PAYMENT_FACT_SOURCE_TYPE,
  "settlement",
  SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE,
  PAYMENT_EXECUTION_SOURCE_TYPE,
  PROJECT_PROXY_PAYMENT_SOURCE_TYPE,
  EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
  EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
  EMPLOYEE_PROJECT_LOAN_ENTRY_SOURCE_TYPE,
  SPOT_PROCUREMENT_RECEIPT_REVIEW_SOURCE_TYPE,
  SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
  SPOT_PROCUREMENT_PAYMENT_EXECUTION_SOURCE_TYPE,
  SPOT_PROCUREMENT_REFUND_SOURCE_TYPE,
  SPOT_PROCUREMENT_INVOICE_RECORD_SOURCE_TYPE,
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  OPERATING_TAKEOVER_SOURCE_TYPE,
  HISTORY_EXPENSE_SOURCE_TYPE,
  HISTORY_EXPENSE_CORRECTION_SOURCE_TYPE,
  NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE,
  PROJECT_FUND_DISPUTE_SOURCE_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE
] as const satisfies readonly OperatingSourceType[]);

export function createOperatingSourceRegistry(): OperatingSourceAdapterRegistry {
  return new OperatingSourceAdapterRegistry(
    [
      new ContractOperatingSourceAdapter(),
      new ContractSignedChangeOperatingSourceAdapter(),
      new ContractEconomicReviewOperatingSourceAdapter(),
      new ContractWorkCompletionOperatingSourceAdapter(),
  new ContractProxyOperatingSourceAdapter(),
  new CompanyTransferOperatingSourceAdapter(),
      new CompanyTransferCanonicalCorrectionSource(),
      new UpwardReceiptMatchOperatingSourceAdapter(),new FundCounterpartyCashAdapter(),
      new ProjectOwnerSettlementEntryOperatingSourceAdapter(),
      new ProjectUpstreamSettlementOperatingSourceAdapter(),
      new ProjectUpstreamFundFactOperatingSourceAdapter(),
      new ConstructionEnterpriseFeeOperatingSourceAdapter(),
      new ProjectAffiliateContractFactOperatingSourceAdapter(),
      new ProjectAffiliateSettlementFactOperatingSourceAdapter(),
      new ProjectAffiliatePaymentFactOperatingSourceAdapter(),
      new SettlementOperatingSourceAdapter(),
      new SignedSettlementOperatingSourceAdapter(),
      new PaymentExecutionOperatingSourceAdapter(),
      new ProjectProxyPaymentOperatingSourceAdapter(),
      new ExpenseClaimApprovalOperatingSourceAdapter(),
      new ExpenseClaimPaymentExecutionOperatingSourceAdapter(),
      new EmployeeProjectLoanEntryOperatingSourceAdapter(),
      new SpotProcurementReceiptOperatingSourceAdapter(),
      new SpotProcurementPaymentApprovalOperatingSourceAdapter(),
      new SpotProcurementPaymentExecutionOperatingSourceAdapter(),
      new SpotProcurementRefundOperatingSourceAdapter(),
      new SpotProcurementInvoiceOperatingSourceAdapter(),
      new ContractTakeoverHistoricalPaymentOperatingSourceAdapter(),
      new OperatingTakeoverSourceAdapter(),
      new HistoryExpenseOperatingSourceAdapter(HISTORY_EXPENSE_SOURCE_TYPE),
      new HistoryExpenseOperatingSourceAdapter(HISTORY_EXPENSE_CORRECTION_SOURCE_TYPE),
      new NecessaryExpenseReserveOperatingSourceAdapter(),
      new ProjectFundDisputeOperatingSourceAdapter(),
      new TemporaryContractAdvanceOperatingSourceAdapter()
    ],
    OPERATING_SOURCE_TYPES
  );
}

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [OperatingCostAttributionController],
  providers: [
    OperatingCostAttributionService,
    OperatingLedgerService,
    {
      provide: OperatingSourceAdapterRegistry,
      useFactory: createOperatingSourceRegistry
    },
    OperatingSourceReplayService
  ],
  exports: [
    OperatingCostAttributionService,
    OperatingLedgerService,
    OperatingSourceAdapterRegistry,
    OperatingSourceReplayService
  ]
})
export class OperatingLedgerModule {}
