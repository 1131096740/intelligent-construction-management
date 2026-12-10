import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { PdfModule } from "../pdf/pdf.module";
import { CounterpartyStatementController } from "./counterparty-statement.controller";
import { CounterpartyStatementService } from "./counterparty-statement.service";

@Module({
  imports: [DatabaseModule, AuthModule, AuditModule, PdfModule],
  controllers: [CounterpartyStatementController],
  providers: [CounterpartyStatementService],
  exports: [CounterpartyStatementService]
})
export class StatementsModule {}
