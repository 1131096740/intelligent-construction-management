import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { ContractClassificationPreflightService } from "./contract-classification-preflight.service";
import { ContractEconomicReviewController } from "./contract-economic-review.controller";
import { ContractEconomicReviewService } from "./contract-economic-review.service";
import { ContractRelationshipLedgerController } from "./contract-relationship-ledger.controller";
import { ContractRelationshipLedgerService } from "./contract-relationship-ledger.service";
import { EconomicFinanceNotificationService } from "./economic-finance-notification.service";

@Module({
  imports: [AuthModule, AuditModule, OperatingLedgerModule, ApprovalModule],
  controllers: [ContractRelationshipLedgerController, ContractEconomicReviewController],
  providers: [
    ContractClassificationPreflightService,
    ContractRelationshipLedgerService,
    EconomicFinanceNotificationService,
    ContractEconomicReviewService
  ],
  exports: [ContractRelationshipLedgerService]
})
export class ContractRelationshipLedgerModule {}
