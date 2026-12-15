import { Controller, Get, Query } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import {
  LoanLedgerCompanyTransfersQueryDto,
  LoanLedgerEmployeeLoansQueryDto,
  LoanLedgerInboundQueryDto,
  LoanLedgerOutboundQueryDto
} from "./loan-ledger.dto";
import { LoanLedgerService } from "./loan-ledger.service";

@Controller("loan-ledgers")
export class LoanLedgerController {
  constructor(private readonly loanLedgers: LoanLedgerService) {}

  @Get("summary")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  summary(@CurrentUser() actor: AuthenticatedUser) {
    return this.loanLedgers.summary(actor.id);
  }

  @Get("outbound")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  outbound(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: LoanLedgerOutboundQueryDto
  ) {
    return this.loanLedgers.outbound(actor.id, query);
  }

  @Get("employee-loans")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  employeeLoans(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: LoanLedgerEmployeeLoansQueryDto
  ) {
    return this.loanLedgers.employeeLoans(actor.id, query);
  }

  @Get("inbound")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  inbound(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: LoanLedgerInboundQueryDto
  ) {
    return this.loanLedgers.inbound(actor.id, query);
  }

  @Get("company-transfers")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  companyTransfers(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: LoanLedgerCompanyTransfersQueryDto
  ) {
    return this.loanLedgers.companyTransfers(actor.id, query);
  }
}
