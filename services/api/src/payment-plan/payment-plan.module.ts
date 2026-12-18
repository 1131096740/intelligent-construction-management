import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BusinessEntryTransactionModule } from "../business-entry-definition/business-entry-transaction.module";
import { BusinessNumberModule } from "../business-number/business-number.module";
import { DatabaseModule } from "../database/database.module";
import { OperatingProjectionModule } from "../operating-projection/operating-projection.module";
import { PaymentModule } from "../payment/payment.module";
import { PaymentPlanBalanceService } from "./payment-plan-balance.service";
import { PaymentPlanCandidateService } from "./payment-plan-candidate.service";
import { PaymentPlanController } from "./payment-plan.controller";
import { PaymentPlanService } from "./payment-plan.service";

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    AuditModule,
    ApprovalModule,
    BusinessNumberModule,
    BusinessEntryTransactionModule,
    OperatingProjectionModule,
    PaymentModule
  ],
  controllers: [PaymentPlanController],
  providers: [
    PaymentPlanBalanceService,
    PaymentPlanCandidateService,
    PaymentPlanService
  ],
  exports: [
    PaymentPlanBalanceService,
    PaymentPlanCandidateService,
    PaymentPlanService
  ]
})
export class PaymentPlanModule {}
