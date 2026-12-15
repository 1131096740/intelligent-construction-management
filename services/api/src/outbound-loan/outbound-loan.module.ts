import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { FileModule } from "../file/file.module";
import { FundAccountModule } from "../fund-account/fund-account.module";
import { OutboundLoanRepaymentController } from "./outbound-loan-repayment.controller";
import { OutboundLoanRepaymentService } from "./outbound-loan-repayment.service";
import { OutboundLoanController } from "./outbound-loan.controller";
import { OutboundLoanService } from "./outbound-loan.service";

@Module({
  imports: [AuthModule, AuditModule, FileModule, FundAccountModule],
  controllers: [OutboundLoanController, OutboundLoanRepaymentController],
  providers: [OutboundLoanService, OutboundLoanRepaymentService],
  exports: [OutboundLoanService, OutboundLoanRepaymentService]
})
export class OutboundLoanModule {}
