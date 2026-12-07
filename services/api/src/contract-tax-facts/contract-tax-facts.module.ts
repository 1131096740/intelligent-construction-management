import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { FileModule } from "../file/file.module";
import { ContractTaxFactsService } from "./contract-tax-facts.service";

@Module({
  imports: [AuditModule, FileModule, ApprovalModule],
  providers: [ContractTaxFactsService],
  exports: [ContractTaxFactsService]
})
export class ContractTaxFactsModule {}
