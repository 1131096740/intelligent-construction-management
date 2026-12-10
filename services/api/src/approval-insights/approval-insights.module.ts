import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { ApprovalInsightsController } from "./approval-insights.controller";
import { ApprovalRiskSummaryService } from "./approval-risk-summary.service";
import { ContractDiffService } from "./contract-diff.service";
import { DuplicateRadarService } from "./duplicate-radar.service";

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [ApprovalInsightsController],
  providers: [DuplicateRadarService, ContractDiffService, ApprovalRiskSummaryService],
  exports: [DuplicateRadarService, ContractDiffService, ApprovalRiskSummaryService]
})
export class ApprovalInsightsModule {}
