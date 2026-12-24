import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { FileModule } from "../file/file.module";
import { SecurityModule } from "../security/security.module";
import { ContractInvoiceReceiptController } from "./contract-invoice-receipt.controller";
import { ContractInvoiceReceiptService } from "./contract-invoice-receipt.service";

@Module({
  imports: [DatabaseModule, AuthModule, AuditModule, FileModule, SecurityModule],
  controllers: [ContractInvoiceReceiptController],
  providers: [ContractInvoiceReceiptService],
  exports: [ContractInvoiceReceiptService]
})
export class ContractInvoiceReceiptModule {}
