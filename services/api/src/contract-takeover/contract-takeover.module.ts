import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { FileModule } from "../file/file.module";
import { ContractTaxFactsModule } from "../contract-tax-facts/contract-tax-facts.module";
import { ContractSimpleTakeoverController } from "./contract-simple-takeover.controller";
import { ContractSimpleTakeoverCorrectionService } from "./contract-simple-takeover-correction.service";
import { ContractSimpleTakeoverService } from "./contract-simple-takeover.service";
import { ContractTakeoverActivationService } from "./contract-takeover-activation.service";
import { ContractTakeoverBalanceService } from "./contract-takeover-balance.service";
import { ContractTakeoverController } from "./contract-takeover.controller";
import { ContractTakeoverCorrectionService } from "./contract-takeover-correction.service";
import { ContractTakeoverExcelService } from "./contract-takeover-excel.service";
import { ContractTakeoverHandoverService } from "./contract-takeover-handover.service";
import { ContractTakeoverService } from "./contract-takeover.service";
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
  controllers: [ContractTakeoverController, ContractSimpleTakeoverController],
  providers: [
    ContractTakeoverService,
    ContractTakeoverExcelService,
    ContractTakeoverActivationService,
    ContractTakeoverBalanceService,
    ContractTakeoverCorrectionService,
    ContractTakeoverHandoverService,
    ContractSimpleTakeoverService,
    ContractSimpleTakeoverCorrectionService
  ],
  exports: [
    ContractTakeoverService,
    ContractTakeoverBalanceService,
    ContractTakeoverHandoverService,
    ContractSimpleTakeoverService,
    ContractSimpleTakeoverCorrectionService
  ]
})
export class ContractTakeoverModule {}
