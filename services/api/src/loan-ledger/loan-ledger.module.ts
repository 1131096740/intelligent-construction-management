import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { LoanLedgerController } from "./loan-ledger.controller";
import { LoanLedgerService } from "./loan-ledger.service";

@Module({
  imports: [DatabaseModule],
  controllers: [LoanLedgerController],
  providers: [LoanLedgerService],
  exports: [LoanLedgerService]
})
export class LoanLedgerModule {}
