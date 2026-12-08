import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { InvoiceLedgerController } from "./invoice-ledger.controller";
import { InvoiceLedgerService } from "./invoice-ledger.service";
import { VatRateOptionController } from "./vat-rate-option.controller";
import { VatRateOptionService } from "./vat-rate-option.service";

@Module({
  imports: [DatabaseModule],
  controllers: [VatRateOptionController, InvoiceLedgerController],
  providers: [VatRateOptionService, InvoiceLedgerService],
  exports: [VatRateOptionService, InvoiceLedgerService]
})
export class InvoiceLedgerModule {}
