import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { PaymentQueuePriorityController } from "./payment-queue-priority.controller";
import { PaymentQueuePriorityService } from "./payment-queue-priority.service";

@Module({
  imports: [DatabaseModule, AuthModule, AuditModule],
  controllers: [PaymentQueuePriorityController],
  providers: [PaymentQueuePriorityService],
  exports: [PaymentQueuePriorityService]
})
export class PaymentQueuePriorityModule {}
