import { FundBalanceNoticeWorker } from "./fund-balance-notice-worker";
import { ApprovalModule } from "../approval/approval.module";
import { FundBalanceReviewNotificationService } from "./fund-balance-review-notification.service";
import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { FileModule } from "../file/file.module";
import { FundAccountAdvanceController } from "./fund-account-advance.controller";
import { FundAccountAdvanceService } from "./fund-account-advance.service";
import { BankFeeController } from "./bank-fee.controller";
import { BankFeeService } from "./bank-fee.service";
import { CompanyPoolReceiptController } from "./company-pool-receipt.controller";
import { CompanyPoolReceiptService } from "./company-pool-receipt.service";
import { ContractLegacyDebtOffsetController } from "./contract-legacy-debt-offset.controller";
import { ContractLegacyDebtOffsetService } from "./contract-legacy-debt-offset.service";
import { FundAccountCashReturnController } from "./fund-account-cash-return.controller";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";
import { FundAccountController } from "./fund-account.controller";
import { FundAccountLedgerController } from "./fund-account-ledger.controller";
import { FundAccountLedgerExcelService } from "./fund-account-ledger-excel.service";
import { InternalBankLedgerController } from "./internal-bank-ledger.controller";
import { InternalBankLedgerService } from "./internal-bank-ledger.service";
import { FundAccountTransferController } from "./fund-account-transfer.controller";
import { FundAccountTransferNotificationService } from "./fund-account-transfer-notification.service";
import { FundAccountTransferService } from "./fund-account-transfer.service";
import { FundPrincipalReturnController } from "./fund-principal-return.controller";
import { FundPrincipalReturnNotificationService } from "./fund-principal-return-notification.service";
import { FundPrincipalReturnService } from "./fund-principal-return.service";
import { FundReceiptReviewNotificationService } from "./fund-receipt-review-notification.service";
import { FundAccountService } from "./fund-account.service";
import { NonOperatingIncomeController } from "./non-operating-income.controller";
import { NonOperatingIncomeService } from "./non-operating-income.service";
import { OfflinePaidBackfillController } from "./offline-paid-backfill.controller";
import { OfflinePaidBackfillService } from "./offline-paid-backfill.service";
import { PrincipalRepaymentBackfillController } from "./principal-repayment-backfill.controller";
import { PrincipalRepaymentBackfillService } from "./principal-repayment-backfill.service";
import { PublicCashHandoverController } from "./public-cash-handover.controller";
import { PublicCashHandoverService } from "./public-cash-handover.service";

@Module({
  imports: [AuthModule, AuditModule, ApprovalModule, FileModule],
  controllers: [
    FundPrincipalReturnController,
    FundAccountController,
    FundAccountLedgerController,
    InternalBankLedgerController,
    FundAccountTransferController,
    FundAccountAdvanceController,
    FundAccountCashReturnController,
    NonOperatingIncomeController,
    CompanyPoolReceiptController,
    ContractLegacyDebtOffsetController,
    OfflinePaidBackfillController,
    PrincipalRepaymentBackfillController,
    BankFeeController,
    PublicCashHandoverController
  ],
  providers: [
    FundBalanceNoticeWorker,
    FundBalanceReviewNotificationService,
    FundAccountTransferNotificationService,
    FundAccountService,
    FundAccountLedgerExcelService,
    InternalBankLedgerService,
    FundAccountTransferService,
    FundAccountAdvanceService,
    FundAccountCashReturnService,
    NonOperatingIncomeService,
    CompanyPoolReceiptService,
    ContractLegacyDebtOffsetService,
    OfflinePaidBackfillService,
    PrincipalRepaymentBackfillService,
    BankFeeService,
    PublicCashHandoverService,
    FundPrincipalReturnService,
    FundPrincipalReturnNotificationService,
    FundReceiptReviewNotificationService
  ],
  exports: [
    FundAccountService,
    FundAccountLedgerExcelService,
    InternalBankLedgerService,
    BankFeeService,
    FundReceiptReviewNotificationService
  ],
})
export class FundAccountModule {}
