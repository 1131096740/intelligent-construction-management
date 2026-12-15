import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { FileModule } from "../file/file.module";
import { FundAccountModule } from "../fund-account/fund-account.module";
import { LoanBilateralOffsetController } from "./loan-bilateral-offset.controller";
import { LoanBilateralOffsetService } from "./loan-bilateral-offset.service";
import { OutboundLoanRepaymentController } from "./outbound-loan-repayment.controller";
import { OutboundLoanRepaymentService } from "./outbound-loan-repayment.service";
import { OutboundLoanWriteOffController } from "./outbound-loan-write-off.controller";
import { OutboundLoanWriteOffService } from "./outbound-loan-write-off.service";
import { OutboundLoanController } from "./outbound-loan.controller";
import { OutboundLoanService } from "./outbound-loan.service";

@Module({
  imports: [AuthModule, AuditModule, FileModule, FundAccountModule],
  controllers: [
    OutboundLoanController,
    OutboundLoanRepaymentController,
    OutboundLoanWriteOffController,
    LoanBilateralOffsetController
  ],
  providers: [
    OutboundLoanService,
    OutboundLoanRepaymentService,
    OutboundLoanWriteOffService,
    LoanBilateralOffsetService
  ],
  exports: [
    OutboundLoanService,
    OutboundLoanRepaymentService,
    OutboundLoanWriteOffService,
    LoanBilateralOffsetService
  ]
})
export class OutboundLoanModule {}
