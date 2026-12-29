import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { FileModule } from "../file/file.module";
import { ContractTaxFactsModule } from "../contract-tax-facts/contract-tax-facts.module";
import { ContractSimpleTakeoverController } from "./contract-simple-takeover.controller";
import { ContractSimpleTakeoverCorrectionService } from "./contract-simple-takeover-correction.service";
import { ContractSimpleTakeoverService } from "./contract-simple-takeover.service";
import { ContractTakeoverBalanceService } from "./contract-takeover-balance.service";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { SecurityModule } from "../security/security.module";

@Module({
  imports: [
    ApprovalModule,
    AuditModule,
    AuthModule,
    FileModule,
    ContractTaxFactsModule,
    OperatingLedgerModule,
    SecurityModule
  ],
  controllers: [ContractSimpleTakeoverController],
  providers: [
    ContractTakeoverBalanceService,
    ContractSimpleTakeoverService,
    ContractSimpleTakeoverCorrectionService
  ],
  exports: [
    ContractTakeoverBalanceService,
    ContractSimpleTakeoverService,
    ContractSimpleTakeoverCorrectionService
  ]
})
export class ContractTakeoverModule {}
