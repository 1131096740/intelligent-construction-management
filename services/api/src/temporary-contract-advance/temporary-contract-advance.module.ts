import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BusinessNumberModule } from "../business-number/business-number.module";
import { FileModule } from "../file/file.module";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { ProjectFundingModule } from "../project-funding/project-funding.module";
import { TemporaryContractAdvanceController } from "./temporary-contract-advance.controller";
import { TemporaryContractAdvanceNotificationService } from "./temporary-contract-advance-notification.service";
import { TemporaryContractAdvanceService } from "./temporary-contract-advance.service";

@Module({
  imports: [
    AuthModule,
    AuditModule,
    ApprovalModule,
    BusinessNumberModule,
    FileModule,
    ProjectFundingModule,
    OperatingLedgerModule
  ],
  controllers: [TemporaryContractAdvanceController],
  providers: [TemporaryContractAdvanceService, TemporaryContractAdvanceNotificationService],
  exports: [TemporaryContractAdvanceService]
})
export class TemporaryContractAdvanceModule {}
