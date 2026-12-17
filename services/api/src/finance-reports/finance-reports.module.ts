import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { FundAccountModule } from "../fund-account/fund-account.module";
import { OperatingProjectionModule } from "../operating-projection/operating-projection.module";
import { SecurityModule } from "../security/security.module";
import { FinanceReportsController } from "./finance-reports.controller";
import { FinanceReportsService } from "./finance-reports.service";

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    AuditModule,
    SecurityModule,
    OperatingProjectionModule,
    FundAccountModule
  ],
  controllers: [FinanceReportsController],
  providers: [FinanceReportsService],
  exports: [FinanceReportsService]
})
export class FinanceReportsModule {}
