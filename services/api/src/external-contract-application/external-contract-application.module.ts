import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContractModule } from "../contract/contract.module";
import { FileModule } from "../file/file.module";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { ExternalContractApplicationController } from "./external-contract-application.controller";
import { ExternalContractApplicationService } from "./external-contract-application.service";

@Module({
  imports: [
    ApprovalModule,
    AuditModule,
    AuthModule,
    ContractModule,
    FileModule,
    OperatingLedgerModule
  ],
  controllers: [ExternalContractApplicationController],
  providers: [ExternalContractApplicationService],
  exports: [ExternalContractApplicationService]
})
export class ExternalContractApplicationModule {}
