import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BusinessEntryDefinitionModule } from "../business-entry-definition/business-entry-definition.module";
import { ClearingModule } from "../clearing/clearing.module";
import { FileModule } from "../file/file.module";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { OperatingTakeoverController } from "./operating-takeover.controller";
import { OperatingTakeoverExcelService } from "./operating-takeover-excel.service";
import { OperatingTakeoverService } from "./operating-takeover.service";
import { ConstructionEnterpriseClearingAdapter } from "./construction-enterprise-clearing.adapter";
import { OperatingTakeoverCoordinatorService } from "./operating-takeover-coordinator.service";
import { HistoricalFinancialTakeoverAdapter } from "./historical-financial-takeover.adapter";
import { HistoricalFinancialTakeoverController } from "./historical-financial-takeover.controller";
import { HistoricalFinancialTakeoverService } from "./historical-financial-takeover.service";

@Module({
  imports: [AuthModule, AuditModule, BusinessEntryDefinitionModule, ClearingModule, FileModule, OperatingLedgerModule],
  controllers: [OperatingTakeoverController, HistoricalFinancialTakeoverController],
  providers: [
    OperatingTakeoverService,
    OperatingTakeoverExcelService,
    ConstructionEnterpriseClearingAdapter,
    OperatingTakeoverCoordinatorService,
    HistoricalFinancialTakeoverAdapter,
    HistoricalFinancialTakeoverService
  ],
  exports: [OperatingTakeoverService, OperatingTakeoverCoordinatorService, HistoricalFinancialTakeoverService]
})
export class OperatingTakeoverModule {}
