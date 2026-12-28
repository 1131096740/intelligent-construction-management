import { ExpenseClaimFundingNotificationService } from "./expense-claim-funding-notification.service";
import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { ApprovalModule } from "../approval/approval.module";
import { AuthModule } from "../auth/auth.module";
import { BusinessNumberModule } from "../business-number/business-number.module";
import { FileModule } from "../file/file.module";
import { FundAccountModule } from "../fund-account/fund-account.module";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { ProjectFundingModule } from "../project-funding/project-funding.module";
import { ExpenseClaimController } from "./expense-claim.controller";
import { ExpenseClaimCorrectionService } from "./expense-claim-correction.service";
import { ExpenseClaimPaymentBatchService } from "./expense-claim-payment-batch.service";
import { ExpenseClaimPaymentRefundService } from "./expense-claim-payment-refund.service";
import { ExpenseClaimService } from "./expense-claim.service";

@Module({
  imports: [
    ApprovalModule,
    AuditModule,
    AuthModule,
    BusinessNumberModule,
    FileModule,
    FundAccountModule,
    OperatingLedgerModule,
    ProjectFundingModule
  ],
  controllers: [ExpenseClaimController],
  providers: [
    ExpenseClaimService,
    ExpenseClaimFundingNotificationService,
    ExpenseClaimPaymentBatchService,
    ExpenseClaimPaymentRefundService,
    ExpenseClaimCorrectionService
  ]
})
export class ExpenseClaimModule {}
